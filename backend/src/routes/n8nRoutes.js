import express from 'express';
import {
  assignDueTask,
  authenticateN8nOrAdmin,
  deferDueTask,
  getAutoAssignStatus,
  getDueTasks,
  getUpcomingTasks,
  pauseDueTask,
  flushEmail,
  flushSync,
  ackSync,
  pullSync,
  runAutoAssignTick,
  syncRow
} from '../controllers/n8nController.js';

const router = express.Router();

router.use(authenticateN8nOrAdmin);

router.post('/sync-row', syncRow);
// Safety net for a scheduler (n8n or Vercel Cron): sends anything still waiting in the outbox.
router.post('/flush', flushSync);
router.post('/email/flush', flushEmail);
router.get('/sync/pull', pullSync);
router.post('/sync/ack', ackSync);
router.post('/auto-assign', runAutoAssignTick);
router.get('/auto-assign/status', getAutoAssignStatus);
router.get('/auto-assign/due', getDueTasks);
router.get('/auto-assign/upcoming', getUpcomingTasks);
router.post('/tasks/:id/assign', assignDueTask);
router.post('/tasks/:id/defer', deferDueTask);
router.post('/tasks/:id/pause', pauseDueTask);

export default router;
