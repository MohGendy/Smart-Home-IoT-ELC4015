'use strict';

require('dotenv').config();

const DEFAULT_THRESHOLDS = {
  tempHigh: 28,
  tempLow: 26,
  bathHumHigh: 75,
  bathHumLow: 60,
  soilLow: 25,
  soilHigh: 60,
  maxPumpRunSec: 30,
};

module.exports = {
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '0.0.0.0',
  mqttPort: Number(process.env.MQTT_PORT) || 1883,
  mqttBridgeUrl: (process.env.MQTT_BRIDGE_URL || '').trim(),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'smart_home_garden',
  },
  securityMode: (process.env.SECURITY_MODE || 'sim').toLowerCase(),
  adminPin: process.env.ADMIN_PIN || '1234',
  adminPinHash: (process.env.ADMIN_PIN_HASH || '').trim(),
  doorHmacSecret: process.env.DOOR_HMAC_SECRET || 'smart-home-dev-secret-change-me',
  mqttNodeUsername: process.env.MQTT_NODE_USERNAME || 'esp_node',
  mqttNodePassword: process.env.MQTT_NODE_PASSWORD || 'esp_node_secret',
  defaultThresholds: DEFAULT_THRESHOLDS,
};
