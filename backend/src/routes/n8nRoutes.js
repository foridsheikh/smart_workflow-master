import express from 'express';
import {
  assignDueTask,
  authenticateN8nOrAdmin,
  deferDueTask,
  getAutoAssignStatus,
  getDueTasks,
  pauseDueTask,
  runAutoAssignTick,
  syncRow
} from '../controllers/n8nController.js';

const router = express.Router();

router.use(authenticateN8nOrAdmin);

router.post('/sync-row', syncRow);
router.post('/auto-assign', runAutoAssignTick);
router.get('/auto-assign/status', getAutoAssignStatus);
router.get('/auto-assign/due', getDueTasks);
router.post('/tasks/:id/assign', assignDueTask);
router.post('/tasks/:id/defer', deferDueTask);
router.post('/tasks/:id/pause', pauseDueTask);

export default router;
