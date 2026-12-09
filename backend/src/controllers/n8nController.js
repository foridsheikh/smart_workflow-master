import crypto from 'crypto';
import { ackSyncBatch, flushSync as flushOutbox, pullSyncBatch, syncRowFromN8n } from '../config/db.js';
import { env } from '../config/env.js';
import { authenticate, requireAdmin } from '../middleware/authMiddleware.js';
import * as taskRepository from '../repositories/taskRepository.js';
import * as taskService from '../services/taskService.js';
import { notifyAutoAssignScheduled } from '../services/autoAssignNotifier.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { fromSqlDateTime } from '../utils/dates.js';
import * as emailRepository from '../repositories/emailRepository.js';
import { flushOutbox as flushMail } from '../services/mailService.js';
import { badRequest, parseId, unauthorized } from '../utils/errors.js';
import { n8nAssignTaskSchema, n8nDeferTaskSchema, n8nPauseTaskSchema } from '../validators/schemas.js';

const secretsMatch = (provided, expected) => {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

/**
 * Allows either an external n8n workflow carrying the `x-n8n-secret` header
 * (never a query string, which would end up in access logs)
 * OR an authenticated Admin/Super Admin JWT.
 */
export const authenticateN8nOrAdmin = (req, res, next) => {
  const providedSecret = req.headers['x-n8n-secret'];
  if (providedSecret) {
    if (!env.N8N_WEBHOOK_SECRET) {
      return next(unauthorized('n8n webhook secret is not configured on the server.'));
    }
    if (!secretsMatch(providedSecret, env.N8N_WEBHOOK_SECRET)) {
      return next(unauthorized('Invalid n8n webhook secret.'));
    }
    req.n8nAuthorized = true;
    return next();
  }

  return authenticate(req, res, (err) => {
    if (err) return next(err);
    return requireAdmin(req, res, next);
  });
};

export const runAutoAssignTick = asyncHandler(async (req, res) => {
  const results = await taskService.processDueAutoAssignments();
  await notifyAutoAssignScheduled(...results.filter((r) => r.outcome === 'DEFERRED').map((r) => r.taskId));
  const summary = {
    assigned: results.filter((r) => r.outcome === 'ASSIGNED').length,
    deferred: results.filter((r) => r.outcome === 'DEFERRED').length,
    paused: results.filter((r) => r.outcome === 'PAUSED_FOR_MANUAL').length
  };

  res.status(200).json({
    success: true,
    message:
      results.length === 0
        ? 'No due tasks for auto-assignment.'
        : `Processed ${results.length} due task(s): ${summary.assigned} assigned, ${summary.deferred} deferred, ${summary.paused} paused.`,
    data: {
      checkedAt: new Date().toISOString(),
      processedCount: results.length,
      summary,
      results
    }
  });
});

/** n8n polls this and sets a Wait for each timer's exact second (no inbound call to n8n needed). */
export const getUpcomingTasks = asyncHandler(async (req, res) => {
  const withinSeconds = Math.min(600, Math.max(0, Number(req.query.withinSeconds) || 45));
  const rows = await taskRepository.getUpcomingAutoAssignTasks(withinSeconds);
  const items = rows.map((r) => ({ taskId: r.taskId, autoAssignAt: fromSqlDateTime(r.autoAssignAt).toISOString() }));
  res.status(200).json({ success: true, data: { checkedAt: new Date().toISOString(), withinSeconds, items } });
});

export const getAutoAssignStatus = asyncHandler(async (req, res) => {
  const status = await taskRepository.getAutoAssignQueueSummary();
  res.status(200).json({
    success: true,
    data: {
      ...status,
      policy: {
        defaultDelayMinutes: env.AUTO_ASSIGN_DEFAULT_DELAY_MINUTES,
        backfireDelayMinutes: env.AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES,
        maxBackfires: env.AUTO_ASSIGN_MAX_BACKFIRES,
        minIdealScore: env.AUTO_ASSIGN_MIN_IDEAL_SCORE
      }
    }
  });
});

export const getDueTasks = asyncHandler(async (req, res) => {
  const items = await taskService.getDueAutoAssignCandidates();
  res.status(200).json({
    success: true,
    data: {
      checkedAt: new Date().toISOString(),
      dueCount: items.length,
      items
    }
  });
});

export const assignDueTask = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'task id');
  const data = n8nAssignTaskSchema.parse(req.body || {});
  const result = await taskService.n8nAssignDueTask(id, data);
  res.status(200).json({
    success: true,
    message: `Task assigned to ${result.employeeName}`,
    data: result
  });
});

export const deferDueTask = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'task id');
  const data = n8nDeferTaskSchema.parse(req.body || {});
  const result = await taskService.n8nDeferDueTask(id, data);
  await notifyAutoAssignScheduled(id);
  res.status(200).json({
    success: true,
    message: `Task deferred (backfire #${result.backfireCount}/${result.maxBackfires})`,
    data: result
  });
});

export const pauseDueTask = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'task id');
  const data = n8nPauseTaskSchema.parse(req.body || {});
  const result = await taskService.n8nPauseDueTask(id, data);
  res.status(200).json({
    success: true,
    message: 'Task paused for manual assignment',
    data: result
  });
});

/** One row added, edited or deleted in an n8n Data Table. */
export const syncRow = asyncHandler(async (req, res) => {
  const { table, action, id, data } = req.body || {};
  if (!['create', 'update', 'delete'].includes(action)) {
    throw badRequest('action must be create, update or delete.');
  }
  if (action !== 'delete' && (!data || typeof data !== 'object')) {
    throw badRequest('data is required.');
  }
  const result = await syncRowFromN8n({ table, action, id, data: data || {} });
  res.status(200).json({ success: true, data: result });
});

/** Sends pending outbox rows to n8n now. */
export const flushSync = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await flushOutbox() });
});

/** Safety net for serverless: n8n calls this every minute to send retries and anything left over. */
export const flushEmail = asyncHandler(async (req, res) => {
  const delivered = await flushMail();
  res.status(200).json({ success: true, data: { delivered, ...(await emailRepository.countByStatus()) } });
});

/** Pull mode: n8n reads the next outbox batch (nothing is removed until it acks). */
export const pullSync = asyncHandler(async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  res.status(200).json({ success: true, data: await pullSyncBatch(limit) });
});

/** Pull mode: n8n confirms which outbox ids it has stored in its Data Tables. */
export const ackSync = asyncHandler(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw badRequest('ids must be an array of up to 500 positive integers.');
  }
  res.status(200).json({ success: true, data: { removed: await ackSyncBatch(ids) } });
});
