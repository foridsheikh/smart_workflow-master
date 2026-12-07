import initSqlJs from 'sql.js';
import path from 'path';
import fs from 'fs';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { env } from './env.js';
import { runMigrations, SCHEMA_VERSION } from './schema.js';
import { populateSeedData } from './seedData.js';
import {
  TABLES,
  allRowEvents,
  applyRow,
  drainChanges,
  ensureTracking,
  eventForRow,
  fetchRemoteTables,
  loadTables,
  sendEvents,
  syncEnabled,
  syncIdle
} from './rowSync.js';

/*
 * sql.js keeps the whole SQLite database in memory.
 *   - Normal server: persisted to `backend/data/<DB_FILE>`.
 *   - Vercel Serverless: loaded row by row from n8n Data Tables.
 * With N8N_ROW_SYNC_URL set, every changed row is also sent to n8n (see rowSync.js).
 *
 * All statements and transactions go through one exclusive queue so async writes
 * never interleave.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const inMemory = env.DB_FILE === ':memory:';
const useN8nDb = !inMemory && env.IS_VERCEL && syncEnabled;
const dbDir = path.resolve(__dirname, '../../data');
const dbPath = inMemory || useN8nDb || env.IS_VERCEL ? null : path.resolve(dbDir, env.DB_FILE);

let wasmBinary;
try {
  wasmBinary = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
} catch {
  const fallbackWasm = path.resolve(__dirname, '../../node_modules/sql.js/dist/sql-wasm.wasm');
  if (fs.existsSync(fallbackWasm)) wasmBinary = fs.readFileSync(fallbackWasm);
}

const SQL = await initSqlJs(wasmBinary ? { wasmBinary } : undefined);

const openDatabase = () => {
  if (dbPath && fs.existsSync(dbPath)) {
    return new SQL.Database(fs.readFileSync(dbPath));
  }
  return new SQL.Database();
};

export let db = openDatabase();
let lastSyncAt = 0;
let writeCount = 0;

export const getStorageMode = () => (inMemory ? 'memory' : useN8nDb ? 'n8n-data-tables' : 'local-sqlite');

const schemaVersionOf = (database) => database.exec('PRAGMA user_version')[0].values[0][0];

/** Details of the last startup migration, reported by `npm run db:migrate`. */
export const migrationReport = { from: 0, to: 0, backup: null };

/** Copies the database file before an upgrade so a failed or unwanted migration can be rolled back. */
const backupBeforeMigration = (fromVersion) => {
  if (inMemory || useN8nDb || !fs.existsSync(dbPath) || fromVersion === 0 || fromVersion >= SCHEMA_VERSION) return null;
  const dir = path.join(dbDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `${path.basename(dbPath, '.db')}.v${fromVersion}.${stamp}.db`);
  fs.copyFileSync(dbPath, target);
  return target;
};

const ensureSchemaAndSeed = () => {
  db.exec('PRAGMA foreign_keys = ON;');
  migrationReport.from = schemaVersionOf(db);
  migrationReport.backup = backupBeforeMigration(migrationReport.from);
  runMigrations(db);
  migrationReport.to = schemaVersionOf(db);
  if (migrationReport.from !== migrationReport.to && !inMemory && !useN8nDb && migrationReport.from > 0) {
    console.log(`Database migrated v${migrationReport.from} → v${migrationReport.to} (backup: ${migrationReport.backup})`);
  }
  const [{ values }] = db.exec('SELECT COUNT(*) FROM users');
  if (values[0][0] === 0) {
    populateSeedData(db);
  }
};

/** Writes the database to disk atomically (local mode). */
export const saveDb = () => {
  if (inMemory || useN8nDb) return;
  try {
    if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
    const tmp = `${dbPath}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(db.export()));
    fs.renameSync(tmp, dbPath);
  } catch (err) {
    console.error('Failed to save SQLite DB to disk:', err.message);
  }
};

/** Runs after a committed write: queue the changed rows for n8n, then persist. */
const afterWrite = (skip) => {
  writeCount += 1;
  const events = drainChanges(db, skip);
  saveDb();
  sendEvents(events);
};

const initialise = () => {
  if (useN8nDb) {
    // Rows are loaded from n8n on the first request via ensureDbSynced()
    return;
  }
  ensureSchemaAndSeed();
  saveDb();
};

initialise();

/** Drops everything and re-creates schema + seed data (used by db:reset and tests). */
export const resetDatabase = () => {
  db.close();
  db = new SQL.Database();
  lastSyncAt = 0;
  ensureSchemaAndSeed();
  saveDb();
};

// ---------------------------------------------------------------------------
// Low-level statement execution
// ---------------------------------------------------------------------------

const normaliseParams = (params) =>
  params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });

const execute = (sql, params = []) => {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(normaliseParams(params));
    const columns = stmt.getColumnNames();
    if (columns.length > 0) {
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    }
    stmt.step();
  } finally {
    stmt.free();
  }
  const [{ values }] = db.exec('SELECT last_insert_rowid(), changes()');
  return { insertId: Number(values[0][0]), affectedRows: Number(values[0][1]) };
};

const isWrite = (result) => !Array.isArray(result);

// ---------------------------------------------------------------------------
// Exclusive queue
// ---------------------------------------------------------------------------

let tail = Promise.resolve();

const runExclusive = (fn) => {
  const run = tail.then(fn);
  tail = run.catch(() => {});
  return run;
};

/** Rebuilds the in-memory database from the n8n Data Tables. */
const hydrate = async () => {
  await syncIdle();
  const writesBefore = writeCount;
  const tables = await fetchRemoteTables();
  await runExclusive(() => {
    // A write landed while we were reading: keep the newer local copy and retry later.
    if (lastSyncAt && writeCount !== writesBefore) return;
    db.close();
    db = new SQL.Database();
    runMigrations(db);
    if (tables.users?.length) {
      loadTables(db, tables);
    } else {
      ensureSchemaAndSeed();
      sendEvents(allRowEvents(db));
    }
    lastSyncAt = Date.now();
  });
};

let hydrating = null;

/** Serverless only: load rows from n8n, then refresh once they are older than N8N_REFRESH_SECONDS. */
export const ensureDbSynced = async () => {
  if (!useN8nDb || (lastSyncAt && Date.now() - lastSyncAt < env.N8N_REFRESH_SECONDS * 1000)) return;
  hydrating ||= hydrate().finally(() => {
    hydrating = null;
  });
  try {
    await hydrating;
  } catch (err) {
    if (!lastSyncAt) throw err;
    console.error(err.message);
  }
};

/** Sends every row to n8n, for the first fill of the Data Tables. */
export const pushAllRows = async () => {
  const events = await runExclusive(() => allRowEvents(db));
  sendEvents(events);
  await syncIdle();
  return events.length;
};

/** Applies one row received from n8n. */
export const syncRowFromN8n = async (event) => {
  if (!Object.hasOwn(TABLES, event.table)) {
    throw Object.assign(new Error(`Unknown table: ${event.table}`), { statusCode: 400 });
  }
  try {
    return await withTransaction((tx) => applyRow(db, tx, event));
  } catch (err) {
    // A refused delete (row still referenced) is restored in n8n.
    if (event.action === 'delete') {
      const restore = await runExclusive(() => eventForRow(db, event.table, event.id));
      if (restore) sendEvents([restore]);
    }
    throw err;
  }
};

/**
 * Executes a single statement. SELECT-like statements resolve to an array of
 * row objects; writes resolve to { insertId, affectedRows }.
 */
export const query = (sql, params = []) =>
  runExclusive(async () => {
    db.exec('PRAGMA foreign_keys = ON;');
    ensureTracking(db);
    const result = execute(sql, params);
    if (isWrite(result)) afterWrite();
    return result;
  });

export const queryOne = async (sql, params = []) => {
  const rows = await query(sql, params);
  return rows[0] || null;
};

/**
 * Runs `callback(tx)` inside BEGIN/COMMIT. `tx.query` / `tx.queryOne` have
 * the same contract as the module-level helpers. Any thrown error rolls back.
 */
export const withTransaction = (callback) =>
  runExclusive(async () => {
    db.exec('PRAGMA foreign_keys = ON;');
    ensureTracking(db);
    db.exec('BEGIN IMMEDIATE');
    const tx = {
      query: async (sql, params = []) => execute(sql, params),
      queryOne: async (sql, params = []) => execute(sql, params)[0] || null
    };
    try {
      const result = await callback(tx);
      db.exec('COMMIT');
      afterWrite(tx.skip);
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // transaction already closed
      }
      throw error;
    }
  });

/** The default executor; repositories accept an optional `tx` that has the same shape. */
export const defaultExecutor = { query, queryOne };
