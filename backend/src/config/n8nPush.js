/*
 * npm run n8n:push
 * Queues every synced row and sends it to the n8n Data Tables (first fill, or repair).
 */
import { closeDb, pushAllRows } from './db.js';
import { env } from './env.js';

if (!env.N8N_ROW_SYNC_URL) {
  console.error('Set N8N_ROW_SYNC_URL first.');
  process.exit(1);
}
console.log(`Sending rows to ${env.N8N_ROW_SYNC_URL} ...`);
const { queued, sent, pending } = await pushAllRows();
console.log(`Queued ${queued} rows, sent ${sent}.${pending ? ` ${pending} still waiting (they are retried automatically).` : ''}`);
await closeDb();
