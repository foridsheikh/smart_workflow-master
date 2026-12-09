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
  runAutoAssignTick
} from '../controllers/n8nController.js';

const router = express.Router();

router.use(authenticateN8nOrAdmin);

router.post('/email/flush', flushEmail);
router.post('/auto-assign', runAutoAssignTick);
router.get('/auto-assign/status', getAutoAssignStatus);
router.get('/auto-assign/due', getDueTasks);
router.get('/auto-assign/upcoming', getUpcomingTasks);
router.post('/tasks/:id/assign', assignDueTask);
router.post('/tasks/:id/defer', deferDueTask);
router.post('/tasks/:id/pause', pauseDueTask);

export default router;
