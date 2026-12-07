/*
 * Single-row sync between SQLite and n8n Data Tables.
 *
 * Outbound: TEMP triggers note every inserted/updated/deleted row (including
 * cascades), and each one is POSTed to n8n as { table, action, id, data }
 * without blocking the API response.
 * Inbound: applyRow() writes one n8n row back into SQLite.
 */
import bcrypt from 'bcryptjs';
import { env } from './env.js';

/** Every schema table and its primary key, parents before children. */
export const TABLES = {
  departments: ['id'],
  users: ['id'],
  employees: ['id'],
  skills: ['id'],
  employee_skills: ['employee_id', 'skill_id'],
  projects: ['id'],
  project_members: ['project_id', 'employee_id'],
  tasks: ['id'],
  task_skills: ['task_id', 'skill_id'],
  task_assignments: ['id'],
  work_logs: ['id'],
  task_history: ['id'],
  comments: ['id'],
  attachments: ['id'],
  notifications: ['id'],
  employee_points: ['id'],
  email_settings: ['id'],
  email_outbox: ['id'],
  password_resets: ['id']
};

export const syncEnabled = Boolean(env.N8N_ROW_SYNC_URL);

const rowsOf = (db, sql, params = []) => {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
};

/** Column metadata; generated columns are flagged because they cannot be written. */
export const columnsOf = (db, table) =>
  rowsOf(db, `PRAGMA table_xinfo(${table})`).map((c) => ({
    name: c.name,
    type: c.type.toUpperCase(),
    notNull: c.notnull === 1,
    hasDefault: c.dflt_value !== null,
    generated: c.hidden > 1
  }));

const whereKey = (table) => TABLES[table].map((c) => `${c} = ?`).join(' AND ');

/** The row id used in n8n: "5", or "3:7" for composite keys. */
const idOf = (key) => key.join(':');

const readRow = (db, table, key) => rowsOf(db, `SELECT * FROM ${table} WHERE ${whereKey(table)}`, key)[0] || null;

// ---------------------------------------------------------------------------
// Change tracking
// ---------------------------------------------------------------------------

/** Installs the TEMP triggers. db.export() drops them, so this runs before every statement. */
export const ensureTracking = (db) => {
  if (!syncEnabled || db.exec("SELECT 1 FROM sqlite_temp_master WHERE name = '_sync_changes'").length) return;
  db.exec('CREATE TEMP TABLE _sync_changes (seq INTEGER PRIMARY KEY, tbl TEXT, op TEXT, key TEXT)');
  for (const [table, pk] of Object.entries(TABLES)) {
    for (const [event, op, ref] of [['INSERT', 'create', 'NEW'], ['UPDATE', 'update', 'NEW'], ['DELETE', 'delete', 'OLD']]) {
      db.exec(`
        CREATE TEMP TRIGGER _sync_${table}_${op} AFTER ${event} ON main.${table}
        BEGIN
          INSERT INTO _sync_changes (tbl, op, key)
          VALUES ('${table}', '${op}', json_array(${pk.map((c) => `${ref}.${c}`).join(', ')}));
        END`);
    }
  }
};

/** Collects pending changes as one event per row. `skip` omits the row n8n itself just sent. */
export const drainChanges = (db, skip = null) => {
  if (!syncEnabled) return [];
  const changes = rowsOf(db, 'SELECT tbl, op, key FROM _sync_changes ORDER BY seq');
  if (!changes.length) return [];
  db.exec('DELETE FROM _sync_changes');

  const firstOp = new Map();
  for (const { tbl, op, key } of changes) {
    if (!firstOp.has(`${tbl}|${key}`)) firstOp.set(`${tbl}|${key}`, { table: tbl, op, key: JSON.parse(key) });
  }

  const events = [];
  for (const { table, op, key } of firstOp.values()) {
    const id = idOf(key);
    if (skip && skip.table === table && skip.id === id) continue;
    const data = readRow(db, table, key);
    if (data) events.push({ table, action: op === 'create' ? 'create' : 'update', id, data });
    else if (op !== 'create') events.push({ table, action: 'delete', id, data: null });
  }
  return events;
};

export const eventForRow = (db, table, id) => {
  const data = readRow(db, table, String(id).split(':').map(Number));
  return data ? { table, action: 'update', id: String(id), data } : null;
};

// ---------------------------------------------------------------------------
// Outbound queue (fire-and-forget, order preserved)
// ---------------------------------------------------------------------------

const headers = () => ({ 'Content-Type': 'application/json', 'x-n8n-secret': env.N8N_WEBHOOK_SECRET });

const post = async (event) => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(env.N8N_ROW_SYNC_URL, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(10000)
      });
      if (res.ok) return;
      if (attempt === 3) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt === 3) {
        console.error(`n8n sync failed: ${event.action} ${event.table}#${event.id}: ${err.message}`);
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 500));
  }
};

let queue = Promise.resolve();

export const sendEvents = (events) => {
  if (!syncEnabled || !events.length) return;
  for (const event of events) queue = queue.then(() => post(event));
  // Vercel freezes the function after the response unless the work is registered here.
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(queue);
};

/** Resolves when everything queued so far has been sent. */
export const syncIdle = () => queue;

// ---------------------------------------------------------------------------
// Bulk read (serverless cold start)
// ---------------------------------------------------------------------------

export const fetchRemoteTables = async () => {
  const res = await fetch(`${env.N8N_ROW_SYNC_URL}s`, { headers: headers(), signal: AbortSignal.timeout(20000) });
  const payload = res.ok ? await res.json() : null;
  if (!payload?.success || !payload.tables) {
    throw new Error(`Failed to read tables from n8n (${res.status})`);
  }
  return payload.tables;
};

const cleanValue = (column, value) => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === '' && column.type !== 'TEXT') return null;
  return value;
};

/** Writable column values present in `data`; blanks that SQLite would reject are left out. */
const valuesFrom = (columns, data, inserting) =>
  columns
    .filter((c) => !c.generated && Object.hasOwn(data, c.name))
    .map((c) => [c.name, cleanValue(c, data[c.name])])
    .filter(([name, value]) => {
      const column = columns.find((c) => c.name === name);
      return value !== null || (!column.notNull && !(inserting && column.hasDefault));
    });

/** Replaces the contents of a freshly migrated database with the n8n rows. */
export const loadTables = (db, tables) => {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  for (const [table, pk] of Object.entries(TABLES)) {
    const columns = columnsOf(db, table);
    db.exec(`DELETE FROM ${table}`);
    for (const row of tables[table] || []) {
      const data = { ...row };
      if (pk[0] === 'id') data.id = row.row_id;
      // Rows added in n8n that have no id yet are picked up by the n8n poll instead.
      if (pk.some((c) => data[c] === null || data[c] === undefined || data[c] === '')) continue;
      const values = valuesFrom(columns, data, true);
      db.run(
        `INSERT OR REPLACE INTO ${table} (${values.map(([n]) => n).join(', ')}) VALUES (${values.map(() => '?').join(', ')})`,
        values.map(([, v]) => v)
      );
    }
  }
  db.exec('COMMIT');
  db.exec('PRAGMA foreign_keys = ON');
};

export const allRowEvents = (db) =>
  Object.entries(TABLES).flatMap(([table, pk]) =>
    rowsOf(db, `SELECT * FROM ${table}`).map((data) => ({
      table,
      action: 'update',
      id: idOf(pk.map((c) => data[c])),
      data
    }))
  );

// ---------------------------------------------------------------------------
// Inbound
// ---------------------------------------------------------------------------

/**
 * Applies one n8n row inside a transaction. `tx.query` is the db.js executor.
 * Returns the stored row so n8n can write back generated ids and defaults.
 */
export const applyRow = async (db, tx, { table, action, id, data = {} }) => {
  const pk = TABLES[table];
  const given = id === undefined || id === null || id === '' ? null : String(id).split(':').map(Number);
  let key = given || (pk.length > 1 ? pk.map((c) => Number(data?.[c])) : null);
  if (key && (key.length !== pk.length || !key.every((n) => Number.isInteger(n) && n > 0))) key = null;
  if (!key && (given || pk.length > 1 || action === 'delete')) {
    throw Object.assign(new Error(`Invalid id for ${table}.`), { statusCode: 400 });
  }

  if (action === 'delete') {
    tx.skip = { table, id: idOf(key) };
    await tx.query(`DELETE FROM ${table} WHERE ${whereKey(table)}`, key);
    return { table, action, id: idOf(key), data: null };
  }

  const input = { ...data };
  delete input.id;
  if (key) pk.forEach((c, i) => (input[c] = key[i]));
  // A plain-text password typed into n8n is hashed before it is stored.
  if (table === 'users' && input.password_hash && !String(input.password_hash).startsWith('$2')) {
    input.password_hash = bcrypt.hashSync(String(input.password_hash), env.BCRYPT_ROUNDS);
  }

  const columns = columnsOf(db, table);
  const exists = key ? readRow(db, table, key) : null;
  const values = valuesFrom(columns, input, !exists);

  if (exists) {
    const sets = values.filter(([name]) => !pk.includes(name));
    if (sets.length) {
      await tx.query(`UPDATE ${table} SET ${sets.map(([n]) => `${n} = ?`).join(', ')} WHERE ${whereKey(table)}`, [
        ...sets.map(([, v]) => v),
        ...key
      ]);
    }
  } else {
    const sql = values.length
      ? `INSERT INTO ${table} (${values.map(([n]) => n).join(', ')}) VALUES (${values.map(() => '?').join(', ')})`
      : `INSERT INTO ${table} DEFAULT VALUES`;
    const { insertId } = await tx.query(sql, values.map(([, v]) => v));
    key ||= [insertId];
  }

  tx.skip = { table, id: idOf(key) };
  return { table, action: exists ? 'update' : 'create', id: idOf(key), data: readRow(db, table, key) };
};
