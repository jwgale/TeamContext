// SurrealDB connection and initialization
import { Surreal } from 'surrealdb';
import { SCHEMA } from './schema.js';

const SURREAL_URL = process.env.SURREAL_URL || 'http://127.0.0.1:8000';
const SURREAL_USER = process.env.SURREAL_USER || 'root';
const SURREAL_PASS = process.env.SURREAL_PASS || 'root';

let db: Surreal | null = null;

async function createConnection(): Promise<Surreal> {
  const conn = new Surreal();
  await conn.connect(SURREAL_URL);
  await conn.signin({ username: SURREAL_USER, password: SURREAL_PASS });
  await conn.use({ namespace: 'scl', database: 'context' });
  return conn;
}

export async function getDb(): Promise<Surreal> {
  if (db) {
    // Verify connection is still alive
    try {
      await db.query('SELECT 1');
      return db;
    } catch {
      // Connection lost — reconnect
      console.log('SurrealDB connection lost, reconnecting...');
      db = null;
    }
  }

  db = await createConnection();
  return db;
}

export async function initSchema(): Promise<void> {
  const conn = await getDb();
  const statements = SCHEMA
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0 && !s.startsWith('--'));

  for (const stmt of statements) {
    try {
      await conn.query(stmt);
    } catch (err) {
      console.error(`Schema statement warning: ${(err as Error).message}`);
    }
  }
  console.log('Schema initialized');
}

export async function closeDb(): Promise<void> {
  if (db) {
    await db.close();
    db = null;
  }
}
