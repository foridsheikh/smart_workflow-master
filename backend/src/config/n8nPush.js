/*
 * npm run n8n:push
 * Sends every local row to the n8n Data Tables (first fill, or repair after n8n was down).
 */
import { pushAllRows } from './db.js';
import { env } from './env.js';

if (!env.N8N_ROW_SYNC_URL) {
  console.error('Set N8N_ROW_SYNC_URL first.');
  process.exit(1);
}
console.log(`Sending rows to ${env.N8N_ROW_SYNC_URL} ...`);
console.log(`Done: ${await pushAllRows()} rows sent (failures are listed above).`);
