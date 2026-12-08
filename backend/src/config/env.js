import dotenv from 'dotenv';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);

// No hard-coded fallback: a missing or short secret stops the server (tests set their own).
const JWT_SECRET = process.env.JWT_SECRET || '';
export const configErrors = [];
const requireSecret = (name, value) => {
  if (value && value.length >= 32) return;
  const msg = `${name} must be set to at least 32 characters (backend/.env).`;
  if (IS_VERCEL) {
    configErrors.push(msg);
    console.error(`[Config Error] ${msg}`);
  } else {
    throw new Error(msg);
  }
};
requireSecret('JWT_SECRET', JWT_SECRET);
// Serverless instances share nothing on disk, so a hosted database is required there.
if (IS_VERCEL && !process.env.TURSO_DATABASE_URL) {
  configErrors.push('TURSO_DATABASE_URL must be set on Vercel.');
}

export const env = {
  PORT: Number(process.env.PORT) || 5000,
  NODE_ENV,
  IS_VERCEL,
  // Use ':memory:' for an ephemeral database (the test suite does this).
  DB_FILE: process.env.DB_FILE || 'smart_workflow.db',
  // Hosted libSQL (Turso). When set it is the only database; tests never use it.
  TURSO_DATABASE_URL: NODE_ENV === 'test' ? '' : process.env.TURSO_DATABASE_URL || '',
  TURSO_AUTH_TOKEN: NODE_ENV === 'test' ? '' : process.env.TURSO_AUTH_TOKEN || '',
  JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '24h',
  BCRYPT_ROUNDS: Number(process.env.BCRYPT_ROUNDS) || 10,
  // On Vercel serverless, filesystem outside /tmp is read-only.
  UPLOAD_DIR: process.env.UPLOAD_DIR
    ? path.resolve(__dirname, '../..', process.env.UPLOAD_DIR)
    : IS_VERCEL
      ? path.join(os.tmpdir(), 'smart-workflow-uploads')
      : path.resolve(__dirname, '../../uploads'),
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB) || 10,
  // Key material for encrypting stored secrets (SMTP password). Changing it makes the saved password unreadable.
  SETTINGS_SECRET: process.env.SETTINGS_SECRET || JWT_SECRET,
  // Background e-mail worker (disabled on test and serverless; outbox is still drained on demand).
  EMAIL_WORKER: process.env.EMAIL_WORKER !== 'off' && NODE_ENV !== 'test' && !IS_VERCEL,
  PASSWORD_RESET_TTL_MINUTES: Number(process.env.PASSWORD_RESET_TTL_MINUTES) || 30,
  // n8n external scheduler integration & deferred auto-assign policy
  // Empty = every n8n endpoint refuses secret-based calls (admins can still use their JWT).
  N8N_WEBHOOK_SECRET: process.env.N8N_WEBHOOK_SECRET || '',
  N8N_DB_URL: process.env.N8N_DB_URL || '',
  // Row sync webhook. Falls back to the old N8N_DB_URL host so existing setups need no new variable.
  N8N_ROW_SYNC_URL:
    process.env.N8N_ROW_SYNC_URL ||
    (NODE_ENV !== 'test' && /\/sw-db\/state\/?$/.test(process.env.N8N_DB_URL || '')
      ? process.env.N8N_DB_URL.replace(/\/state\/?$/, '/row')
      : ''),
  AUTO_ASSIGN_DEFAULT_DELAY_MINUTES: Number(process.env.AUTO_ASSIGN_DEFAULT_DELAY_MINUTES) || 2,
  AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES: Number(process.env.AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES) || 5,
  AUTO_ASSIGN_MAX_BACKFIRES: Number(process.env.AUTO_ASSIGN_MAX_BACKFIRES) || 2,
  AUTO_ASSIGN_MIN_IDEAL_SCORE: Number(process.env.AUTO_ASSIGN_MIN_IDEAL_SCORE) || 70,
  // Page reads assign tasks overdue by at least this long (0 = as soon as they are due).
  AUTO_ASSIGN_FALLBACK_GRACE_SECONDS: Math.max(0, Number(process.env.AUTO_ASSIGN_FALLBACK_GRACE_SECONDS) || 0),
  // n8n webhook that waits until a task's exact due time. Derived from N8N_DB_URL's host when unset.
  N8N_AUTO_ASSIGN_WEBHOOK_URL:
    process.env.N8N_AUTO_ASSIGN_WEBHOOK_URL ||
    (NODE_ENV !== 'test' && /\/webhook\/sw-db\/state\/?$/.test(process.env.N8N_DB_URL || '')
      ? process.env.N8N_DB_URL.replace(/\/sw-db\/state\/?$/, '/sw-auto-assign/schedule')
      : ''),
  ALLOWED_ORIGINS: [
    ...(process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
      : ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://10.0.2.2:5000']),
    ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
    ...(process.env.VERCEL_BRANCH_URL ? [`https://${process.env.VERCEL_BRANCH_URL}`] : []),
    ...(process.env.VERCEL_PROJECT_PRODUCTION_URL ? [`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`] : [])
  ]
};

export const isTest = NODE_ENV === 'test';
