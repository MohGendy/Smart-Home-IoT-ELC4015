'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('./config');

async function verifyAdminPin(pin) {
  const input = String(pin || '').trim();
  if (!input) return false;
  if (config.adminPinHash) {
    return bcrypt.compare(input, config.adminPinHash);
  }
  return crypto.timingSafeEqual(
    Buffer.from(input.padEnd(32, '\0')),
    Buffer.from(String(config.adminPin).padEnd(32, '\0'))
  );
}

function signDoorCommand(cmd) {
  const nonce = crypto.randomBytes(8).toString('hex');
  const ts = Math.floor(Date.now() / 1000);
  const message = `${cmd}:${nonce}:${ts}`;
  const hmac = crypto
    .createHmac('sha256', config.doorHmacSecret)
    .update(message)
    .digest('hex');

  return { cmd, nonce, ts, hmac };
}

function verifyDoorCommand(payload, seenNonces = new Set(), maxAgeSec = 10) {
  if (!payload || typeof payload !== 'object') return false;
  const { cmd, nonce, ts, hmac } = payload;
  if (!cmd || !nonce || !ts || !hmac) return false;

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(ts)) > maxAgeSec) return false;
  if (seenNonces.has(nonce)) return false;

  const expected = crypto
    .createHmac('sha256', config.doorHmacSecret)
    .update(`${cmd}:${nonce}:${ts}`)
    .digest('hex');

  const valid =
    expected.length === String(hmac).length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(hmac)));

  if (valid) {
    seenNonces.add(nonce);
    setTimeout(() => seenNonces.delete(nonce), maxAgeSec * 2000).unref();
  }
  return valid;
}

module.exports = {
  verifyAdminPin,
  signDoorCommand,
  verifyDoorCommand,
};
