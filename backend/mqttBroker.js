'use strict';

const net = require('net');
const Aedes = require('aedes');
const mqtt = require('mqtt');
const config = require('./config');
const db = require('./db');

const VALID_ROOMS = new Set(['entry', 'living', 'kitchen', 'bedroom', 'bathroom', 'garden']);
const VALID_SENSORS = new Set(['temp', 'humidity', 'light', 'moisture', 'fire', 'doorbell']);
const VALID_ACTUATORS = new Set(['led', 'fan', 'pump', 'door']);

function isValueInRange(sensorType, value) {
  if (!Number.isFinite(value)) return false;
  switch (sensorType) {
    case 'temp':
      return value >= -20 && value <= 85;
    case 'humidity':
      return value >= 0 && value <= 100;
    case 'moisture':
      return value >= 0 && value <= 100;
    case 'light':
    case 'fire':
    case 'doorbell':
      return value === 0 || value === 1;
    default:
      return false;
  }
}

function createBroker(io) {
  const aedes = new Aedes();
  const tcpServer = net.createServer(aedes.handle);
  let bridgeClient = null;
  let lastFireState = 0;

  // Stage 4 hardening hooks (enforced strictly when SECURITY_MODE=hardened)
  aedes.authenticate = (client, username, password, callback) => {
    if (config.securityMode !== 'hardened') {
      return callback(null, true);
    }
    const pwd = password ? password.toString() : '';
    const isBackend = client && client.id === 'backend-server';
    const ok =
      isBackend ||
      (username === config.mqttNodeUsername && pwd === config.mqttNodePassword);
    if (!ok) {
      const err = new Error('MQTT authentication failed');
      err.returnCode = 4;
      return callback(err, false);
    }
    return callback(null, true);
  };

  aedes.authorizePublish = (client, packet, callback) => {
    if (config.securityMode !== 'hardened' || !client) {
      return callback(null);
    }
    // Only the trusted backend process (client === null on aedes.publish) may publish to /set or /config
    const topic = packet.topic || '';
    if (topic.endsWith('/set') || topic.startsWith('home/config/')) {
      return callback(new Error(`ACL denied: ${client.id} cannot publish to ${topic}`));
    }
    return callback(null);
  };

  async function handleIncomingMessage(topic, payloadStr) {
    if (!topic || topic.startsWith('$SYS/') || !topic.startsWith('home/')) return;
    if (topic.endsWith('/set') || topic.startsWith('home/config/')) return;

    const parts = topic.split('/');
    // Pattern 1: home/{n1..n6}/online
    if (parts.length === 3 && /^n[1-6]$/i.test(parts[1]) && parts[2] === 'online') {
      const nodeId = parts[1].toUpperCase();
      const online = payloadStr.trim().toLowerCase() === 'online';
      try {
        await db.updateNodePresence(nodeId, online);
      } catch (err) {
        console.error('[MQTT] DB presence update error:', err.message);
      }
      io.emit('node_presence', { node_id: nodeId, online, ts: new Date().toISOString() });
      return;
    }

    // Pattern 2: home/{n1..n6}/diag
    if (parts.length === 3 && /^n[1-6]$/i.test(parts[1]) && parts[2] === 'diag') {
      try {
        const diag = JSON.parse(payloadStr);
        io.emit('node_diag', { node_id: parts[1].toUpperCase(), ...diag });
      } catch {
        // Ignore malformed diagnostic JSON
      }
      return;
    }

    // Pattern 3: home/{room}/{sensor}
    if (parts.length === 3 && VALID_ROOMS.has(parts[1]) && VALID_SENSORS.has(parts[2])) {
      const room = parts[1];
      const sensorType = parts[2];
      const value = Number(payloadStr.trim());
      if (!isValueInRange(sensorType, value)) return;

      const recordedAt = new Date().toISOString();
      try {
        await db.insertSensorLog(room, sensorType, value);
      } catch (err) {
        console.error('[MQTT] DB sensor log error:', err.message);
      }

      io.emit('telemetry_update', { room, sensor_type: sensorType, value, recorded_at: recordedAt });

      // Special event handling
      if (room === 'kitchen' && sensorType === 'fire') {
        io.emit('fire_alarm', { active: value === 1, room, ts: recordedAt });
        if (value === 1 && lastFireState === 0) {
          const audit = await db.insertAuditLog({
            eventType: 'FIRE_ALARM',
            severity: 'CRITICAL',
            room: 'kitchen',
            actor: 'N3-flame-sensor',
            details: 'Kitchen flame sensor triggered! Local siren active.',
          }).catch(() => null);
          if (audit) io.emit('event_log', audit);
        } else if (value === 0 && lastFireState === 1) {
          const audit = await db.insertAuditLog({
            eventType: 'FIRE_CLEAR',
            severity: 'INFO',
            room: 'kitchen',
            actor: 'N3-flame-sensor',
            details: 'Kitchen flame sensor returned to SAFE.',
          }).catch(() => null);
          if (audit) io.emit('event_log', audit);
        }
        lastFireState = value;
      }

      if (room === 'entry' && sensorType === 'doorbell' && value === 1) {
        io.emit('doorbell_ring', { message: 'Visitor at Front Door', ts: recordedAt });
        const audit = await db.insertAuditLog({
          eventType: 'DOORBELL',
          severity: 'INFO',
          room: 'entry',
          actor: 'N1-doorbell',
          details: 'Visitor pressed the front doorbell.',
        }).catch(() => null);
        if (audit) io.emit('event_log', audit);
      }
      return;
    }

    // Pattern 4: home/{room}/{device}/status
    if (parts.length === 4 && VALID_ROOMS.has(parts[1]) && VALID_ACTUATORS.has(parts[2]) && parts[3] === 'status') {
      const room = parts[1];
      const deviceType = parts[2];
      const raw = payloadStr.trim().toUpperCase();
      let state;
      if (deviceType === 'door') {
        state = raw === '1' || raw === 'UNLOCKED' ? 'UNLOCKED' : 'LOCKED';
      } else {
        state = raw === '1' || raw === 'ON' ? 'ON' : 'OFF';
      }
      try {
        const updated = await db.updateDeviceState(room, deviceType, state);
        if (updated) io.emit('device_status', updated);
      } catch (err) {
        console.error('[MQTT] DB device status error:', err.message);
      }
    }
  }

  aedes.on('publish', (packet) => {
    if (!packet || !packet.topic) return;
    const payloadStr = packet.payload ? packet.payload.toString('utf8') : '';
    handleIncomingMessage(packet.topic, payloadStr).catch((err) => {
      console.error('[MQTT] Handler error:', err.message);
    });
  });

  function publishCommand(topic, payload, options = {}) {
    const buf = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
    aedes.publish(
      {
        topic,
        payload: buf,
        qos: options.qos ?? 1,
        retain: Boolean(options.retain),
      },
      (err) => {
        if (err) console.error(`[MQTT] Publish failed (${topic}):`, err.message);
      }
    );

    // Mirror outbound commands to external bridge broker (if configured for Wokwi cloud)
    if (bridgeClient && bridgeClient.connected) {
      bridgeClient.publish(topic, buf, {
        qos: options.qos ?? 1,
        retain: Boolean(options.retain),
      });
    }
  }

  async function publishThresholds(thresholds) {
    publishCommand('home/config/thresholds', JSON.stringify(thresholds), {
      qos: 1,
      retain: true,
    });
  }

  function startBridgeIfConfigured() {
    if (!config.mqttBridgeUrl) return;
    console.log(`[MQTT Bridge] Connecting to external broker: ${config.mqttBridgeUrl}`);
    bridgeClient = mqtt.connect(config.mqttBridgeUrl, {
      clientId: `smarthome-bridge-${Math.random().toString(16).slice(2, 8)}`,
    });

    bridgeClient.on('connect', () => {
      console.log('[MQTT Bridge] Connected! Subscribing to home/#');
      bridgeClient.subscribe('home/#', { qos: 0 });
    });

    bridgeClient.on('message', (topic, message) => {
      if (topic.endsWith('/set') || topic.startsWith('home/config/')) return;
      handleIncomingMessage(topic, message.toString('utf8')).catch((err) => {
        console.error('[MQTT Bridge] Handler error:', err.message);
      });
    });

    bridgeClient.on('error', (err) => {
      console.error('[MQTT Bridge] Error:', err.message);
    });
  }

  function start() {
    return new Promise((resolve, reject) => {
      tcpServer.listen(config.mqttPort, config.host, () => {
        console.log(`[MQTT] Embedded Aedes broker listening on port ${config.mqttPort} (mode: ${config.securityMode})`);
        startBridgeIfConfigured();
        resolve();
      });
      tcpServer.on('error', reject);
    });
  }

  return {
    aedes,
    start,
    publishCommand,
    publishThresholds,
    getFireState: () => lastFireState === 1,
  };
}

module.exports = { createBroker };
