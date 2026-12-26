import nodemailer from 'nodemailer';
import { isTest } from '../config/env.js';
import * as emailRepository from '../repositories/emailRepository.js';
import { decryptSecret } from '../utils/secretBox.js';
import { renderEmail } from '../utils/emailTemplates.js';

/*
 * Delivers queued e-mails from the outbox.
 *
 * - SMTP transport: any provider (Gmail app password, Outlook, Mailtrap, a
 *   university relay…), configured by the super admin at runtime.
 * - LOG transport: nothing leaves the machine; messages are marked as sent and
 *   can be previewed in the admin UI. The default, so a demo never needs SMTP.
 *
 * Network I/O happens outside the database queue, so a slow SMTP server never
 * blocks API requests. Failed attempts are retried with exponential backoff.
 */

export const MAX_ATTEMPTS = 3;
const BATCH_SIZE = 20;
const POLL_MS = 15_000;
// Parallel SMTP connections (Gmail allows a few); each one is reused for many messages.
const CONNECTIONS = 3;
// Stop claiming new batches after this long: Vercel ends a function at 30 s.
// Whatever is left goes out on the next event, click or scheduler run.
const TIME_BUDGET_MS = 18_000;
const LEASE_SECONDS = 120;

const fromHeader = (s) => ({ name: s.from_name, address: s.from_email });

/** Builds a nodemailer transport from settings (unsaved settings are allowed, for the test button). */
export const createTransport = (s, { pool = false } = {}) => {
  if (s.transport === 'LOG') return nodemailer.createTransport({ jsonTransport: true });
  if (!s.smtp_host) throw new Error('SMTP host is not configured.');
  const password = s.smtp_password ?? decryptSecret(s.smtp_password_enc);
  return nodemailer.createTransport({
    // A pool keeps each connection open across messages: one TLS + login instead of one per e-mail.
    ...(pool ? { pool: true, maxConnections: CONNECTIONS, maxMessages: 100 } : {}),
    host: s.smtp_host,
    port: Number(s.smtp_port),
    // true = implicit TLS (port 465); false = STARTTLS upgrade when offered (587/25).
    secure: Boolean(s.smtp_secure),
    auth: s.smtp_user ? { user: s.smtp_user, pass: password || '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000
  });
};

const deliver = async (transport, settings, row) => {
  const info = await transport.sendMail({
    from: fromHeader(settings),
    replyTo: settings.reply_to || undefined,
    to: row.to_email,
    subject: row.subject,
    text: row.text_body,
    html: row.html_body
  });
  if (settings.transport === 'LOG' && !isTest) {
    console.log(`[mail:LOG] → ${row.to_email} · ${row.subject}`);
  }
  return info;
};

const describeError = (err) => err?.response || err?.message || String(err);

// ---- outbox worker

let inFlight = null;
let kickAgain = false;

const sendOne = async (transport, transportError, settings, row) => {
  if (!settings.enabled) {
    await emailRepository.markAttemptFailed(row.id, 'E-mail sending was disabled before this message was delivered.');
    return 0;
  }
  try {
    if (transportError) throw transportError;
    await deliver(transport, settings, row);
    await emailRepository.markSent(row.id, settings.transport);
    return 1;
  } catch (err) {
    const attempt = row.attempts + 1;
    // 1 min, 4 min, then give up (status FAILED, can be retried manually).
    const retryInSeconds = attempt < MAX_ATTEMPTS ? 60 * 4 ** (attempt - 1) : null;
    await emailRepository.markAttemptFailed(row.id, describeError(err), { retryInSeconds });
    return 0;
  }
};

const drain = async () => {
  const deadline = Date.now() + TIME_BUDGET_MS;
  let delivered = 0;
  let settings = null;
  let transport = null;
  let transportError = null;
  try {
    while (Date.now() < deadline) {
      const due = await emailRepository.claimDue(BATCH_SIZE, LEASE_SECONDS);
      if (due.length === 0) break;

      if (!settings) {
        settings = await emailRepository.getSettings();
        if (settings.enabled) {
          try {
            transport = createTransport(settings, { pool: true });
          } catch (err) {
            transportError = err;
          }
        }
      }
      // The pool queues sends beyond CONNECTIONS, so the whole batch can start at once.
      const results = await Promise.all(due.map((row) => sendOne(transport, transportError, settings, row)));
      delivered += results.reduce((a, b) => a + b, 0);
    }
  } finally {
    transport?.close?.();
  }
  return delivered;
};

/**
 * Sends everything that is due. Concurrent calls share one run; a call that
 * arrives mid-run triggers one more pass so nothing queued meanwhile waits for the timer.
 */
export const flushOutbox = () => {
  if (inFlight) {
    kickAgain = true;
    return inFlight;
  }
  // The extra pass runs inside the same promise, so waitUntil covers it too.
  inFlight = (async () => {
    const started = Date.now();
    let delivered = 0;
    do {
      kickAgain = false;
      delivered += await drain().catch((err) => {
        console.error('E-mail outbox error:', err.message);
        return 0;
      });
    } while (kickAgain && Date.now() - started < TIME_BUDGET_MS);
    return delivered;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
};

let timer = null;
let unsubscribe = null;
let scheduled = null;

/**
 * Sends right after the request that queued mail. All messages queued by one
 * request share one flush; the claim waits for their transaction to commit.
 * On Vercel the function is frozen once the response is sent, unless the work
 * is handed to waitUntil, which keeps it alive (up to maxDuration) until done.
 */
export const scheduleMailFlush = () => {
  if (scheduled) return;
  scheduled = new Promise((resolve) => {
    setTimeout(() => {
      scheduled = null;
      flushOutbox().finally(resolve);
    }, 25);
  });
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(scheduled);
};

/**
 * Starts delivery: every enqueue triggers a flush. `poll` adds a retry timer for
 * long-running servers; serverless has no timer, so services/scheduler.js triggers retries from requests.
 */
export const startMailWorker = ({ poll = true } = {}) => {
  if (unsubscribe) return;
  unsubscribe = emailRepository.onEnqueue(scheduleMailFlush);
  if (poll) {
    timer = setInterval(flushOutbox, POLL_MS);
    timer.unref?.();
    flushOutbox();
  }
};

export const stopMailWorker = () => {
  clearInterval(timer);
  timer = null;
  unsubscribe?.();
  unsubscribe = null;
};

/**
 * Sends a test message immediately (bypassing the outbox) so the admin sees the
 * real SMTP error. `overrides` lets the UI test settings before saving them.
 */
export const sendTestEmail = async (to, overrides, requestedBy) => {
  const saved = await emailRepository.getSettings();
  const settings = { ...saved, ...overrides };
  const mail = renderEmail({
    title: 'Test e-mail',
    message: `Your e-mail settings work. This message was sent through the ${settings.transport} transport by ${requestedBy}.`,
    type: 'TEST',
    appUrl: settings.app_url
  });
  const row = { to_email: to, subject: mail.subject, text_body: mail.text, html_body: mail.html };
  const transport = createTransport(settings);
  try {
    if (settings.transport === 'SMTP') await transport.verify();
    const info = await deliver(transport, settings, row);
    await emailRepository.insertOutbox({ to, ...mail, eventType: 'TEST', status: 'SENT', transport: settings.transport });
    return { transport: settings.transport, messageId: info.messageId, accepted: info.accepted ?? [to] };
  } catch (err) {
    await emailRepository.insertOutbox({
      to,
      ...mail,
      eventType: 'TEST',
      status: 'FAILED',
      transport: settings.transport,
      error: describeError(err).slice(0, 500)
    });
    throw err;
  } finally {
    transport.close?.();
  }
};

