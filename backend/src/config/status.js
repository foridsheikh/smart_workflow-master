/*
 * npm run db:status
 * Read-only: reports the database's schema version without changing it.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@libsql/client';
import { env } from './env.js';
import { readSchemaVersion, SCHEMA_VERSION } from './schema.js';

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');
const file = path.join(dataDir, env.DB_FILE);
let client;
if (env.TURSO_DATABASE_URL) {
  client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN || undefined });
  console.log(`Database:        Turso (${new URL(env.TURSO_DATABASE_URL).host})`);
} else {
  if (!fs.existsSync(file)) {
    console.log(`No database file at ${file}. It will be created (schema v${SCHEMA_VERSION}, with demo data) on first start.`);
    process.exit(0);
  }
  client = createClient({ url: `file:${file.replace(/\\/g, '/')}` });
  console.log(`Database file:   ${file}`);
}

const version = await readSchemaVersion(client);
console.log(`Schema version:  v${version}`);
console.log(`Code expects:    v${SCHEMA_VERSION}`);
console.log(
  version === SCHEMA_VERSION
    ? 'Status:          up to date'
    : version < SCHEMA_VERSION
      ? `Status:          ${SCHEMA_VERSION - version} migration(s) pending. Run "npm run db:migrate".`
      : 'Status:          database is NEWER than this code. Update the code before using it.'
);
const backups = path.join(dataDir, 'backups');
if (!env.TURSO_DATABASE_URL && fs.existsSync(backups)) {
  const list = fs.readdirSync(backups).filter((f) => f.endsWith('.db'));
  if (list.length) console.log(`Backups:         ${list.length} in ${backups}`);
}
client.close();
