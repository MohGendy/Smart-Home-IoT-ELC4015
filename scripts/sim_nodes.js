'use strict';

/**
 * Local Software Node Simulator (N1–N6)
 * Connects directly to the embedded Aedes MQTT broker on 127.0.0.1:1883
 * so you can demo the full MySQL + Backend + Dashboard stack without tunneling Wokwi.
 *
 * Interactive keyboard shortcuts while running:
 *   b -> Ring Entryway Doorbell (N1)
 *   f -> Toggle Kitchen Fire Alarm (N3)
 *   d -> Drop Garden Soil Moisture to 18% (triggers AUTO pump)
 *   s -> Reset Soil Moisture to 68%
 *   q -> Quit
 */

const mqtt = require('mqtt');
require('dotenv').config();

const BROKER_URL = `mqtt://127.0.0.1:${process.env.MQTT_PORT || 1883}`;
const client = mqtt.connect(BROKER_URL, {
  clientId: `sim-nodes-${Math.random().toString(16).slice(2, 8)}`,
  username: process.env.MQTT_NODE_USERNAME || undefined,
  password: process.env.MQTT_NODE_PASSWORD || undefined,
});

const nodes = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'];
const roomsWithDht = ['living', 'kitchen', 'bedroom', 'bathroom'];
const roomsWithLight = ['entry', 'living', 'kitchen', 'bedroom', 'bathroom'];

const state = {
  fire: 0,
  soil: 42,
  dark: false,
  doorUnlocked: false,
  doorTimer: null,
  thresholds: { tempHigh: 28, tempLow: 26, bathHumHigh: 75, bathHumLow: 60, soilLow: 25, soilHigh: 60 },
  devices: {
    'entry:led': { mode: 'AUTO', on: false },
    'living:led': { mode: 'AUTO', on: false },
    'living:fan': { mode: 'AUTO', on: false },
    'kitchen:led': { mode: 'AUTO', on: false },
    'kitchen:fan': { mode: 'AUTO', on: false },
    'bedroom:led': { mode: 'AUTO', on: false },
    'bedroom:fan': { mode: 'AUTO', on: false },
    'bathroom:led': { mode: 'AUTO', on: false },
    'bathroom:fan': { mode: 'AUTO', on: false },
    'garden:pump': { mode: 'AUTO', on: false },
  },
};

function rand(base, spread) {
  return Number((base + (Math.random() - 0.5) * spread * 2).toFixed(1));
}

function publishStatus(room, device, on) {
  client.publish(`home/${room}/${device}/status`, on ? '1' : '0', { qos: 1, retain: true });
}

let telemetryTimer = null;
let lastErrPrinted = false;

client.on('connect', () => {
  lastErrPrinted = false;
  console.log(`[SIM] Connected to Aedes broker at ${BROKER_URL}`);
  console.log('[SIM] Keys: [b] Doorbell  [f] Toggle Fire  [d] Dry Soil  [s] Wet Soil  [q] Quit');

  client.subscribe('home/+/+/set', { qos: 1 });
  client.subscribe('home/config/thresholds', { qos: 1 });

  // Mark all 6 nodes online
  nodes.forEach((n) => {
    client.publish(`home/${n}/online`, 'online', { qos: 1, retain: true });
  });

  // Initial safe fire state
  client.publish('home/kitchen/fire', '0', { qos: 1, retain: true });

  // Initial device status
  Object.entries(state.devices).forEach(([key, d]) => {
    const [room, dev] = key.split(':');
    publishStatus(room, dev, d.on);
  });
  client.publish('home/entry/door/status', '0', { qos: 1, retain: true });

  // Telemetry loop (every 5s for responsive live demo)
  const publishAllTelemetry = () => {
    // DHT22 rooms
    roomsWithDht.forEach((room) => {
      const baseTemp = room === 'kitchen' ? 27.8 : room === 'living' ? 26.2 : room === 'bathroom' ? 25.0 : 24.4;
      const baseHum = room === 'bathroom' ? 72 : 54;
      const temp = rand(baseTemp, 1.4);
      const hum = Math.max(25, Math.min(95, Math.round(rand(baseHum, 8))));

      client.publish(`home/${room}/temp`, String(temp));
      client.publish(`home/${room}/humidity`, String(hum));

      const fanKey = `${room}:fan`;
      const fan = state.devices[fanKey];
      if (fan && fan.mode === 'AUTO') {
        if (room === 'bathroom') {
          if (!fan.on && hum > state.thresholds.bathHumHigh) { fan.on = true; publishStatus(room, 'fan', true); }
          else if (fan.on && hum < state.thresholds.bathHumLow) { fan.on = false; publishStatus(room, 'fan', false); }
        } else {
          if (!fan.on && temp > state.thresholds.tempHigh) { fan.on = true; publishStatus(room, 'fan', true); }
          else if (fan.on && temp < state.thresholds.tempLow) { fan.on = false; publishStatus(room, 'fan', false); }
        }
      }
    });

    // LDR light sensors
    roomsWithLight.forEach((room) => {
      const bright = state.dark ? 0 : 1;
      client.publish(`home/${room}/light`, String(bright));
      const led = state.devices[`${room}:led`];
      if (led && led.mode === 'AUTO' && led.on !== state.dark) {
        led.on = state.dark;
        publishStatus(room, 'led', led.on);
      }
    });

    // Garden soil moisture
    const pump = state.devices['garden:pump'];
    if (pump.on) state.soil = Math.min(100, state.soil + 6);
    else state.soil = Math.max(10, state.soil - 1);
    client.publish('home/garden/moisture', String(Math.round(state.soil)));
    if (pump.mode === 'AUTO') {
      if (!pump.on && state.soil < state.thresholds.soilLow) {
        pump.on = true;
        publishStatus('garden', 'pump', true);
      } else if (pump.on && state.soil >= state.thresholds.soilHigh) {
        pump.on = false;
        publishStatus('garden', 'pump', false);
      }
    }
  };

  publishAllTelemetry();
  if (telemetryTimer) clearInterval(telemetryTimer);
  telemetryTimer = setInterval(publishAllTelemetry, 5000);
});

client.on('message', (topic, buf) => {
  const msg = buf.toString('utf8').trim();
  if (topic === 'home/config/thresholds') {
    try {
      state.thresholds = { ...state.thresholds, ...JSON.parse(msg) };
      console.log('[SIM] Updated thresholds:', state.thresholds);
    } catch { /* ignore */ }
    return;
  }

  const parts = topic.split('/');
  if (parts.length !== 4 || parts[3] !== 'set') return;
  const [, room, device] = parts;

  if (room === 'entry' && device === 'door') {
    try {
      const payload = JSON.parse(msg);
      if (payload.cmd === 'UNLOCK') {
        state.doorUnlocked = true;
        client.publish('home/entry/door/status', '1', { qos: 1, retain: true });
        console.log('[SIM N1] Door UNLOCKED (auto-relock in 10s)');
        clearTimeout(state.doorTimer);
        state.doorTimer = setTimeout(() => {
          state.doorUnlocked = false;
          client.publish('home/entry/door/status', '0', { qos: 1, retain: true });
          console.log('[SIM N1] Door AUTO-RELOCKED');
        }, 10000);
      } else if (payload.cmd === 'LOCK') {
        clearTimeout(state.doorTimer);
        state.doorUnlocked = false;
        client.publish('home/entry/door/status', '0', { qos: 1, retain: true });
        console.log('[SIM N1] Door LOCKED');
      }
    } catch { /* ignore */ }
    return;
  }

  const key = `${room}:${device}`;
  const d = state.devices[key];
  if (!d) return;

  const cmd = msg.toUpperCase();
  if (cmd === 'AUTO') {
    d.mode = 'AUTO';
    console.log(`[SIM] ${key} -> AUTO`);
  } else if (cmd === 'ON' || cmd === 'OFF') {
    d.mode = 'MANUAL';
    d.on = cmd === 'ON';
    publishStatus(room, device, d.on);
    console.log(`[SIM] ${key} -> ${cmd} (MANUAL)`);
  }
});

// Interactive keyboard triggers
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (key) => {
    const k = key.toLowerCase();
    if (k === 'q' || k === '\u0003') {
      nodes.forEach((n) => client.publish(`home/${n}/online`, 'offline', { qos: 1, retain: true }));
      setTimeout(() => process.exit(0), 200);
    } else if (k === 'b') {
      client.publish('home/entry/doorbell', '1', { qos: 1 });
      console.log('[SIM N1] 🔔 Doorbell pressed!');
    } else if (k === 'f') {
      state.fire = state.fire ? 0 : 1;
      client.publish('home/kitchen/fire', String(state.fire), { qos: 1, retain: true });
      console.log(`[SIM N3] 🔥 Fire sensor -> ${state.fire ? 'FIRE!' : 'SAFE'}`);
    } else if (k === 'd') {
      state.soil = 18;
      client.publish('home/garden/moisture', '18');
      console.log('[SIM N6] 🌵 Soil moisture dropped to 18%');
    } else if (k === 's') {
      state.soil = 68;
      client.publish('home/garden/moisture', '68');
      console.log('[SIM N6] 💧 Soil moisture set to 68%');
    }
  });
}

client.on('error', (err) => {
  if (err && err.code === 'ECONNREFUSED') {
    if (!lastErrPrinted) {
      lastErrPrinted = true;
      console.error(`[SIM] Cannot connect to MQTT broker at ${BROKER_URL} (ECONNREFUSED).`);
      console.error('[SIM] Make sure the backend server is running FIRST in another terminal: npm start');
      console.error('[SIM] Retrying automatically...');
    }
    return;
  }
  console.error('[SIM] MQTT error:', err.message);
});
