'use strict';

const db = require('./db');
const security = require('./security');

const RELAY_STAGGER_MS = 200;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runRoutine(routineId, broker, io, actor = 'dashboard') {
  const routine = await db.getRoutineById(routineId);
  if (!routine) {
    const err = new Error('Routine not found');
    err.status = 404;
    throw err;
  }

  const devices = await db.getAllDevices();
  const deviceMap = new Map(devices.map((d) => [d.id, d]));

  const executed = [];
  const skipped = [];

  for (const action of routine.actions) {
    const device = deviceMap.get(action.device_id);
    if (!device) continue;

    const target = String(action.target_state).toUpperCase();

    // Idempotent dispatch: skip devices already in target state/mode
    const isAlreadyAtTarget =
      (target === 'AUTO' && device.mode === 'AUTO') ||
      (target !== 'AUTO' && device.current_state === target && device.mode === 'MANUAL') ||
      (device.device_type === 'door' && device.current_state === target);

    if (isAlreadyAtTarget) {
      skipped.push({ room: device.room, device: device.device_type, target });
      continue;
    }

    if (device.device_type === 'door') {
      const signed = security.signDoorCommand(target === 'LOCKED' ? 'LOCK' : 'UNLOCK');
      broker.publishCommand('home/entry/door/set', JSON.stringify(signed));
      const updated = await db.updateDeviceState('entry', 'door', target, 'MANUAL');
      if (updated) io.emit('device_status', updated);
    } else {
      const topic = `home/${device.room}/${device.device_type}/set`;
      broker.publishCommand(topic, target);
      const nextMode = target === 'AUTO' ? 'AUTO' : 'MANUAL';
      const nextState = target === 'AUTO' ? device.current_state : target;
      const updated = await db.updateDeviceState(device.room, device.device_type, nextState, nextMode);
      if (updated) io.emit('device_status', updated);
    }

    executed.push({ room: device.room, device: device.device_type, target });

    // Stagger relay switching to avoid electrical inrush spikes
    await sleep(RELAY_STAGGER_MS);
  }

  const audit = await db.insertAuditLog({
    eventType: 'ROUTINE_RUN',
    severity: 'INFO',
    actor,
    details: `${routine.name}: executed ${executed.length}, skipped ${skipped.length} (already matched)`,
  });
  io.emit('event_log', audit);

  return { routine: routine.name, executed, skipped };
}

module.exports = { runRoutine, RELAY_STAGGER_MS };
