// SurrealDB connection and initialization
import { Surreal } from 'surrealdb';
import { SCHEMA, SCHEMA_UPDATES } from './schema.js';
import { incrementCounter, logError, logInfo, logWarn } from './telemetry.js';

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
      await db.query('RETURN 1');
      return db;
    } catch {
      incrementCounter('db_reconnects');
      logWarn('db.connection_lost', { url: SURREAL_URL });
      db = null;
    }
  }

  // Retry with exponential backoff
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      db = await createConnection();
      if (attempt > 0) {
        logInfo('db.reconnected', { attempts: attempt + 1, url: SURREAL_URL });
      }
      return db;
    } catch (err) {
      lastError = err as Error;
      const delay = RETRY_BASE_MS * Math.pow(2, attempt);
      incrementCounter('db_connection_failures');
      logError('db.connection_failed', {
        attempt: attempt + 1,
        max_retries: MAX_RETRIES,
        delay_ms: delay,
        message: lastError.message,
        url: SURREAL_URL,
      });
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
      logWarn('db.schema_warning', { message: (err as Error).message });
    }
  }

  for (const stmt of SCHEMA_UPDATES) {
    try {
      await conn.query(stmt);
    } catch (err) {
      errors++;
      logWarn('db.schema_update_warning', { message: (err as Error).message });
    }
  }
  logInfo('db.schema_initialized', { statements: statements.length, warnings: errors });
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
