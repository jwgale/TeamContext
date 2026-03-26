// SurrealDB connection and initialization
import { Surreal } from 'surrealdb';
import { SCHEMA } from './schema.js';

const SURREAL_URL = process.env.SURREAL_URL || 'http://127.0.0.1:8000';
const SURREAL_USER = process.env.SURREAL_USER || 'root';
const SURREAL_PASS = process.env.SURREAL_PASS || 'root';

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 500;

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
      console.log('SurrealDB connection lost, reconnecting...');
      db = null;
    }
  }

  // Retry with exponential backoff
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      db = await createConnection();
      if (attempt > 0) {
        console.log(`SurrealDB reconnected after ${attempt + 1} attempts`);
      }
      return db;
    } catch (err) {
      lastError = err as Error;
      const delay = RETRY_BASE_MS * Math.pow(2, attempt);
      console.error(`SurrealDB connection attempt ${attempt + 1}/${MAX_RETRIES} failed: ${lastError.message}`);
      if (attempt < MAX_RETRIES - 1) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  throw new Error(`SurrealDB connection failed after ${MAX_RETRIES} attempts: ${lastError?.message}`);
}

export async function initSchema(): Promise<void> {
  const conn = await getDb();
  const statements = SCHEMA
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0 && !s.startsWith('--'));

  let errors = 0;
  for (const stmt of statements) {
    try {
      await conn.query(stmt);
    } catch (err) {
      errors++;
      console.error(`Schema statement warning: ${(err as Error).message}`);
    }
  }
  console.log(`Schema initialized (${statements.length} statements, ${errors} warnings)`);
}

export async function closeDb(): Promise<void> {
  if (db) {
    try {
      await db.close();
    } catch {
      // Ignore close errors
    }
    db = null;
  }
}
