'use strict';

const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  connectTimeout: 2500,
  timezone: 'Z',
});

async function testConnection() {
  const conn = await pool.getConnection();
  try {
    await conn.ping();
  } finally {
    conn.release();
  }
}

async function getAllDevices() {
  const [rows] = await pool.query(
    `SELECT id, node_id, room, device_type, name, mode, current_state, online, last_seen, updated_at
     FROM devices
     ORDER BY node_id, device_type`
  );
  return rows;
}

async function getDevice(room, deviceType) {
  const [rows] = await pool.query(
    `SELECT id, node_id, room, device_type, name, mode, current_state, online, last_seen, updated_at
     FROM devices
     WHERE room = ? AND device_type = ?
     LIMIT 1`,
    [room, deviceType]
  );
  return rows[0] || null;
}

async function updateDeviceState(room, deviceType, currentState, mode = null) {
  if (mode) {
    await pool.query(
      `UPDATE devices
       SET current_state = ?, mode = ?, online = TRUE, last_seen = NOW()
       WHERE room = ? AND device_type = ?`,
      [currentState, mode, room, deviceType]
    );
  } else {
    await pool.query(
      `UPDATE devices
       SET current_state = ?, online = TRUE, last_seen = NOW()
       WHERE room = ? AND device_type = ?`,
      [currentState, room, deviceType]
    );
  }
  return getDevice(room, deviceType);
}

async function updateDeviceMode(room, deviceType, mode) {
  await pool.query(
    `UPDATE devices SET mode = ? WHERE room = ? AND device_type = ?`,
    [mode, room, deviceType]
  );
  return getDevice(room, deviceType);
}

async function updateNodePresence(nodeId, isOnline) {
  const normalized = nodeId.toUpperCase();
  await pool.query(
    `UPDATE devices
     SET online = ?, last_seen = IF(?, NOW(), last_seen)
     WHERE node_id = ?`,
    [isOnline ? 1 : 0, isOnline ? 1 : 0, normalized]
  );
}

async function insertSensorLog(room, sensorType, value) {
  await pool.query(
    `INSERT INTO sensor_logs (room, sensor_type, value) VALUES (?, ?, ?)`,
    [room, sensorType, value]
  );
}

async function getSensorHistory(room, range = '24h') {
  const intervalSql = range === '7d' ? '7 DAY' : '24 HOUR';
  const [rows] = await pool.query(
    `SELECT sensor_type, value, recorded_at
     FROM sensor_logs
     WHERE room = ? AND recorded_at >= (NOW() - INTERVAL ${intervalSql})
     ORDER BY recorded_at ASC
     LIMIT 1200`,
    [room]
  );
  return rows;
}

async function getLatestReadings() {
  const [rows] = await pool.query(
    `SELECT sl.room, sl.sensor_type, sl.value, sl.recorded_at
     FROM sensor_logs sl
     INNER JOIN (
       SELECT room, sensor_type, MAX(id) AS max_id
       FROM sensor_logs
       GROUP BY room, sensor_type
     ) latest ON sl.id = latest.max_id`
  );
  return rows;
}

async function insertAuditLog({ eventType, severity = 'INFO', room = null, actor = 'system', details = '' }) {
  const [res] = await pool.query(
    `INSERT INTO security_audit_logs (event_type, severity, room, actor, details)
     VALUES (?, ?, ?, ?, ?)`,
    [eventType, severity, room, actor, details]
  );
  const [rows] = await pool.query(
    `SELECT id, event_type, severity, room, actor, details, created_at
     FROM security_audit_logs
     WHERE id = ?`,
    [res.insertId]
  );
  return rows[0];
}

async function getRecentAuditLogs(limit = 30) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  const [rows] = await pool.query(
    `SELECT id, event_type, severity, room, actor, details, created_at
     FROM security_audit_logs
     ORDER BY id DESC
     LIMIT ?`,
    [safeLimit]
  );
  return rows;
}

async function getThresholds() {
  const [rows] = await pool.query(
    `SELECT setting_key, setting_value FROM system_settings`
  );
  const merged = { ...config.defaultThresholds };
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(merged, row.setting_key)) {
      const num = Number(row.setting_value);
      if (Number.isFinite(num)) merged[row.setting_key] = num;
    }
  }
  return merged;
}

async function saveThresholds(nextValues) {
  const allowed = Object.keys(config.defaultThresholds);
  for (const key of allowed) {
    if (nextValues[key] === undefined) continue;
    const num = Number(nextValues[key]);
    if (!Number.isFinite(num)) continue;
    await pool.query(
      `INSERT INTO system_settings (setting_key, setting_value)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [key, String(num)]
    );
  }
  return getThresholds();
}

async function getRoutines() {
  const [routines] = await pool.query(
    `SELECT id, slug, name, description, icon FROM routines ORDER BY id ASC`
  );
  const [actions] = await pool.query(
    `SELECT ra.id, ra.routine_id, ra.device_id, ra.target_state, ra.execution_order,
            d.room, d.device_type, d.name AS device_name, d.node_id
     FROM routine_actions ra
     JOIN devices d ON d.id = ra.device_id
     ORDER BY ra.routine_id ASC, ra.execution_order ASC`
  );
  const byRoutine = new Map();
  for (const a of actions) {
    if (!byRoutine.has(a.routine_id)) byRoutine.set(a.routine_id, []);
    byRoutine.get(a.routine_id).push(a);
  }
  return routines.map((r) => ({
    ...r,
    actions: byRoutine.get(r.id) || [],
  }));
}

async function getRoutineById(id) {
  const routines = await getRoutines();
  return routines.find((r) => r.id === Number(id)) || null;
}

async function updateRoutine(id, { name, description, actions }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (name !== undefined || description !== undefined) {
      await conn.query(
        `UPDATE routines
         SET name = COALESCE(?, name),
             description = COALESCE(?, description)
         WHERE id = ?`,
        [name ?? null, description ?? null, Number(id)]
      );
    }
    if (Array.isArray(actions)) {
      await conn.query(`DELETE FROM routine_actions WHERE routine_id = ?`, [Number(id)]);
      for (let i = 0; i < actions.length; i += 1) {
        const a = actions[i];
        const target = String(a.target_state || '').toUpperCase();
        if (!['ON', 'OFF', 'AUTO', 'LOCKED'].includes(target)) continue;
        await conn.query(
          `INSERT INTO routine_actions (routine_id, device_id, target_state, execution_order)
           VALUES (?, ?, ?, ?)`,
          [Number(id), Number(a.device_id), target, Number(a.execution_order) || i + 1]
        );
      }
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  return getRoutineById(id);
}

module.exports = {
  pool,
  testConnection,
  getAllDevices,
  getDevice,
  updateDeviceState,
  updateDeviceMode,
  updateNodePresence,
  insertSensorLog,
  getSensorHistory,
  getLatestReadings,
  insertAuditLog,
  getRecentAuditLogs,
  getThresholds,
  saveThresholds,
  getRoutines,
  getRoutineById,
  updateRoutine,
};
