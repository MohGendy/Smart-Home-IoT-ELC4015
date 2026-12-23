'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const config = require('./config');
const db = require('./db');
const security = require('./security');
const { createBroker } = require('./mqttBroker');
const { runRoutine } = require('./routineEngine');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const broker = createBroker(io);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// ----------------------------------------------------------------------------
// Health & Snapshot
// ----------------------------------------------------------------------------
app.get('/api/health', async (_req, res) => {
  try {
    await db.testConnection();
    res.json({ ok: true, db: 'connected', securityMode: config.securityMode });
  } catch (err) {
    res.status(503).json({ ok: false, db: 'disconnected', error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Devices
// ----------------------------------------------------------------------------
app.get('/api/devices', async (_req, res) => {
  try {
    const [devices, latestReadings] = await Promise.all([
      db.getAllDevices(),
      db.getLatestReadings(),
    ]);
    res.json({
      devices,
      latestReadings,
      fireActive: broker.getFireState(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/devices/:room/:device/set', async (req, res) => {
  try {
    const room = String(req.params.room).toLowerCase();
    const device = String(req.params.device).toLowerCase();
    const cmd = String((req.body && req.body.state) || '').toUpperCase();

    if (!['led', 'fan', 'pump'].includes(device)) {
      return res.status(400).json({ error: 'Use /api/door/unlock for door lock control.' });
    }
    if (!['ON', 'OFF', 'AUTO'].includes(cmd)) {
      return res.status(400).json({ error: 'Invalid state. Expected ON, OFF, or AUTO.' });
    }

    const existing = await db.getDevice(room, device);
    if (!existing) {
      return res.status(404).json({ error: 'Device not found.' });
    }

    broker.publishCommand(`home/${room}/${device}/set`, cmd);

    const updated =
      cmd === 'AUTO'
        ? await db.updateDeviceMode(room, device, 'AUTO')
        : await db.updateDeviceState(room, device, cmd, 'MANUAL');

    io.emit('device_status', updated);
    res.json({ ok: true, device: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Door Lock (PIN-protected + HMAC-SHA256 signed command)
// ----------------------------------------------------------------------------
app.post('/api/door/unlock', async (req, res) => {
  try {
    const pin = (req.body && req.body.pin) || '';
    const actor = (req.body && req.body.actor) || 'dashboard-user';

    const ok = await security.verifyAdminPin(pin);
    if (!ok) {
      const audit = await db.insertAuditLog({
        eventType: 'FAILED_PIN',
        severity: 'WARN',
        room: 'entry',
        actor,
        details: 'Invalid PIN entered for Front Door unlock.',
      });
      io.emit('security_alert', audit);
      io.emit('event_log', audit);
      return res.status(401).json({ error: 'Invalid PIN.' });
    }

    const signedPayload = security.signDoorCommand('UNLOCK');
    broker.publishCommand('home/entry/door/set', JSON.stringify(signedPayload));

    const updated = await db.updateDeviceState('entry', 'door', 'UNLOCKED', 'MANUAL');
    io.emit('device_status', updated);

    const audit = await db.insertAuditLog({
      eventType: 'DOOR_UNLOCK',
      severity: 'INFO',
      room: 'entry',
      actor,
      details: `Front door unlocked (nonce: ${signedPayload.nonce.slice(0, 6)}..., auto-relock 10s).`,
    });
    io.emit('event_log', audit);

    // Mirror auto-relock UI expectation if hardware doesn't report back in time
    res.json({ ok: true, device: updated, autoRelockSec: 10 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/door/lock', async (_req, res) => {
  try {
    const signedPayload = security.signDoorCommand('LOCK');
    broker.publishCommand('home/entry/door/set', JSON.stringify(signedPayload));
    const updated = await db.updateDeviceState('entry', 'door', 'LOCKED', 'MANUAL');
    io.emit('device_status', updated);
    res.json({ ok: true, device: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Fire Alarm Acknowledge
// ----------------------------------------------------------------------------
app.post('/api/alarms/fire/ack', async (req, res) => {
  try {
    const actor = (req.body && req.body.actor) || 'dashboard-user';
    const audit = await db.insertAuditLog({
      eventType: 'FIRE_ACK',
      severity: 'WARN',
      room: 'kitchen',
      actor,
      details: 'Fire alarm banner acknowledged on dashboard.',
    });
    io.emit('event_log', audit);
    res.json({ ok: true, audit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// History & Events
// ----------------------------------------------------------------------------
app.get('/api/history/:room', async (req, res) => {
  try {
    const room = String(req.params.room).toLowerCase();
    const range = req.query.range === '7d' ? '7d' : '24h';
    const rows = await db.getSensorHistory(room, range);
    res.json({ room, range, data: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/events', async (req, res) => {
  try {
    const events = await db.getRecentAuditLogs(req.query.limit || 30);
    res.json({ events });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Threshold Config
// ----------------------------------------------------------------------------
app.get('/api/config/thresholds', async (_req, res) => {
  try {
    const thresholds = await db.getThresholds();
    res.json({ thresholds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/config/thresholds', async (req, res) => {
  try {
    const updated = await db.saveThresholds(req.body || {});
    await broker.publishThresholds(updated);
    io.emit('thresholds_update', updated);

    const audit = await db.insertAuditLog({
      eventType: 'CONFIG_UPDATE',
      severity: 'INFO',
      actor: 'dashboard-user',
      details: `Thresholds updated: ${JSON.stringify(updated)}`,
    });
    io.emit('event_log', audit);

    res.json({ ok: true, thresholds: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Routines
// ----------------------------------------------------------------------------
app.get('/api/routines', async (_req, res) => {
  try {
    const routines = await db.getRoutines();
    res.json({ routines });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/routines/:id', async (req, res) => {
  try {
    const updated = await db.updateRoutine(req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ error: 'Routine not found.' });
    res.json({ ok: true, routine: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/routines/:id/run', async (req, res) => {
  try {
    const result = await runRoutine(req.params.id, broker, io, 'dashboard-user');
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ----------------------------------------------------------------------------
// Socket.io Connection Handling
// ----------------------------------------------------------------------------
io.on('connection', (socket) => {
  socket.emit('connected', { ts: new Date().toISOString(), fireActive: broker.getFireState() });
});

// ----------------------------------------------------------------------------
// Bootstrap
// ----------------------------------------------------------------------------
async function main() {
  try {
    await db.testConnection();
    console.log(`[DB] Connected to MySQL (${config.db.host}:${config.db.port}/${config.db.database})`);
  } catch (err) {
    console.error('[DB] Could not connect to MySQL:', err.message);
    console.error('[DB] Start Laragon MySQL and run: npm run init-db');
  }

  await broker.start();

  // Publish persisted thresholds as retained MQTT config
  try {
    const thresholds = await db.getThresholds();
    await broker.publishThresholds(thresholds);
  } catch {
    await broker.publishThresholds(config.defaultThresholds);
  }

  server.listen(config.port, config.host, () => {
    console.log(`[HTTP] Dashboard & API running at http://localhost:${config.port}`);
  });
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
