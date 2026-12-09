/*
 * Two-way row sync between the database and n8n Data Tables.
 *
 * Outbound (transactional outbox): triggers (schema migration 9) add a row to
 * `sync_outbox` in the same transaction as every insert/update/delete, so a
 * committed change can never be lost. flushOutbox() sends pending rows to n8n
 * in batches after the response; a failed batch stays queued and is retried
 * with a growing delay.
 * Inbound: applyRow() writes one row edited in n8n back into the database.
 *
 * Private tables and columns (syncTables.js) never leave the database.
 */
import { env } from './env.js';
import { TABLES, isPrivateColumn } from './syncTables.js';

export { TABLES };

export const syncEnabled = Boolean(env.N8N_ROW_SYNC_URL);

const BATCH_SIZE = 200;
const MAX_ROUNDS = 25;

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

/** The row id used in n8n: "5", or "3:7" for composite keys. */
const idOf = (key) => key.join(':');

const whereKey = (table) => TABLES[table].map((c) => `${c} = ?`).join(' AND ');

const readRow = async (ex, table, key) =>
  (await ex.query(`SELECT * FROM ${table} WHERE ${whereKey(table)}`, key))[0] || null;

/** Drops private columns before a row leaves the database. */
export const publicRow = (table, row) =>
  row && Object.fromEntries(Object.entries(row).filter(([column]) => !isPrivateColumn(table, column)));

/** Column metadata; generated columns are flagged because they cannot be written. */
export const columnsOf = async (ex, table) =>
  (await ex.query(`PRAGMA table_xinfo(${table})`)).map((c) => ({
    name: c.name,
    type: String(c.type).toUpperCase(),
    notNull: c.notnull === 1,
    hasDefault: c.dflt_value !== null,
    generated: c.hidden > 1
  }));

// ---------------------------------------------------------------------------
// Outbound
// ---------------------------------------------------------------------------

/** Current rows for many keys of one table, in one query. */
const readRows = async (ex, table, keys) => {
  const pk = TABLES[table];
  const rows = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const found = await ex.query(
      `SELECT * FROM ${table} WHERE (${pk.join(', ')}) IN (VALUES ${chunk.map(() => `(${pk.map(() => '?').join(', ')})`).join(', ')})`,
      chunk.flat()
    );
    for (const row of found) rows.set(idOf(pk.map((c) => row[c])), row);
  }
  return rows;
};

/** Turns outbox entries into one event per row, carrying the row as it is now. */
export const buildEvents = async (ex, entries) => {
  const firstOp = new Map();
  for (const { tbl, op, row_key: rowKey } of entries) {
    if (!Object.hasOwn(TABLES, tbl)) continue;
    const key = JSON.parse(rowKey);
    const id = idOf(key);
    if (!firstOp.has(`${tbl}|${id}`)) firstOp.set(`${tbl}|${id}`, { table: tbl, op, key, id });
  }

  const keysByTable = new Map();
  for (const { table, key } of firstOp.values()) {
    if (!keysByTable.has(table)) keysByTable.set(table, []);
    keysByTable.get(table).push(key);
  }
  const current = new Map();
  for (const [table, keys] of keysByTable) current.set(table, await readRows(ex, table, keys));

  const events = [];
  for (const { table, op, id } of firstOp.values()) {
    const data = current.get(table).get(id);
    if (data) events.push({ table, action: op === 'create' ? 'create' : 'update', id, data: publicRow(table, data) });
    // Created and deleted before it was ever sent: n8n never needs to hear about it.
    else if (op !== 'create') events.push({ table, action: 'delete', id, data: null });
  }
  return events;
};

const postBatch = async (events) => {
  const res = await fetch(env.N8N_ROW_SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-n8n-secret': env.N8N_WEBHOOK_SECRET },
    body: JSON.stringify({ events }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`n8n answered HTTP ${res.status}`);
};

/** Seconds to wait before retrying a batch that failed `attempts` times: 5s, 20s, 45s … capped at 5 min. */
const retryDelaySeconds = (attempts) => Math.min(300, 5 * (attempts + 1) ** 2);

const drain = async (ex) => {
  let sent = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const entries = await ex.query(
      `SELECT id, tbl, op, row_key, attempts FROM sync_outbox
       WHERE next_attempt_at IS NULL OR next_attempt_at <= DATETIME('now')
       ORDER BY id LIMIT ?`,
      [BATCH_SIZE]
    );
    if (!entries.length) break;
    const ids = entries.map((e) => e.id);
    const marks = ids.map(() => '?').join(', ');
    try {
      const events = await buildEvents(ex, entries);
      if (events.length) await postBatch(events);
      // Only the entries that were read are removed; newer ones go in the next round.
      await ex.query(`DELETE FROM sync_outbox WHERE id IN (${marks})`, ids);
      sent += events.length;
    } catch (err) {
      const attempts = Math.max(...entries.map((e) => Number(e.attempts))) + 1;
      console.error(`n8n sync: ${entries.length} change(s) kept for retry (attempt ${attempts}): ${err.message}`);
      await ex.query(
        `UPDATE sync_outbox SET attempts = attempts + 1, next_attempt_at = DATETIME('now', ?) WHERE id IN (${marks})`,
        [`+${retryDelaySeconds(attempts - 1)} seconds`, ...ids]
      );
      break;
    }
  }
  return sent;
};

let flushing = null;
let rerun = false;

/**
 * Sends everything due in the outbox. Concurrent calls share one run; a call
 * made while a run is active triggers one more pass so nothing is left behind.
 */
export const flushOutbox = (ex) => {
  if (!syncEnabled) return Promise.resolve(0);
  if (flushing) {
    rerun = true;
    return flushing;
  }
  flushing = (async () => {
    let sent = 0;
    do {
      rerun = false;
      sent += await drain(ex);
    } while (rerun);
    return sent;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
};

let timer = null;

/** Coalesces the writes of one request into a single flush, sent after the response. */
export const scheduleFlush = (ex) => {
  if (!syncEnabled || timer) return;
  const pending = new Promise((resolve) => {
    timer = setTimeout(() => {
      timer = null;
      flushOutbox(ex).catch((err) => console.error(`n8n sync: ${err.message}`)).finally(resolve);
    }, 25);
  });
  // Vercel freezes the function after the response unless the work is registered here.
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(pending);
};

/** Waits for a scheduled flush and any run in progress (tests, shutdown). */
export const syncIdle = async () => {
  while (timer || flushing) {
    await (flushing || new Promise((resolve) => setTimeout(resolve, 30)));
  }
};

/*
 * Pull mode, for when this server cannot reach n8n: n8n reads a batch, writes it
 * to its Data Tables, then acknowledges the outbox ids. Nothing is deleted before
 * the ack, so a failed run receives the batch again (writes are upserts).
 * Each pull leases its entries for PULL_LEASE_SECONDS in one atomic statement, and
 * hands out nothing while an earlier batch is still leased: one batch is in flight at a
 * time, so overlapping n8n runs never write the same row concurrently (that duplicates
 * Data Table rows). Unacked entries come back when the lease ends.
 */
const PULL_LEASE_SECONDS = 300;
export const pullBatch = async (ex, limit = BATCH_SIZE) => {
  const entries = (
    await ex.query(
      `UPDATE sync_outbox SET next_attempt_at = DATETIME('now', ?)
       WHERE id IN (SELECT id FROM sync_outbox
                    WHERE next_attempt_at IS NULL OR next_attempt_at <= DATETIME('now')
                    ORDER BY id LIMIT ?)
         AND NOT EXISTS (SELECT 1 FROM sync_outbox WHERE next_attempt_at > DATETIME('now'))
       RETURNING id, tbl, op, row_key`,
      [`+${PULL_LEASE_SECONDS} seconds`, limit]
    )
  ).sort((a, b) => a.id - b.id);
  const [{ pending }] = await ex.query('SELECT COUNT(*) AS pending FROM sync_outbox');
  return { ids: entries.map((e) => Number(e.id)), events: await buildEvents(ex, entries), pending: Number(pending) };
};

export const ackBatch = async (ex, ids) => {
  if (!ids.length) return 0;
  const { affectedRows } = await ex.query(`DELETE FROM sync_outbox WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
  return affectedRows;
};

/** Queues every synced row, for the first fill of the Data Tables or a repair. */
export const queueAllRows = async (ex) => {
  let total = 0;
  for (const [table, pk] of Object.entries(TABLES)) {
    const { affectedRows } = await ex.query(
      `INSERT INTO sync_outbox (tbl, op, row_key) SELECT '${table}', 'update', json_array(${pk.join(', ')}) FROM ${table}`
    );
    total += affectedRows;
  }
  return total;
};

/** Queues one row to be sent again (used when n8n asks to delete a row the database must keep). */
export const queueRow = (ex, table, id) =>
  ex.query("INSERT INTO sync_outbox (tbl, op, row_key) VALUES (?, 'update', ?)", [table, JSON.stringify(String(id).split(':').map(Number))]);

// ---------------------------------------------------------------------------
// Inbound
// ---------------------------------------------------------------------------

/** Writable column values present in `data`; blanks that SQLite would reject are left out. */
const valuesFrom = (columns, data, inserting) =>
  columns
    .filter((c) => !c.generated && Object.hasOwn(data, c.name))
    .map((c) => {
      let value = data[c.name];
      if (value === undefined || value === null) value = null;
      else if (typeof value === 'boolean') value = value ? 1 : 0;
      else if (value === '' && c.type !== 'TEXT') value = null;
      return [c, value];
    })
    .filter(([c, value]) => value !== null || (!c.notNull && !(inserting && c.hasDefault)))
    .map(([c, value]) => [c.name, value]);

/**
 * Applies one n8n row inside a transaction and returns the stored row, so n8n
 * can write back generated ids and defaults. The change is not echoed back.
 */
export const applyRow = async (tx, { table, action, id, data = {} }) => {
  if (!Object.hasOwn(TABLES, table)) throw badRequest(`Unknown table: ${table}`);
  const pk = TABLES[table];
  const given = id === undefined || id === null || id === '' ? null : String(id).split(':').map(Number);
  let key = given || (pk.length > 1 ? pk.map((c) => Number(data?.[c])) : null);
  if (key && (key.length !== pk.length || !key.every((n) => Number.isInteger(n) && n > 0))) key = null;
  if (!key && (given || pk.length > 1 || action === 'delete')) throw badRequest(`Invalid id for ${table}.`);

  const forgetEcho = (rowKey) =>
    tx.query('DELETE FROM sync_outbox WHERE tbl = ? AND row_key = ?', [table, JSON.stringify(rowKey)]);

  if (action === 'delete') {
    await tx.query(`DELETE FROM ${table} WHERE ${whereKey(table)}`, key);
    await forgetEcho(key);
    return { table, action, id: idOf(key), data: null };
  }

  const input = Object.fromEntries(Object.entries(data || {}).filter(([c]) => c !== 'id' && !isPrivateColumn(table, c)));
  if (key) pk.forEach((c, i) => (input[c] = key[i]));

  const exists = key ? await readRow(tx, table, key) : null;
  // A login needs a password and a role, which n8n is never given.
  if (!exists && table === 'users') throw badRequest('Users can only be created on the website.');

  const values = valuesFrom(await columnsOf(tx, table), input, !exists);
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

  await forgetEcho(key);
  return { table, action: exists ? 'update' : 'create', id: idOf(key), data: publicRow(table, await readRow(tx, table, key)) };
};
