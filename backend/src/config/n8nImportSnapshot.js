/*
 * npm run n8n:import-snapshot
 * One-time move from the old design: downloads the last SQLite snapshot from n8n
 * into backend/data/. Run it BEFORE replacing the old database-server workflow.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { env } from './env.js';

const url = process.env.N8N_DB_URL;
if (!url) throw new Error('N8N_DB_URL (the old snapshot webhook) is not set.');

const res = await fetch(url, { headers: { 'x-n8n-secret': env.N8N_WEBHOOK_SECRET } });
if (!res.ok) throw new Error(`Snapshot download failed (${res.status})`);
const payload = await res.json();
if (!payload.dbBase64) throw new Error('n8n holds no snapshot.');

const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data', env.DB_FILE);
fs.mkdirSync(path.dirname(target), { recursive: true });
if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.before-import`);
fs.writeFileSync(target, zlib.gunzipSync(Buffer.from(payload.dbBase64, 'base64')));
console.log(`Snapshot saved to ${target}`);
