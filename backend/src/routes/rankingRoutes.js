import express from 'express';
import * as rankingController from '../controllers/rankingController.js';
import { authenticate, requireAdmin } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', rankingController.getLeaderboard);
router.get('/points', rankingController.listPoints);
router.post('/points', requireAdmin, rankingController.awardPoints);
router.delete('/points/:id', requireAdmin, rankingController.deletePointEntry);

export default router;
