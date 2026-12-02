import { withTransaction } from '../config/db.js';
import { badRequest, notFound } from '../utils/errors.js';
import * as rankingRepository from '../repositories/rankingRepository.js';
import * as employeeRepository from '../repositories/employeeRepository.js';
import * as projectRepository from '../repositories/projectRepository.js';
import * as taskRepository from '../repositories/taskRepository.js';
import * as notificationRepository from '../repositories/notificationRepository.js';

export const getLeaderboard = async ({ period = 'weekly', departmentId = null } = {}, user) => {
  const [rankings, recentAwards] = await Promise.all([
    rankingRepository.getEmployeeRankings({ period, departmentId }),
    rankingRepository.listPointEntries({ period, limit: 20 })
  ]);

  const myRank = user?.employeeId ? rankings.find((r) => r.employee_id === user.employeeId) || null : null;

  return {
    period,
    podium: rankings.slice(0, 3),
    rankings,
    myRank,
    recentAwards,
    formula: {
      taskAndClientPoints: '1x',
      hoursLoggedMultiplier: 2,
      onTimeBonusPerTask: 5
    }
  };
};

export const awardPoints = (data, adminUser) =>
  withTransaction(async (tx) => {
    const emp = await employeeRepository.findEmployeeById(data.employeeId, tx);
    if (!emp) throw notFound('Employee not found');
    if (emp.role !== 'EMPLOYEE') throw badRequest('Points can only be awarded to employee accounts.');

    let clientName = data.clientName || null;
    let projectId = data.projectId ?? null;
    if (data.taskId) {
      const task = await taskRepository.getTaskById(data.taskId, tx);
      if (!task) throw notFound('Task not found');
      if (!projectId) projectId = task.project_id;
      if (!clientName) clientName = task.client_name || null;
    } else if (projectId) {
      const project = await projectRepository.getProjectById(projectId, tx);
      if (!project) throw notFound('Project not found');
      if (!clientName) clientName = project.client_name || null;
    }

    const entryId = await rankingRepository.insertPointEntry(
      {
        employeeId: data.employeeId,
        projectId,
        taskId: data.taskId ?? null,
        clientName,
        points: data.points,
        source: data.source || 'CLIENT_WORK',
        reason: data.reason,
        awardedBy: adminUser.id
      },
      tx
    );

    const sign = data.points > 0 ? '+' : '';
    await notificationRepository.createNotification(
      emp.user_id,
      `Points ${data.points > 0 ? 'awarded' : 'adjusted'} (${sign}${data.points})`,
      `${sign}${data.points} pts${clientName ? ` for ${clientName}` : ''}: ${data.reason}`,
      'POINTS_AWARDED',
      tx
    );

    return rankingRepository.getPointEntryById(entryId, tx);
  });

export const removePointEntry = (id) =>
  withTransaction(async (tx) => {
    const existing = await rankingRepository.getPointEntryById(id, tx);
    if (!existing) throw notFound('Point entry not found');
    await rankingRepository.deletePointEntry(id, tx);
  });
