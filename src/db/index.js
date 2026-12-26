// One small database wrapper. In production it talks to Postgres (Neon) through `pg`.
// Without DATABASE_URL it uses PGlite, a real Postgres compiled to WebAssembly that runs in memory,
// so tests and local runs need no database server.
import { readFile } from 'node:fs/promises';
import { config } from '../config.js';

let client;

export async function initDb({ url = config.databaseUrl } = {}) {
  if (client) return client;
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 5, ssl: url.includes('localhost') ? false : { rejectUnauthorized: false } });
    client = { query: (text, params) => pool.query(text, params), close: () => pool.end(), kind: 'postgres' };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite();
    client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql), close: () => db.close(), kind: 'pglite' };
  }
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  if (client.exec) await client.exec(schema);
  else await client.query(schema);
  return client;
}

export async function query(text, params = []) {
  if (!client) throw new Error('Database not initialised');
  const res = await client.query(text, params);
  return res.rows;
}

export async function one(text, params = []) {
  const rows = await query(text, params);
  return rows[0] || null;
}

export async function closeDb() {
  if (client) await client.close();
  client = undefined;
}
