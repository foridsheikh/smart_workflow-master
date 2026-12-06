import initSqlJs from 'sql.js';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { env } from './env.js';
import { runMigrations, SCHEMA_VERSION } from './schema.js';
import { populateSeedData } from './seedData.js';

/*
 * sql.js keeps the whole SQLite database in memory and persists it either:
 *   1. Locally to disk (`backend/data/<DB_FILE>`) when N8N_DB_URL is unset, OR
 *   2. Remotely to n8n Data Tables (`N8N_DB_URL`) for stateless Vercel Serverless!
 *
 * All statements and transactions go through one exclusive queue so async writes
 * never interleave, and remote saves are awaited before a serverless request finishes.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const inMemory = env.DB_FILE === ':memory:';
const useN8nDb = !inMemory && Boolean(env.N8N_DB_URL);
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
let lastRemoteChecksum = null;
let remoteBootstrapped = false;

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

const queryAllRows = (sql) => {
  const res = db.exec(sql);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
};

export const extractDomainSnapshot = () => ({
  employees: queryAllRows(`
    SELECT e.id AS employeeId, e.employee_code AS employeeCode, e.full_name AS fullName,
           u.email, u.role, COALESCE(d.name, '') AS department, e.job_position AS jobPosition,
           e.daily_capacity_hours AS dailyCapacityHours, e.is_active AS isActive
    FROM employees e
    INNER JOIN users u ON u.id = e.user_id
    LEFT JOIN departments d ON d.id = e.department_id
    ORDER BY e.id ASC
  `),
  projects: queryAllRows(`
    SELECT p.id AS projectId, p.name, COALESCE(p.client_name, '') AS clientName,
           COALESCE(d.name, '') AS department, p.requires_membership AS requiresMembership,
           p.is_archived AS isArchived
    FROM projects p
    LEFT JOIN departments d ON d.id = p.department_id
    ORDER BY p.id ASC
  `),
  tasks: queryAllRows(`
    SELECT t.id AS taskId, t.title, p.name AS projectName, t.status, t.priority, t.points,
           t.estimated_hours AS estimatedHours, t.deadline,
           COALESCE(e.full_name, '') AS assignedTo,
           COALESCE(t.auto_assign_at, '') AS autoAssignAt,
           t.auto_assign_attempts AS autoAssignAttempts,
           t.auto_assign_paused AS autoAssignPaused
    FROM tasks t
    INNER JOIN projects p ON p.id = t.project_id
    LEFT JOIN task_assignments ta ON ta.task_id = t.id AND ta.is_current = 1
    LEFT JOIN employees e ON e.id = ta.employee_id
    ORDER BY t.id ASC
  `),
  points: queryAllRows(`
    SELECT ep.id AS entryId, e.full_name AS employeeName,
           COALESCE(ep.client_name, '') AS clientName, COALESCE(t.title, '') AS taskTitle,
           ep.points, ep.source, COALESCE(ep.reason, '') AS reason, ep.awarded_at AS awardedAt
    FROM employee_points ep
    INNER JOIN employees e ON e.id = ep.employee_id
    LEFT JOIN tasks t ON t.id = ep.task_id
    ORDER BY ep.id ASC
  `)
});

const n8nHeaders = () => ({
  'Content-Type': 'application/json',
  'x-n8n-secret': env.N8N_WEBHOOK_SECRET
});

const pushDbToN8n = async () => {
  if (!useN8nDb) return;
  const raw = Buffer.from(db.export());
  const gz = zlib.gzipSync(raw);
  const checksum = crypto.createHash('sha256').update(gz).digest('hex');
  const res = await fetch(env.N8N_DB_URL, {
    method: 'POST',
    headers: n8nHeaders(),
    body: JSON.stringify({
      storeKey: 'primary',
      schemaVersion: SCHEMA_VERSION,
      dbBase64: gz.toString('base64'),
      checksum,
      byteLength: raw.length
    })
  });
  if (!res.ok) {
    throw new Error(`Failed to persist DB to n8n (${res.status})`);
  }
  lastRemoteChecksum = checksum;

  if (env.N8N_SYNC_TABLES_URL) {
    try {
      await fetch(env.N8N_SYNC_TABLES_URL, {
        method: 'POST',
        headers: n8nHeaders(),
        body: JSON.stringify(extractDomainSnapshot())
      });
    } catch (err) {
      console.error('Failed to sync domain tables to n8n:', err.message);
    }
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

const saveDbAsync = async () => {
  if (inMemory) return;
  if (useN8nDb) {
    await pushDbToN8n();
  } else {
    saveDb();
  }
};

const initialise = () => {
  if (useN8nDb) {
    // Remote n8n state is fetched on first request via ensureDbSynced()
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
  lastRemoteChecksum = null;
  remoteBootstrapped = false;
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

/**
 * Ensures the in-memory SQLite instance matches the latest snapshot stored in n8n Data Tables.
 * Uses a fast checksum comparison so warm Vercel lambdas skip downloading unchanged blobs.
 */
export const ensureDbSynced = () => {
  if (!useN8nDb) return Promise.resolve();
  return runExclusive(async () => {
    const qs = remoteBootstrapped && lastRemoteChecksum ? `?checksum=${encodeURIComponent(lastRemoteChecksum)}` : '';
    const res = await fetch(`${env.N8N_DB_URL}${qs}`, { headers: n8nHeaders() });
    if (!res.ok) {
      throw new Error(`Failed to fetch DB state from n8n (${res.status})`);
    }
    const payload = await res.json();
    if (!payload.exists) {
      db.close();
      db = new SQL.Database();
      ensureSchemaAndSeed();
      await pushDbToN8n();
      remoteBootstrapped = true;
      return;
    }
    if (payload.unchanged && remoteBootstrapped) {
      return;
    }
    const gz = Buffer.from(payload.dbBase64, 'base64');
    const raw = zlib.gunzipSync(gz);
    db.close();
    db = new SQL.Database(raw);
    const prevVersion = schemaVersionOf(db);
    ensureSchemaAndSeed();
    lastRemoteChecksum = payload.checksum;
    remoteBootstrapped = true;
    if (prevVersion < SCHEMA_VERSION) {
      await pushDbToN8n();
    }
  });
};

/**
 * Executes a single statement. SELECT-like statements resolve to an array of
 * row objects; writes resolve to { insertId, affectedRows }.
 */
export const query = (sql, params = []) =>
  runExclusive(async () => {
    db.exec('PRAGMA foreign_keys = ON;');
    const result = execute(sql, params);
    if (isWrite(result)) await saveDbAsync();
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
    db.exec('BEGIN IMMEDIATE');
    const tx = {
      query: async (sql, params = []) => execute(sql, params),
      queryOne: async (sql, params = []) => execute(sql, params)[0] || null
    };
    try {
      const result = await callback(tx);
      db.exec('COMMIT');
      await saveDbAsync();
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
