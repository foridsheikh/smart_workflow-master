import { createClient } from '@libsql/client';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { env } from './env.js';
import { readSchemaVersion, runMigrations, SCHEMA_VERSION } from './schema.js';
import { populateSeedData } from './seedData.js';
import { ackBatch, applyRow, flushOutbox, pullBatch, queueAllRows, queueRow, scheduleFlush, syncEnabled, syncIdle } from './rowSync.js';

/*
 * One libSQL database for every mode:
 *   - TURSO_DATABASE_URL set: hosted Turso, shared by every server / Vercel instance.
 *   - otherwise: the local file backend/data/<DB_FILE>, or ':memory:' for tests.
 * Changed rows reach n8n through the transactional outbox (see rowSync.js).
 *
 * Writes and transactions from this process run one at a time through a queue.
 * On Turso, reads skip the queue; locally everything is queued because the
 * single-file database allows one writer at a time.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const remote = Boolean(env.TURSO_DATABASE_URL);
const inMemory = !remote && env.DB_FILE === ':memory:';
const dbDir = path.resolve(__dirname, '../../data');
const dbPath = remote || inMemory ? null : path.resolve(dbDir, env.DB_FILE);

const open = () => {
  if (remote) return createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN || undefined, intMode: 'number' });
  if (dbPath) fs.mkdirSync(dbDir, { recursive: true });
  return createClient({ url: inMemory ? ':memory:' : `file:${dbPath.replace(/\\/g, '/')}`, intMode: 'number' });
};

let client = open();

export const getStorageMode = () => (remote ? 'turso' : inMemory ? 'memory' : 'local-sqlite');

/** Details of the last startup migration, reported by `npm run db:migrate`. */
export const migrationReport = { from: 0, to: 0, backup: null, seeded: false };

/** Copies the local database file before an upgrade so a failed migration can be rolled back. */
const backupBeforeMigration = (fromVersion) => {
  if (!dbPath || !fs.existsSync(dbPath) || fromVersion === 0 || fromVersion >= SCHEMA_VERSION) return null;
  const dir = path.join(dbDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `${path.basename(dbPath, '.db')}.v${fromVersion}.${stamp}.db`);
  fs.copyFileSync(dbPath, target);
  return target;
};

const initialise = async () => {
  const before = await readSchemaVersion(client);
  migrationReport.backup = backupBeforeMigration(before);
  const { from, to } = await runMigrations(client);
  Object.assign(migrationReport, { from, to, seeded: false });
  if (from !== to && from > 0 && dbPath) {
    console.log(`Database migrated v${from} → v${to} (backup: ${migrationReport.backup})`);
  }
  const users = Number((await client.execute('SELECT COUNT(*) AS n FROM users')).rows[0].n);
  if (users === 0) {
    // A hosted database is filled by `npm run db:import`, never with demo data by accident.
    if (remote) console.warn('The Turso database has no users yet. Run "npm run db:import" to copy your data into it.');
    else {
      await populateSeedData(client);
      migrationReport.seeded = true;
    }
  }
  // Local runs without n8n never send the outbox, so start each run with it empty.
  if (!remote && !syncEnabled) await client.execute('DELETE FROM sync_outbox');
};

let ready = initialise();
ready.catch(() => {}); // reported to whoever awaits it

/** Resolves once migrations have run. The API awaits it before every request. */
export const ensureDbReady = () => ready;

// ---------------------------------------------------------------------------
// Statement execution
// ---------------------------------------------------------------------------

const normaliseParams = (params) =>
  params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });

/** SELECT-like statements give plain row objects; writes give { insertId, affectedRows }. */
const execute = async (target, sql, params = []) => {
  const rs = await target.execute({ sql, args: normaliseParams(params) });
  if (rs.columns.length > 0) {
    return rs.rows.map((row) => Object.fromEntries(rs.columns.map((name, i) => [name, row[i]])));
  }
  return { insertId: Number(rs.lastInsertRowid ?? 0), affectedRows: rs.rowsAffected };
};

const isWrite = (result) => !Array.isArray(result);
const READ_ONLY = /^\s*(SELECT|PRAGMA|EXPLAIN)\b/i;

let tail = Promise.resolve();

const runExclusive = (fn) => {
  const run = tail.then(fn);
  tail = run.catch(() => {});
  return run;
};

/** Statements issued by the sync itself: queued like any write, but they never schedule another flush. */
const syncExecutor = {
  query: async (sql, params = []) => {
    await ready;
    return !remote || !READ_ONLY.test(sql) ? runExclusive(() => execute(client, sql, params)) : execute(client, sql, params);
  }
};

/** Runs after a committed write: send the outbox to n8n once the request is done. */
const afterWrite = () => scheduleFlush(syncExecutor);

/**
 * Executes a single statement. SELECT-like statements resolve to an array of
 * row objects; writes resolve to { insertId, affectedRows }.
 */
export const query = async (sql, params = []) => {
  await ready;
  const run = async () => {
    const result = await execute(client, sql, params);
    if (isWrite(result)) afterWrite();
    return result;
  };
  return remote && READ_ONLY.test(sql) ? run() : runExclusive(run);
};

export const queryOne = async (sql, params = []) => {
  const rows = await query(sql, params);
  return rows[0] || null;
};

/**
 * Runs `callback(tx)` inside a write transaction. `tx.query` / `tx.queryOne`
 * have the same contract as the module-level helpers. Any thrown error rolls back.
 */
export const withTransaction = async (callback) => {
  await ready;
  return runExclusive(async () => {
    const transaction = await client.transaction('write');
    const tx = {
      query: (sql, params = []) => execute(transaction, sql, params),
      queryOne: async (sql, params = []) => (await execute(transaction, sql, params))[0] || null
    };
    try {
      const result = await callback(tx);
      await transaction.commit();
      afterWrite();
      return result;
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    } finally {
      transaction.close();
    }
  });
};

/** The default executor; repositories accept an optional `tx` that has the same shape. */
export const defaultExecutor = { query, queryOne };

// ---------------------------------------------------------------------------
// n8n sync entry points
// ---------------------------------------------------------------------------

/** Applies one row received from n8n. */
export const syncRowFromN8n = async (event) => {
  try {
    return await withTransaction((tx) => applyRow(tx, event));
  } catch (err) {
    // A refused delete (row still referenced) is sent back so n8n shows it again.
    if (event.action === 'delete' && !err.statusCode) {
      await queueRow(syncExecutor, event.table, event.id).catch(() => {});
      scheduleFlush(syncExecutor);
    }
    throw err;
  }
};

/** Sends everything due in the outbox now; returns the number of rows sent and still waiting. */
export const flushSync = async () => {
  // Without n8n, a local database has nobody to send to: keep the outbox from growing.
  if (!syncEnabled && !remote) await syncExecutor.query('DELETE FROM sync_outbox');
  const sent = await flushOutbox(syncExecutor);
  const [{ pending }] = await syncExecutor.query('SELECT COUNT(*) AS pending FROM sync_outbox');
  return { sent, pending: Number(pending) };
};

/** Pull mode: the oldest outbox entries as events, plus their ids for the ack. */
export const pullSyncBatch = (limit) => pullBatch(syncExecutor, limit);

/** Pull mode: removes the entries n8n has stored. */
export const ackSyncBatch = (ids) => ackBatch(syncExecutor, ids);

/** Queues every row for n8n (first fill or repair) and sends it. */
export const pushAllRows = async () => {
  const queued = await queueAllRows(syncExecutor);
  const result = await flushSync();
  return { queued, ...result };
};

export { syncIdle };

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/** Sends what is still queued, then closes the connection (server shutdown). */
export const closeDb = async () => {
  await syncIdle().catch(() => {});
  client.close();
};

/** Drops everything and re-creates schema + demo data (db:reset and tests). Refuses on Turso. */
export const resetDatabase = async () => {
  if (remote) throw new Error('Refusing to reset the hosted Turso database.');
  await ready.catch(() => {});
  await syncIdle();
  await runExclusive(async () => {
    client.close();
    if (dbPath) for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
    client = open();
    ready = initialise();
    await ready;
  });
};
