/*
 * npm run db:import [-- <source.db>] [-- --target file:other.db]
 * Copies every row of a local SQLite file into the Turso database (TURSO_DATABASE_URL),
 * replacing what is there, then checks that each table has the same number of rows.
 * The source file is never changed: a temporary copy is migrated first.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@libsql/client';
import { env } from './env.js';
import { runMigrations } from './schema.js';

const args = process.argv.slice(2);
const targetFlag = args.indexOf('--target');
const targetUrl = targetFlag >= 0 ? args.splice(targetFlag, 2)[1] : env.TURSO_DATABASE_URL;
const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');
const source = path.resolve(args[0] || path.join(dataDir, 'smart_workflow.db'));

if (!targetUrl) throw new Error('Set TURSO_DATABASE_URL (and TURSO_AUTH_TOKEN) in backend/.env first.');
if (!fs.existsSync(source)) throw new Error(`Source database not found: ${source}`);

// Bookkeeping tables are rebuilt on the target, not copied.
const SKIP = new Set(['schema_migrations', 'sync_outbox']);

const copy = path.join(os.tmpdir(), `swta-import-${process.pid}.db`);
fs.copyFileSync(source, copy);
const from = createClient({ url: `file:${copy.replace(/\\/g, '/')}`, intMode: 'number' });
const to = createClient({
  url: targetUrl,
  authToken: targetUrl === env.TURSO_DATABASE_URL ? env.TURSO_AUTH_TOKEN || undefined : undefined,
  intMode: 'number'
});

const rows = async (client, sql) => {
  const rs = await client.execute(sql);
  return rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
};
const tablesOf = async (client) =>
  (await rows(client, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid"))
    .map((t) => t.name)
    .filter((t) => !SKIP.has(t));
const writableColumns = async (client, table) =>
  (await rows(client, `PRAGMA table_xinfo(${table})`)).filter((c) => c.hidden <= 1).map((c) => c.name);
const count = async (client, table) => Number((await rows(client, `SELECT COUNT(*) AS n FROM "${table}"`))[0].n);

try {
  console.log(`Source: ${source}`);
  console.log(`Target: ${targetUrl.startsWith('file:') ? targetUrl : new URL(targetUrl).host}`);
  await runMigrations(from);
  await runMigrations(to);

  const tables = await tablesOf(from);
  const targetTables = new Set(await tablesOf(to));
  const missing = tables.filter((t) => !targetTables.has(t));
  if (missing.length) throw new Error(`Target lacks tables: ${missing.join(', ')}`);

  const tx = await to.transaction('write');
  try {
    // Lets rows arrive in any order; every foreign key is checked once, at commit.
    await tx.execute('PRAGMA defer_foreign_keys = ON');
    for (const table of [...tables].reverse()) await tx.execute(`DELETE FROM "${table}"`);
    for (const table of tables) {
      const targetColumns = new Set(await writableColumns(to, table));
      const columns = (await writableColumns(from, table)).filter((c) => targetColumns.has(c));
      const data = await rows(from, `SELECT ${columns.map((c) => `"${c}"`).join(', ')} FROM "${table}"`);
      const sql = `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
      for (let i = 0; i < data.length; i += 200) {
        await tx.batch(data.slice(i, i + 200).map((row) => ({ sql, args: columns.map((c) => row[c]) })));
      }
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  } finally {
    tx.close();
  }

  console.log('\nTable              Source  Target');
  let mismatches = 0;
  for (const table of tables) {
    const [a, b] = [await count(from, table), await count(to, table)];
    if (a !== b) mismatches += 1;
    console.log(`${table.padEnd(18)} ${String(a).padStart(6)}  ${String(b).padStart(6)}${a === b ? '' : '  <-- MISMATCH'}`);
  }
  const queued = await count(to, 'sync_outbox');
  console.log(mismatches ? `\n${mismatches} table(s) differ.` : '\nAll row counts match.');
  console.log(`${queued} change(s) queued for n8n; the server sends them once N8N_ROW_SYNC_URL points at the updated workflow.`);
  process.exitCode = mismatches ? 1 : 0;
} finally {
  from.close();
  to.close();
  try {
    fs.rmSync(copy, { force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    console.warn(`Could not delete the temporary copy ${copy}; it is safe to remove.`);
  }
}
