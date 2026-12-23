-- ============================================================================
-- Smart Home & Automated Garden System — MySQL Schema & Seed Data
-- Compatible with Laragon MySQL 8.0+ / MariaDB 10.6+
-- Import via HeidiSQL / phpMyAdmin or run: npm run init-db
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `smart_home_garden`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `smart_home_garden`;

-- ----------------------------------------------------------------------------
-- 1. devices: Current actuator states, control mode, and node online status
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `devices` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `node_id` VARCHAR(8) NOT NULL COMMENT 'N1..N6 (uppercase)',
  `room` VARCHAR(32) NOT NULL COMMENT 'entry, living, kitchen, bedroom, bathroom, garden',
  `device_type` VARCHAR(32) NOT NULL COMMENT 'led, fan, door, pump',
  `name` VARCHAR(64) NOT NULL,
  `mode` ENUM('AUTO', 'MANUAL') NOT NULL DEFAULT 'AUTO',
  `current_state` VARCHAR(16) NOT NULL DEFAULT 'OFF' COMMENT 'ON, OFF, LOCKED, UNLOCKED',
  `online` BOOLEAN NOT NULL DEFAULT FALSE,
  `last_seen` TIMESTAMP NULL DEFAULT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_room_device` (`room`, `device_type`),
  KEY `idx_devices_node` (`node_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 2. sensor_logs: Time-series telemetry for 24h & 7d charts
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `sensor_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `room` VARCHAR(32) NOT NULL,
  `sensor_type` VARCHAR(32) NOT NULL COMMENT 'temp, humidity, light, moisture, fire, doorbell',
  `value` FLOAT NOT NULL,
  `recorded_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sensor_room_type_time` (`room`, `sensor_type`, `recorded_at`),
  KEY `idx_sensor_recorded_at` (`recorded_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 3. routines: Parent table for multi-device scenes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `routines` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `slug` VARCHAR(32) NOT NULL,
  `name` VARCHAR(64) NOT NULL,
  `description` VARCHAR(255) NOT NULL DEFAULT '',
  `icon` VARCHAR(16) NOT NULL DEFAULT '✨',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_routine_slug` (`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 4. routine_actions: Ordered actuator commands executed by a routine
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `routine_actions` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `routine_id` INT UNSIGNED NOT NULL,
  `device_id` INT UNSIGNED NOT NULL,
  `target_state` VARCHAR(16) NOT NULL COMMENT 'ON, OFF, AUTO, LOCKED',
  `execution_order` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_routine_device` (`routine_id`, `device_id`),
  KEY `idx_routine_order` (`routine_id`, `execution_order`),
  CONSTRAINT `fk_ra_routine` FOREIGN KEY (`routine_id`) REFERENCES `routines` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ra_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 5. security_audit_logs: Alarms, PIN attempts, door unlocks, routine runs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `security_audit_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_type` VARCHAR(48) NOT NULL COMMENT 'DOOR_UNLOCK, FAILED_PIN, FIRE_ALARM, FIRE_ACK, FIRE_CLEAR, DOORBELL, ROUTINE_RUN, THRESHOLD_WARN, CONFIG_UPDATE',
  `severity` ENUM('INFO', 'WARN', 'CRITICAL') NOT NULL DEFAULT 'INFO',
  `room` VARCHAR(32) NULL DEFAULT NULL,
  `actor` VARCHAR(64) NOT NULL DEFAULT 'system',
  `details` TEXT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_created_at` (`created_at`),
  KEY `idx_audit_type` (`event_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 6. system_settings: Persisted automation thresholds (synced to MQTT retained)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `system_settings` (
  `setting_key` VARCHAR(64) NOT NULL,
  `setting_value` VARCHAR(255) NOT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Seed Data
-- ============================================================================

INSERT INTO `devices` (`node_id`, `room`, `device_type`, `name`, `mode`, `current_state`, `online`)
VALUES
  ('N1', 'entry',    'led',  'Entryway Light',      'AUTO',   'OFF',    FALSE),
  ('N1', 'entry',    'door', 'Front Door Lock',     'MANUAL', 'LOCKED', FALSE),
  ('N2', 'living',   'led',  'Living Room Light',   'AUTO',   'OFF',    FALSE),
  ('N2', 'living',   'fan',  'Living Room Fan',     'AUTO',   'OFF',    FALSE),
  ('N3', 'kitchen',  'led',  'Kitchen Light',       'AUTO',   'OFF',    FALSE),
  ('N3', 'kitchen',  'fan',  'Kitchen Fan',         'AUTO',   'OFF',    FALSE),
  ('N4', 'bedroom',  'led',  'Bedroom Light',       'AUTO',   'OFF',    FALSE),
  ('N4', 'bedroom',  'fan',  'Bedroom Fan',         'AUTO',   'OFF',    FALSE),
  ('N5', 'bathroom', 'led',  'Bathroom Light',      'AUTO',   'OFF',    FALSE),
  ('N5', 'bathroom', 'fan',  'Bathroom Exhaust Fan','AUTO',   'OFF',    FALSE),
  ('N6', 'garden',   'pump', 'Garden Water Pump',   'AUTO',   'OFF',    FALSE)
ON DUPLICATE KEY UPDATE
  `name` = VALUES(`name`),
  `node_id` = VALUES(`node_id`);

INSERT INTO `system_settings` (`setting_key`, `setting_value`)
VALUES
  ('tempHigh',      '28'),
  ('tempLow',       '26'),
  ('bathHumHigh',   '75'),
  ('bathHumLow',    '60'),
  ('soilLow',       '25'),
  ('soilHigh',      '60'),
  ('maxPumpRunSec', '30')
ON DUPLICATE KEY UPDATE
  `setting_key` = `setting_key`;

INSERT INTO `routines` (`slug`, `name`, `description`, `icon`)
VALUES
  ('sleep', 'Sleep Routine', 'Locks front door, turns off common lights, keeps bedroom/fans in AUTO.', '🌙'),
  ('away',  'Away Routine',  'Locks door, turns off all indoor lights & fans, keeps garden irrigation AUTO.', '🔒'),
  ('guest', 'Guest Mode',    'Turns on entryway & living room lights, keeps fans comfortable in AUTO.', '👋')
ON DUPLICATE KEY UPDATE
  `name` = VALUES(`name`),
  `description` = VALUES(`description`),
  `icon` = VALUES(`icon`);

-- Seed routine actions cleanly using subqueries so IDs stay dynamic
INSERT IGNORE INTO `routine_actions` (`routine_id`, `device_id`, `target_state`, `execution_order`)
SELECT r.id, d.id, x.target_state, x.exec_order
FROM (
  SELECT 'sleep' AS slug, 'entry'    AS room, 'door' AS dtype, 'LOCKED' AS target_state, 1 AS exec_order
  UNION ALL SELECT 'sleep', 'entry',    'led',  'OFF',  2
  UNION ALL SELECT 'sleep', 'living',   'led',  'OFF',  3
  UNION ALL SELECT 'sleep', 'kitchen',  'led',  'OFF',  4
  UNION ALL SELECT 'sleep', 'bathroom', 'led',  'OFF',  5
  UNION ALL SELECT 'sleep', 'bedroom',  'led',  'OFF',  6
  UNION ALL SELECT 'sleep', 'living',   'fan',  'AUTO', 7
  UNION ALL SELECT 'sleep', 'bedroom',  'fan',  'AUTO', 8

  UNION ALL SELECT 'away', 'entry',    'door', 'LOCKED', 1
  UNION ALL SELECT 'away', 'entry',    'led',  'OFF',    2
  UNION ALL SELECT 'away', 'living',   'led',  'OFF',    3
  UNION ALL SELECT 'away', 'living',   'fan',  'OFF',    4
  UNION ALL SELECT 'away', 'kitchen',  'led',  'OFF',    5
  UNION ALL SELECT 'away', 'kitchen',  'fan',  'OFF',    6
  UNION ALL SELECT 'away', 'bedroom',  'led',  'OFF',    7
  UNION ALL SELECT 'away', 'bedroom',  'fan',  'OFF',    8
  UNION ALL SELECT 'away', 'bathroom', 'led',  'OFF',    9
  UNION ALL SELECT 'away', 'bathroom', 'fan',  'OFF',    10
  UNION ALL SELECT 'away', 'garden',   'pump', 'AUTO',   11

  UNION ALL SELECT 'guest', 'entry',    'led',  'ON',   1
  UNION ALL SELECT 'guest', 'living',   'led',  'ON',   2
  UNION ALL SELECT 'guest', 'living',   'fan',  'AUTO', 3
  UNION ALL SELECT 'guest', 'kitchen',  'led',  'ON',   4
  UNION ALL SELECT 'guest', 'bathroom', 'led',  'AUTO', 5
) AS x
JOIN `routines` r ON r.slug = x.slug
JOIN `devices`  d ON d.room = x.room AND d.device_type = x.dtype;

-- Optional retention cleanup query (run manually or via MySQL Event Scheduler):
-- DELETE FROM sensor_logs WHERE recorded_at < (NOW() - INTERVAL 30 DAY);
