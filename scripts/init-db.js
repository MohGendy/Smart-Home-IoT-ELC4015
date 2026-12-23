'use strict';

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config();

async function main() {
  const schemaPath = path.join(__dirname, '..', 'database', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });

  try {
    console.log('[init-db] Applying database/schema.sql to MySQL...');
    await conn.query(sql);
    console.log('[init-db] Success! Database "smart_home_garden" is ready.');
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('[init-db] Failed:', err.message);
  console.error('[init-db] Make sure Laragon MySQL is started and .env credentials match.');
  process.exit(1);
});
