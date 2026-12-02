import { asyncHandler } from '../utils/asyncHandler.js';
import { parseId } from '../utils/errors.js';
import * as rankingService from '../services/rankingService.js';
import * as rankingRepository from '../repositories/rankingRepository.js';
import { awardPointsSchema, rankingQuerySchema } from '../validators/schemas.js';

export const getLeaderboard = asyncHandler(async (req, res) => {
  const filters = rankingQuerySchema.parse(req.query);
  res.status(200).json({ success: true, data: await rankingService.getLeaderboard(filters, req.user) });
});

export const listPoints = asyncHandler(async (req, res) => {
  const employeeId = req.user.isAdmin
    ? req.query.employeeId
      ? parseId(req.query.employeeId, 'employee id')
      : null
    : req.user.employeeId ?? -1;
  const period = ['daily', 'weekly', 'monthly', 'all'].includes(req.query.period) ? req.query.period : 'all';
  res.status(200).json({ success: true, data: await rankingRepository.listPointEntries({ employeeId, period, limit: 100 }) });
});

export const awardPoints = asyncHandler(async (req, res) => {
  const data = awardPointsSchema.parse(req.body);
  const entry = await rankingService.awardPoints(data, req.user);
  res.status(201).json({ success: true, message: 'Points recorded successfully', data: entry });
});

export const deletePointEntry = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'point entry id');
  await rankingService.removePointEntry(id);
  res.status(200).json({ success: true, message: 'Point entry removed' });
});
