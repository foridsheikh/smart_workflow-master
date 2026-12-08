import { withTransaction, defaultExecutor } from '../config/db.js';
import * as taskRepository from '../repositories/taskRepository.js';
import * as projectRepository from '../repositories/projectRepository.js';
import * as employeeRepository from '../repositories/employeeRepository.js';
import * as skillRepository from '../repositories/skillRepository.js';
import * as userRepository from '../repositories/userRepository.js';
import * as notificationRepository from '../repositories/notificationRepository.js';
import * as workLogRepository from '../repositories/workLogRepository.js';
import * as rankingRepository from '../repositories/rankingRepository.js';
import { env } from '../config/env.js';
import { calculateTaskRecommendations } from './allocationEngine.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { toSqlDate, toSqlDateTime, fromSqlDateTime } from '../utils/dates.js';
import * as attachmentRepository from '../repositories/attachmentRepository.js';
import { UPLOAD_KINDS, removeUploadedFile } from '../middleware/upload.js';

/*
 * Task lifecycle
 *
 *   PENDING ──assign──▶ ASSIGNED ──start──▶ IN_PROGRESS ──submit──▶ REVIEW ──approve──▶ COMPLETED
 *      ▲                    │                    ▲                     │                    │
 *      │                    └────────────────────┼──── request changes ┘                    │
 *      └── reopen ── CANCELLED ◀── cancel (any non-terminal state)      reopen (admin) ─────┘
 *
 * `actor` is who may perform the transition: 'admin' or 'assignee' (the currently assigned employee).
 */
export const TRANSITIONS = Object.freeze({
  PENDING: { CANCELLED: ['admin'] },
  ASSIGNED: { IN_PROGRESS: ['admin', 'assignee'], CANCELLED: ['admin'] },
  IN_PROGRESS: { REVIEW: ['admin', 'assignee'], CANCELLED: ['admin'] },
  REVIEW: { COMPLETED: ['admin'], IN_PROGRESS: ['admin'], CANCELLED: ['admin'] },
  COMPLETED: { IN_PROGRESS: ['admin'] },
  CANCELLED: { PENDING: ['admin'] }
});

const TERMINAL = ['COMPLETED', 'CANCELLED'];

const PRIORITY_DEFAULT_POINTS = { CRITICAL: 50, HIGH: 35, MEDIUM: 20, LOW: 10 };
const resolveTaskPoints = (points, priority) =>
  points !== undefined && points !== null ? Number(points) : (PRIORITY_DEFAULT_POINTS[priority] ?? 20);

const describeEmployee = (emp) => `${emp.full_name} (${emp.employee_code})`;

// ------------------------------------------------------------------ access

export const isAssignee = (task, user) =>
  Boolean(user.employeeId) && task.assigned_employee_id === user.employeeId;

/** Admins see every task; employees see tasks they are or were assigned to. */
export const getTaskForUser = async (taskId, user, ex = defaultExecutor) => {
  const task = await taskRepository.getTaskById(taskId, ex);
  if (!task) throw notFound('Task not found');
  if (user.isAdmin) return task;
  if (user.employeeId && (await taskRepository.wasEverAssigned(taskId, user.employeeId, ex))) return task;
  throw forbidden('You do not have access to this task.');
};

export const getTaskDetail = async (taskId, user) => {
  const task = await getTaskForUser(taskId, user);
  const [requiredSkills, assignments] = await Promise.all([
    taskRepository.getTaskRequiredSkills(taskId),
    taskRepository.getAssignmentHistory(taskId)
  ]);
  return { ...task, requiredSkills, assignments, allowedTransitions: allowedTransitions(task, user) };
};

export const allowedTransitions = (task, user) => {
  const options = TRANSITIONS[task.status] || {};
  return Object.entries(options)
    .filter(([, actors]) => (user.isAdmin && actors.includes('admin')) || (actors.includes('assignee') && isAssignee(task, user)))
    .map(([status]) => status);
};

// ------------------------------------------------------------------ validation helpers

const assertProjectUsable = async (projectId, ex) => {
  const project = await projectRepository.getProjectById(projectId, ex);
  if (!project) throw badRequest('Selected project does not exist.');
  if (project.is_archived) throw badRequest('Cannot add tasks to an archived project.');
  return project;
};

const assertSkillsExist = async (skills, ex) => {
  for (const s of skills) {
    if (!(await skillRepository.getSkillById(s.skillId, ex))) {
      throw badRequest(`Skill with id ${s.skillId} does not exist.`);
    }
  }
};

const assertFutureDeadline = (deadline) => {
  if (deadline <= toSqlDateTime(new Date())) throw badRequest('Deadline must be in the future.');
};

const assertAssignableEmployee = async (employeeId, ex) => {
  const emp = await employeeRepository.findEmployeeById(employeeId, ex);
  if (!emp) throw notFound('Employee not found');
  if (emp.role !== 'EMPLOYEE') throw badRequest('Only employee accounts can be assigned tasks.');
  if (!emp.is_active || !emp.user_active || emp.approval_status !== 'APPROVED') {
    throw badRequest(`${emp.full_name} is not an active, approved employee.`);
  }
  return emp;
};

/** Runs the allocation engine and refuses ineligible candidates unless the admin forces it. */
const assertEligible = async (taskId, employeeId, force, ex) => {
  const result = await calculateTaskRecommendations(taskId, ex);
  const rec = result.recommendations.find((r) => r.employeeId === employeeId);
  if (!rec) throw badRequest('Employee is not an assignable candidate.');
  if (!rec.isEligible && !force) {
    throw badRequest(`Employee is not eligible: ${rec.failureReasons.join('; ')}`, rec.failureReasons.map((m) => ({ field: 'employeeId', message: m })));
  }
  return rec;
};

// ------------------------------------------------------------------ CRUD

export const createTask = (data, user) =>
  withTransaction(async (tx) => {
    await assertProjectUsable(data.projectId, tx);
    await assertSkillsExist(data.requiredSkills, tx);
    assertFutureDeadline(data.deadline);

    let autoAssignAt = null;
    let delayMinutes = null;
    if (data.autoAssignDelayMinutes && Number(data.autoAssignDelayMinutes) > 0) {
      delayMinutes = Number(data.autoAssignDelayMinutes);
      autoAssignAt = toSqlDateTime(new Date(Date.now() + delayMinutes * 60 * 1000));
    } else if (data.autoAssignAt) {
      autoAssignAt = data.autoAssignAt;
      delayMinutes = Math.max(1, Math.round((new Date(autoAssignAt).getTime() - Date.now()) / 60000));
    }

    const points = resolveTaskPoints(data.points, data.priority);
    const taskId = await taskRepository.insertTask({ ...data, points, autoAssignAt }, user.id, tx);
    await taskRepository.replaceRequiredSkills(taskId, data.requiredSkills, tx);
    await taskRepository.addHistory(taskId, user.id, 'CREATED', `Task created: ${data.title}`, tx);

    if (autoAssignAt) {
      await taskRepository.addHistory(
        taskId,
        user.id,
        'AUTO_ASSIGN_SCHEDULED',
        `Auto-assignment scheduled in ${delayMinutes} minute(s) (at ${autoAssignAt})`,
        tx
      );
    }

    return taskRepository.getTaskById(taskId, tx);
  });

export const updateTask = (taskId, data, user) =>
  withTransaction(async (tx) => {
    const task = await taskRepository.getTaskById(taskId, tx);
    if (!task) throw notFound('Task not found');
    if (TERMINAL.includes(task.status)) throw conflict(`Cannot edit a ${task.status.toLowerCase()} task.`);
    if (data.projectId !== undefined && data.projectId !== task.project_id) await assertProjectUsable(data.projectId, tx);
    if (data.deadline !== undefined && data.deadline !== task.deadline) assertFutureDeadline(data.deadline);

    let autoAssignAtUpdated = undefined;
    if (data.autoAssignDelayMinutes !== undefined) {
      if (data.autoAssignDelayMinutes && Number(data.autoAssignDelayMinutes) > 0) {
        const mins = Number(data.autoAssignDelayMinutes);
        autoAssignAtUpdated = toSqlDateTime(new Date(Date.now() + mins * 60 * 1000));
      } else {
        autoAssignAtUpdated = null;
      }
    } else if (data.autoAssignAt !== undefined) {
      autoAssignAtUpdated = data.autoAssignAt;
    }

    if (autoAssignAtUpdated !== undefined) {
      data.autoAssignAt = autoAssignAtUpdated;
    }

    await taskRepository.updateTaskFields(taskId, data, tx);
    if (data.requiredSkills) {
      await assertSkillsExist(data.requiredSkills, tx);
      await taskRepository.replaceRequiredSkills(taskId, data.requiredSkills, tx);
    }
    const changed = Object.keys(data).filter((k) => data[k] !== undefined);
    await taskRepository.addHistory(taskId, user.id, 'UPDATED', `Updated: ${changed.join(', ')}`, tx);

    if (autoAssignAtUpdated !== undefined) {
      if (autoAssignAtUpdated) {
        const mins = Math.max(1, Math.round((fromSqlDateTime(autoAssignAtUpdated).getTime() - Date.now()) / 60000));
        await taskRepository.setAutoAssignAt(taskId, autoAssignAtUpdated, tx);
        await taskRepository.addHistory(
          taskId,
          user.id,
          'AUTO_ASSIGN_SCHEDULED',
          `Auto-assignment scheduled in ${mins} minute(s) (at ${autoAssignAtUpdated})`,
          tx
        );
      } else {
        await taskRepository.clearAutoAssignAt(taskId, tx);
        await taskRepository.addHistory(
          taskId,
          user.id,
          'AUTO_ASSIGN_CANCELLED',
          'Scheduled auto-assignment was cancelled by administrator',
          tx
        );
      }
    }

    if (task.assigned_user_id) {
      await notificationRepository.createNotification(
        task.assigned_user_id,
        'Task updated',
        `"${task.title}" was updated by an administrator.`,
        'TASK_UPDATED',
        tx
      );
    }
    return taskRepository.getTaskById(taskId, tx);
  });

export const deleteTask = async (taskId) => {
  const files = await withTransaction(async (tx) => {
    const task = await taskRepository.getTaskById(taskId, tx);
    if (!task) throw notFound('Task not found');
    if (!['PENDING', 'CANCELLED'].includes(task.status)) {
      throw conflict('Only pending or cancelled tasks can be deleted. Cancel the task first.');
    }
    const storedNames = await attachmentRepository.storedNamesForTask(taskId, tx);
    await taskRepository.deleteTask(taskId, tx);
    return storedNames;
  });
  // Rows are gone (cascade); now remove the files themselves.
  files.forEach((name) => removeUploadedFile(UPLOAD_KINDS.attachments, name));
};

// ------------------------------------------------------------------ status workflow

export const changeStatus = (taskId, newStatus, note, user) =>
  withTransaction(async (tx) => {
    const task = await taskRepository.getTaskById(taskId, tx);
    if (!task) throw notFound('Task not found');
    if (!user.isAdmin && !isAssignee(task, user)) throw forbidden('You can only update tasks assigned to you.');
    if (task.status === newStatus) throw badRequest(`Task is already ${newStatus}.`);

    const actors = TRANSITIONS[task.status]?.[newStatus];
    if (!actors) throw badRequest(`Invalid status change: ${task.status} → ${newStatus}.`);
    const permitted = (user.isAdmin && actors.includes('admin')) || (actors.includes('assignee') && isAssignee(task, user));
    if (!permitted) throw forbidden(`Only an administrator can move a task from ${task.status} to ${newStatus}.`);

    if (newStatus === 'IN_PROGRESS' && !task.assigned_employee_id) {
      throw badRequest('Task has no assignee. Assign it before starting work.');
    }

    if (newStatus === 'CANCELLED' && task.assigned_employee_id) {
      await taskRepository.closeCurrentAssignment(taskId, 'Task cancelled', tx);
    }

    await taskRepository.setStatus(taskId, newStatus, tx);
    await taskRepository.addHistory(
      taskId,
      user.id,
      'STATUS_CHANGED',
      `${task.status} → ${newStatus}${note ? ` — ${note}` : ''}`,
      tx
    );

    if (newStatus === 'COMPLETED' && task.assigned_employee_id) {
      await rankingRepository.deleteTaskCompletionPoints(taskId, tx);
      const pts = resolveTaskPoints(task.points, task.priority);
      if (pts > 0) {
        await rankingRepository.insertPointEntry(
          {
            employeeId: task.assigned_employee_id,
            projectId: task.project_id,
            taskId,
            clientName: task.client_name ?? null,
            points: pts,
            source: 'TASK_COMPLETION',
            reason: `Completed task: ${task.title}`,
            awardedBy: user.id
          },
          tx
        );
      }
    } else if (task.status === 'COMPLETED' && newStatus !== 'COMPLETED') {
      await rankingRepository.deleteTaskCompletionPoints(taskId, tx);
    }

    // Notifications
    const adminIds = await userRepository.listAdminUserIds(tx);
    const assigneeUser = task.assigned_user_id;
    if (newStatus === 'REVIEW') {
      await notificationRepository.notifyMany(adminIds, 'Task ready for review', `"${task.title}" was submitted for review.`, 'TASK_REVIEW', tx);
    } else if (newStatus === 'COMPLETED') {
      await notificationRepository.notifyMany([assigneeUser], 'Task approved', `"${task.title}" was marked as completed.`, 'TASK_COMPLETED', tx);
    } else if (newStatus === 'IN_PROGRESS' && task.status === 'REVIEW') {
      await notificationRepository.notifyMany([assigneeUser], 'Changes requested', `"${task.title}" needs more work${note ? `: ${note}` : '.'}`, 'TASK_CHANGES_REQUESTED', tx);
    } else if (newStatus === 'CANCELLED') {
      await notificationRepository.notifyMany([assigneeUser], 'Task cancelled', `"${task.title}" was cancelled.`, 'TASK_CANCELLED', tx);
    } else if (newStatus === 'IN_PROGRESS' && !user.isAdmin) {
      await notificationRepository.notifyMany(adminIds, 'Work started', `${user.fullName} started "${task.title}".`, 'TASK_STARTED', tx);
    }

    return taskRepository.getTaskById(taskId, tx);
  });

// ------------------------------------------------------------------ assignment

const assignWithin = async (tx, task, employeeId, adminUser, { force, reason, action, historyNote } = {}) => {
  const emp = await assertAssignableEmployee(employeeId, tx);
  const rec = await assertEligible(task.id, employeeId, force, tx);

  const previous = await taskRepository.getCurrentAssignment(task.id, tx);
  if (previous) await taskRepository.closeCurrentAssignment(task.id, reason || 'Reassigned by administrator', tx);

  const actorId = adminUser?.id ?? task.created_by;
  const assignmentId = await taskRepository.insertAssignment(task.id, employeeId, actorId, tx);
  await taskRepository.clearAutoAssignAt(task.id, tx);
  // Reassigning keeps in-flight work in progress; a fresh assignment starts at ASSIGNED.
  if (task.status === 'PENDING') await taskRepository.setStatus(task.id, 'ASSIGNED', tx);

  const details = previous
    ? `Reassigned from ${describeEmployee(previous)} to ${describeEmployee(emp)}${reason ? `. Reason: ${reason}` : ''}`
    : `Assigned to ${describeEmployee(emp)} (score ${rec.totalScore})${historyNote ? ` ${historyNote}` : ''}`;
  await taskRepository.addHistory(task.id, actorId, action, `${details}${force && !rec.isEligible ? ' [override]' : ''}`, tx);

  await notificationRepository.createNotification(
    emp.user_id,
    'New task assigned',
    `You have been assigned "${task.title}".`,
    'TASK_ASSIGNED',
    tx
  );
  if (previous) {
    await notificationRepository.createNotification(
      previous.user_id,
      'Task reassigned',
      `"${task.title}" has been reassigned to another team member.`,
      'TASK_UNASSIGNED',
      tx
    );
  }

  return { assignmentId, taskId: task.id, employeeId, employeeName: emp.full_name, score: rec.totalScore, warnings: rec.warnings };
};

const loadAssignableTask = async (taskId, tx) => {
  const task = await taskRepository.getTaskById(taskId, tx);
  if (!task) throw notFound('Task not found');
  if (TERMINAL.includes(task.status)) throw conflict(`Cannot assign a ${task.status.toLowerCase()} task.`);
  if (task.project_archived) throw conflict('Cannot assign tasks in an archived project.');
  return task;
};

export const assignTask = (taskId, employeeId, adminUser, { force = false } = {}) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    if (task.assigned_employee_id) throw conflict('Task is already assigned. Use reassignment instead.');
    return assignWithin(tx, task, employeeId, adminUser, { force, action: 'ASSIGNED' });
  });

export const reassignTask = (taskId, newEmployeeId, reason, adminUser, { force = false } = {}) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    if (!task.assigned_employee_id) throw badRequest('Task is not currently assigned. Use assign instead.');
    if (task.assigned_employee_id === newEmployeeId) throw badRequest('Task is already assigned to this employee.');
    return assignWithin(tx, task, newEmployeeId, adminUser, { force, reason, action: 'REASSIGNED' });
  });

export const unassignTask = (taskId, reason, adminUser) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    const current = await taskRepository.getCurrentAssignment(taskId, tx);
    if (!current) throw badRequest('Task is not currently assigned.');
    await taskRepository.closeCurrentAssignment(taskId, reason || 'Unassigned by administrator', tx);
    await taskRepository.setStatus(taskId, 'PENDING', tx);
    await taskRepository.addHistory(taskId, adminUser.id, 'UNASSIGNED', `Unassigned from ${describeEmployee(current)}${reason ? `. Reason: ${reason}` : ''}`, tx);
    await notificationRepository.createNotification(current.user_id, 'Task unassigned', `You are no longer assigned to "${task.title}".`, 'TASK_UNASSIGNED', tx);
    return taskRepository.getTaskById(taskId, tx);
  });

/**
 * Queues a task for deferred auto-assignment instead of assigning immediately.
 * Actual candidate evaluation and assignment happen when the n8n scheduler
 * triggers POST /api/n8n/auto-assign once the delay has elapsed.
 */
export const autoAssignTask = async (taskId, adminUser, { delayMinutes } = {}) => {
  const effectiveDelay = delayMinutes ?? env.AUTO_ASSIGN_DEFAULT_DELAY_MINUTES;
  const task = await scheduleTaskAutoAssign(taskId, { delayMinutes: effectiveDelay }, adminUser);
  return {
    scheduled: true,
    taskId: task.id,
    delayMinutes: effectiveDelay,
    autoAssignAt: task.auto_assign_at,
    task
  };
};

export const scheduleTaskAutoAssign = (taskId, { delayMinutes, autoAssignAt }, adminUser) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    if (task.assigned_employee_id) throw conflict('Task is already assigned.');
    if (task.status !== 'PENDING') throw badRequest('Only pending unassigned tasks can be scheduled for auto-assignment.');

    let targetTime = autoAssignAt;
    let mins = delayMinutes;
    if (delayMinutes) {
      targetTime = toSqlDateTime(new Date(Date.now() + delayMinutes * 60 * 1000));
    } else if (autoAssignAt) {
      mins = Math.max(1, Math.round((fromSqlDateTime(autoAssignAt).getTime() - Date.now()) / 60000));
    }
    if (fromSqlDateTime(targetTime).getTime() <= Date.now()) {
      throw badRequest('Scheduled auto-assign time must be in the future.');
    }

    await taskRepository.setAutoAssignAt(taskId, targetTime, tx);
    await taskRepository.addHistory(
      taskId,
      adminUser.id,
      'AUTO_ASSIGN_SCHEDULED',
      `Auto-assignment scheduled in ${mins} minute(s) (at ${targetTime})`,
      tx
    );

    return taskRepository.getTaskById(taskId, tx);
  });

export const cancelTaskAutoAssign = (taskId, adminUser) =>
  withTransaction(async (tx) => {
    const task = await taskRepository.getTaskById(taskId, tx);
    if (!task) throw notFound('Task not found');
    if (!task.auto_assign_at && !task.auto_assign_paused) {
      throw badRequest('No auto-assignment is scheduled for this task.');
    }

    await taskRepository.clearAutoAssignAt(taskId, tx);
    await taskRepository.addHistory(
      taskId,
      adminUser.id,
      'AUTO_ASSIGN_CANCELLED',
      'Scheduled auto-assignment was cancelled by administrator',
      tx
    );
    return taskRepository.getTaskById(taskId, tx);
  });

const applyAutoAssignMatch = async (tx, task, best, attemptNumber, maxBackfires, { finalAttempt = false } = {}) => {
  const historyNote = finalAttempt
    ? `[final check after ${maxBackfires} backfires: score ${best.totalScore}, workload ${best.workload.workloadPercentage}%]`
    : undefined;
  const res = await assignWithin(
    tx,
    task,
    best.employeeId,
    { id: task.created_by },
    { force: false, action: 'AUTO_ASSIGNED', historyNote }
  );

  const adminIds = await userRepository.listAdminUserIds(tx);
  await notificationRepository.notifyMany(
    adminIds,
    finalAttempt ? 'Task auto-assigned (final attempt)' : 'Task auto-assigned',
    finalAttempt
      ? `"${task.title}" was assigned to ${best.employeeName} (score: ${best.totalScore}, workload: ${best.workload.workloadPercentage}%) after ${maxBackfires} backfires.`
      : `"${task.title}" was automatically assigned to ${best.employeeName} (score: ${best.totalScore}) on check #${attemptNumber}.`,
    'TASK_ASSIGNED',
    tx
  );

  return {
    ...res,
    taskTitle: task.title,
    outcome: 'ASSIGNED',
    attempt: attemptNumber,
    backfireCount: Number(task.auto_assign_attempts || 0),
    maxBackfires,
    nextAutoAssignAt: null,
    reason: finalAttempt ? `Assigned on final attempt after ${maxBackfires} backfires` : 'Ideal match found'
  };
};

const applyAutoAssignDefer = async (tx, task, reason, backfireDelayMinutes, maxBackfires) => {
  const currentAttempts = Number(task.auto_assign_attempts || 0);
  const nextAttempts = currentAttempts + 1;
  const nextTime = toSqlDateTime(new Date(Date.now() + backfireDelayMinutes * 60 * 1000));

  await taskRepository.deferAutoAssign(task.id, nextTime, nextAttempts, reason, tx);
  await taskRepository.addHistory(
    task.id,
    task.created_by,
    'AUTO_ASSIGN_DEFERRED',
    `Backfire #${nextAttempts}/${maxBackfires}: ${reason}. Deferred ${backfireDelayMinutes} minute(s) until ${nextTime}.`,
    tx
  );

  return {
    taskId: task.id,
    taskTitle: task.title,
    outcome: 'DEFERRED',
    attempt: currentAttempts + 1,
    backfireCount: nextAttempts,
    maxBackfires,
    nextAutoAssignAt: nextTime,
    reason
  };
};

const applyAutoAssignPause = async (tx, task, pauseReason, maxBackfires) => {
  const currentAttempts = Number(task.auto_assign_attempts || 0);
  const attemptNumber = currentAttempts + 1;
  await taskRepository.pauseAutoAssign(task.id, pauseReason, tx);
  await taskRepository.addHistory(task.id, task.created_by, 'AUTO_ASSIGN_PAUSED', pauseReason, tx);

  const adminIds = await userRepository.listAdminUserIds(tx);
  await notificationRepository.notifyMany(
    adminIds,
    'Auto-assignment paused (manual needed)',
    `"${task.title}" was paused after ${maxBackfires} retries because no eligible employees were available. Manual assignment required.`,
    'TASK_UNASSIGNED',
    tx
  );

  return {
    taskId: task.id,
    taskTitle: task.title,
    outcome: 'PAUSED_FOR_MANUAL',
    attempt: attemptNumber,
    backfireCount: currentAttempts,
    maxBackfires,
    nextAutoAssignAt: null,
    reason: pauseReason
  };
};

export const getDueAutoAssignCandidates = async () => {
  const dueTasks = await taskRepository.getDueAutoAssignTasks();
  const maxBackfires = env.AUTO_ASSIGN_MAX_BACKFIRES;
  const backfireDelayMinutes = env.AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES;
  const minIdealScore = env.AUTO_ASSIGN_MIN_IDEAL_SCORE;

  const items = [];
  for (const item of dueTasks) {
    const task = await taskRepository.getTaskById(item.id);
    if (!task || task.status !== 'PENDING' || task.assigned_employee_id || task.auto_assign_paused) continue;
    const recs = await calculateTaskRecommendations(task.id);
    const best = recs.recommendations.find((r) => r.isEligible) || null;
    const isIdealMatch = Boolean(best && best.workload.workloadPercentage < 100 && best.totalScore >= minIdealScore);
    const currentAttempts = Number(task.auto_assign_attempts || 0);
    items.push({
      taskId: task.id,
      taskTitle: task.title,
      priority: task.priority,
      autoAssignAt: task.auto_assign_at,
      autoAssignAttempts: currentAttempts,
      maxBackfires,
      backfireDelayMinutes,
      minIdealScore,
      eligibleCount: recs.eligibleCount,
      bestCandidate: best
        ? {
            employeeId: best.employeeId,
            employeeName: best.employeeName,
            totalScore: best.totalScore,
            workloadPercentage: best.workload.workloadPercentage
          }
        : null,
      isIdealMatch,
      canBackfire: currentAttempts < maxBackfires
    });
  }
  return items;
};

export const n8nAssignDueTask = (taskId, { employeeId, finalAttempt = false } = {}) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    if (task.assigned_employee_id) throw conflict('Task is already assigned.');
    if (task.status !== 'PENDING') throw conflict('Only pending tasks can be auto-assigned.');

    const { recommendations } = await calculateTaskRecommendations(taskId, tx);
    const chosen = employeeId
      ? recommendations.find((r) => r.isEligible && r.employeeId === employeeId)
      : recommendations.find((r) => r.isEligible);
    if (!chosen) throw conflict('No eligible candidate available for this task.');

    const maxBackfires = env.AUTO_ASSIGN_MAX_BACKFIRES;
    const attemptNumber = Number(task.auto_assign_attempts || 0) + 1;
    return applyAutoAssignMatch(tx, task, chosen, attemptNumber, maxBackfires, { finalAttempt });
  });

export const n8nDeferDueTask = (taskId, { reason, delayMinutes } = {}) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    if (task.assigned_employee_id) throw conflict('Task is already assigned.');
    if (task.status !== 'PENDING') throw conflict('Only pending tasks can be deferred.');

    const maxBackfires = env.AUTO_ASSIGN_MAX_BACKFIRES;
    const currentAttempts = Number(task.auto_assign_attempts || 0);
    if (currentAttempts >= maxBackfires) {
      throw conflict(`Task has already reached the maximum of ${maxBackfires} backfires.`);
    }

    const mins = delayMinutes ?? env.AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES;
    const effectiveReason = reason || 'No ideal candidate available right now';
    return applyAutoAssignDefer(tx, task, effectiveReason, mins, maxBackfires);
  });

export const n8nPauseDueTask = (taskId, { reason } = {}) =>
  withTransaction(async (tx) => {
    const task = await loadAssignableTask(taskId, tx);
    if (task.assigned_employee_id) throw conflict('Task is already assigned.');
    if (task.status !== 'PENDING') throw conflict('Only pending tasks can be paused.');

    const maxBackfires = env.AUTO_ASSIGN_MAX_BACKFIRES;
    const attemptNumber = Number(task.auto_assign_attempts || 0) + 1;
    const pauseReason =
      reason ||
      `Paused after ${attemptNumber} checks (${maxBackfires} backfires): no eligible candidates matched required skills or project membership.`;
    return applyAutoAssignPause(tx, task, pauseReason, maxBackfires);
  });

/*
 * Backup for n8n: page reads call this and assign tasks overdue by at least
 * AUTO_ASSIGN_FALLBACK_GRACE_SECONDS. A transaction re-checks each task, so racing n8n is safe.
 * Throttled per server instance. Never throws: it must not break the page that triggered it.
 */
const FALLBACK_COOLDOWN_MS = 5_000;
let lastFallbackRun = 0;
export const runAutoAssignFallback = async () => {
  if (Date.now() - lastFallbackRun < FALLBACK_COOLDOWN_MS) return;
  lastFallbackRun = Date.now();
  try {
    await processDueAutoAssignments({ graceSeconds: env.AUTO_ASSIGN_FALLBACK_GRACE_SECONDS });
  } catch (err) {
    console.error('[auto-assign fallback]', err.message);
  }
};

export const processDueAutoAssignments = async ({ graceSeconds = 0 } = {}) => {
  const dueTasks = await taskRepository.getDueAutoAssignTasks(defaultExecutor, graceSeconds);
  if (!dueTasks.length) return [];

  const maxBackfires = env.AUTO_ASSIGN_MAX_BACKFIRES;
  const backfireDelayMinutes = env.AUTO_ASSIGN_BACKFIRE_DELAY_MINUTES;
  const minIdealScore = env.AUTO_ASSIGN_MIN_IDEAL_SCORE;

  const results = [];
  for (const item of dueTasks) {
    try {
      const outcome = await withTransaction(async (tx) => {
        const task = await taskRepository.getTaskById(item.id, tx);
        if (!task || task.status !== 'PENDING' || task.assigned_employee_id || task.auto_assign_paused) {
          await taskRepository.clearAutoAssignAt(item.id, tx);
          return null;
        }

        const currentAttempts = Number(task.auto_assign_attempts || 0);
        const attemptNumber = currentAttempts + 1;

        const { recommendations } = await calculateTaskRecommendations(item.id, tx);
        const best = recommendations.find((r) => r.isEligible);
        const isIdeal = Boolean(best && best.workload.workloadPercentage < 100 && best.totalScore >= minIdealScore);

        if (isIdeal) {
          return applyAutoAssignMatch(tx, task, best, attemptNumber, maxBackfires, { finalAttempt: false });
        }

        if (currentAttempts < maxBackfires) {
          const reason = !best
            ? 'No eligible candidate available right now'
            : best.workload.workloadPercentage >= 100
              ? `Best candidate (${best.employeeName}) is currently overloaded (${best.workload.workloadPercentage}% workload)`
              : `Best candidate (${best.employeeName}) score (${best.totalScore}) is below ${minIdealScore}`;
          return applyAutoAssignDefer(tx, task, reason, backfireDelayMinutes, maxBackfires);
        }

        if (best) {
          return applyAutoAssignMatch(tx, task, best, attemptNumber, maxBackfires, { finalAttempt: true });
        }

        const pauseReason = `Paused after ${attemptNumber} checks (${maxBackfires} backfires): no eligible candidates matched required skills or project membership.`;
        return applyAutoAssignPause(tx, task, pauseReason, maxBackfires);
      });

      if (outcome) {
        results.push(outcome);
      }
    } catch (err) {
      console.error(`[AutoAssign] Error processing task #${item.id}:`, err.message);
      try {
        await taskRepository.pauseAutoAssign(item.id, `Paused due to processing error: ${err.message}`);
      } catch {
        // ignore
      }
    }
  }
  return results;
};

// ------------------------------------------------------------------ work logs

export const logWork = (taskId, { workDate, hoursWorked, description }, user) =>
  withTransaction(async (tx) => {
    const task = await taskRepository.getTaskById(taskId, tx);
    if (!task) throw notFound('Task not found');
    if (!isAssignee(task, user)) throw forbidden('Only the employee currently assigned to this task can log work.');
    if (!['ASSIGNED', 'IN_PROGRESS'].includes(task.status)) {
      throw conflict(`Cannot log work on a task that is ${task.status}.`);
    }

    // Allow "today" in any timezone ahead of UTC by accepting up to tomorrow's UTC date.
    const latestAllowed = toSqlDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
    if (workDate > latestAllowed) throw badRequest('Work date cannot be in the future.');

    const alreadyLogged = await workLogRepository.sumHoursForEmployeeOnDate(user.employeeId, workDate, tx);
    if (alreadyLogged + hoursWorked > 24) {
      throw badRequest(`You already logged ${alreadyLogged}h on ${workDate}; total cannot exceed 24h.`);
    }

    const id = await workLogRepository.createWorkLog(taskId, user.employeeId, workDate, hoursWorked, description, tx);
    await taskRepository.addHistory(taskId, user.id, 'WORK_LOGGED', `${hoursWorked}h logged for ${workDate}`, tx);

    if (task.status === 'ASSIGNED') {
      await taskRepository.setStatus(taskId, 'IN_PROGRESS', tx);
      await taskRepository.addHistory(taskId, user.id, 'STATUS_CHANGED', 'ASSIGNED → IN_PROGRESS (first work log)', tx);
    }
    return workLogRepository.getWorkLogById(id, tx);
  });

export const deleteWorkLog = (taskId, logId, user) =>
  withTransaction(async (tx) => {
    const log = await workLogRepository.getWorkLogById(logId, tx);
    if (!log || log.task_id !== taskId) throw notFound('Work log not found');
    if (!user.isAdmin && log.employee_id !== user.employeeId) throw forbidden('You can only delete your own work logs.');
    const task = await taskRepository.getTaskById(taskId, tx);
    if (task.status === 'COMPLETED' && !user.isAdmin) throw conflict('Cannot modify work logs of a completed task.');
    await workLogRepository.deleteWorkLog(logId, tx);
    await taskRepository.addHistory(taskId, user.id, 'WORK_LOG_DELETED', `Removed ${log.hours_worked}h logged for ${log.work_date}`, tx);
  });
