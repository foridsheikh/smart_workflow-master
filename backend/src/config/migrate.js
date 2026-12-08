/*
 * npm run db:migrate
 * Opens the database (which applies any pending migrations, after backing up a
 * local file) and prints a summary. Safe to run any number of times.
 */
import { closeDb, ensureDbReady, getStorageMode, migrationReport, query } from './db.js';
import { SCHEMA_VERSION } from './schema.js';

await ensureDbReady();
const { from, to, backup, seeded } = migrationReport;
console.log(`Database: ${getStorageMode()}`);
if (from === to) console.log(`Schema is up to date (v${to}). Nothing to migrate.`);
else if (from === 0) console.log(`New database created at schema v${to}${seeded ? ' with demo data' : ''}.`);
else {
  console.log(`Migrated schema v${from} → v${to}.`);
  if (backup) console.log(`Backup of the previous file: ${backup}`);
}

const tables = await query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
console.log('\nTable              Rows');
for (const { name } of tables) {
  const [{ n }] = await query(`SELECT COUNT(*) AS n FROM "${name}"`);
  console.log(`${name.padEnd(18)} ${n}`);
}
console.log(`\nLatest schema version supported by this code: v${SCHEMA_VERSION}`);
await closeDb();
