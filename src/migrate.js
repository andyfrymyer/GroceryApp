import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const sql = fs.readFileSync(path.join(dir, '..', 'db', 'schema.sql'), 'utf8');

const result = await pool.query(sql).then(() => 'ok').catch((e) => e);
if (result !== 'ok') {
  console.error('Migration failed:', result.message);
  process.exit(1);
}
console.log('Schema applied.');
await pool.end();
