import dotenv from 'dotenv';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_secret_key_for_dev_32chars';
export const configErrors = [];
if (NODE_ENV === 'production' && (!process.env.JWT_SECRET || JWT_SECRET.length < 32)) {
  const msg = 'JWT_SECRET must be set to at least 32 characters in production.';
  if (IS_VERCEL) {
    configErrors.push(msg);
    console.error(`[Config Error] ${msg}`);
  } else {
    throw new Error(msg);
  }
}

export const env = {
  PORT: Number(process.env.PORT) || 5000,
  NODE_ENV,
  IS_VERCEL,
  // Use ':memory:' for an ephemeral database (the test suite does this).
  DB_FILE: process.env.DB_FILE || 'smart_workflow.db',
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
  N8N_WEBHOOK_SECRET: process.env.N8N_WEBHOOK_SECRET || (NODE_ENV === 'production' ? '' : 'smart_workflow_n8n_secret'),
  N8N_DB_URL: process.env.N8N_DB_URL || '',
  // Row sync webhook. Falls back to the old N8N_DB_URL host so existing setups need no new variable.
  N8N_ROW_SYNC_URL:
    process.env.N8N_ROW_SYNC_URL ||
    (NODE_ENV !== 'test' && /\/sw-db\/state\/?$/.test(process.env.N8N_DB_URL || '')
      ? process.env.N8N_DB_URL.replace(/\/state\/?$/, '/row')
      : ''),
  N8N_REFRESH_SECONDS: Number(process.env.N8N_REFRESH_SECONDS) || 15,
  AUTO_ASSIGN_DEFAULT_DELAY_MINUTES: Number(process.env.AUTO_ASSIGN_DEFAULT_DELAY_MINUTES) || 2,
  AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES: Number(process.env.AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES) || 5,
  AUTO_ASSIGN_MAX_BACKFIRES: Number(process.env.AUTO_ASSIGN_MAX_BACKFIRES) || 2,
  AUTO_ASSIGN_MIN_IDEAL_SCORE: Number(process.env.AUTO_ASSIGN_MIN_IDEAL_SCORE) || 70,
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
