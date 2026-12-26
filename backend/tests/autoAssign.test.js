import { query, resetDatabase } from '../src/config/db.js';
import * as taskRepository from '../src/repositories/taskRepository.js';
import * as taskService from '../src/services/taskService.js';
import { toSqlDateTime } from '../src/utils/dates.js';
import { ACCOUNTS, api, login } from './helpers.js';

describe('Deferred Auto-Assignment & Backfire Policy', () => {
  beforeEach(() => resetDatabase());

  const adminUser = { id: 2, fullName: 'System Administrator', isAdmin: true };
  const pastTime = () => toSqlDateTime(new Date(Date.now() - 5000));
  // Shape the engine's results like a summary so each check reads in one line.
  const runTimers = async () => {
    const results = await taskService.processDueAutoAssignments();
    const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
    return {
      processedCount: results.length,
      summary: { assigned: count('ASSIGNED'), deferred: count('DEFERRED'), paused: count('PAUSED_FOR_MANUAL') },
      results
    };
  };

  it('queues auto-assign with default 2-minute delay instead of assigning immediately', async () => {
    const admin = await login(ACCOUNTS.admin);
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    const created = await api(admin).post('/tasks', {
      title: 'Deferred queue test',
      projectId: 1,
      priority: 'HIGH',
      estimatedHours: 4,
      deadline,
      requiredSkills: [{ skillId: 1, minProficiencyLevel: 'ADVANCED' }]
    });
    const taskId = created.body.data.id;

    const queued = await api(admin).post(`/tasks/${taskId}/auto-assign`);
    expect(queued.statusCode).toBe(202);
    expect(queued.body.data.delayMinutes).toBe(2);
    expect(queued.body.data.task.status).toBe('PENDING');
    expect(queued.body.data.task.assigned_employee_id).toBeNull();
    expect(queued.body.data.task.auto_assign_at).not.toBeNull();

    // A run before the 2 minutes expire must NOT assign it yet
    const earlyPoke = await runTimers();
    expect(earlyPoke.processedCount).toBe(0);

    const stillPending = await taskRepository.getTaskById(taskId);
    expect(stillPending.status).toBe('PENDING');
  });

  it('assigns immediately on the first run when an ideal match is available', async () => {
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    // Skill 9 (QA): Rahim Uddin has EXPERT and light workload
    const task = await taskService.createTask(
      {
        title: 'Ideal match QA task',
        projectId: 3,
        priority: 'HIGH',
        estimatedHours: 3,
        deadline,
        requiredSkills: [{ skillId: 9, minProficiencyLevel: 'ADVANCED' }],
        autoAssignDelayMinutes: 2
      },
      adminUser
    );

    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);

    const poke = await runTimers();
    expect(poke.summary.assigned).toBe(1);
    expect(poke.results[0]).toMatchObject({
      taskId: task.id,
      outcome: 'ASSIGNED',
      attempt: 1,
      employeeName: 'Rahim Uddin'
    });

    const updated = await taskRepository.getTaskById(task.id);
    expect(updated.status).toBe('ASSIGNED');
    expect(updated.assigned_employee_name).toBe('Rahim Uddin');
    expect(updated.auto_assign_at).toBeNull();
    expect(updated.auto_assign_attempts).toBe(0);
    expect(updated.auto_assign_paused).toBe(0);
  });

  it('backfires twice (5m each) when eligible candidate is overloaded, then assigns on 3rd attempt', async () => {
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    // Only Alex (employee 5) has Flutter (skill 3) at EXPERT. Overload Alex with a 50h task first.
    const blocker = await taskService.createTask(
      {
        title: 'Huge Flutter task',
        projectId: 1,
        priority: 'HIGH',
        estimatedHours: 50,
        deadline,
        requiredSkills: []
      },
      adminUser
    );
    await taskService.assignTask(blocker.id, 5, adminUser, { force: true });

    const target = await taskService.createTask(
      {
        title: 'Flutter feature waiting for capacity',
        projectId: 1,
        priority: 'HIGH',
        estimatedHours: 4,
        deadline,
        requiredSkills: [{ skillId: 3, minProficiencyLevel: 'EXPERT' }],
        autoAssignDelayMinutes: 2
      },
      adminUser
    );

    // Check #1 (attempt 0 -> backfire #1)
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), target.id]);
    const poke1 = await runTimers();
    expect(poke1.summary.deferred).toBe(1);
    expect(poke1.results[0]).toMatchObject({
      taskId: target.id,
      outcome: 'DEFERRED',
      attempt: 1,
      backfireCount: 1
    });

    let t = await taskRepository.getTaskById(target.id);
    expect(t.status).toBe('PENDING');
    expect(t.auto_assign_attempts).toBe(1);
    expect(t.auto_assign_paused).toBe(0);
    expect(t.auto_assign_last_reason).toContain('overloaded');

    // Check #2 (attempt 1 -> backfire #2)
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), target.id]);
    const poke2 = await runTimers();
    expect(poke2.summary.deferred).toBe(1);
    expect(poke2.results[0]).toMatchObject({
      taskId: target.id,
      outcome: 'DEFERRED',
      attempt: 2,
      backfireCount: 2
    });

    t = await taskRepository.getTaskById(target.id);
    expect(t.status).toBe('PENDING');
    expect(t.auto_assign_attempts).toBe(2);

    // Check #3 (after 2 backfires -> MUST assign eligible candidate even though overloaded)
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), target.id]);
    const poke3 = await runTimers();
    expect(poke3.summary.assigned).toBe(1);
    expect(poke3.results[0]).toMatchObject({
      taskId: target.id,
      outcome: 'ASSIGNED',
      attempt: 3,
      employeeId: 5
    });

    t = await taskRepository.getTaskById(target.id);
    expect(t.status).toBe('ASSIGNED');
    expect(t.assigned_employee_id).toBe(5);
    expect(t.auto_assign_at).toBeNull();
    expect(t.auto_assign_attempts).toBe(0);

    const history = await taskRepository.getHistory(target.id);
    expect(history.filter((h) => h.action === 'AUTO_ASSIGN_DEFERRED')).toHaveLength(2);
    expect(history.some((h) => h.action === 'AUTO_ASSIGNED' && h.details.includes('final check after 2 backfires'))).toBe(true);
  });

  it('backfires twice then pauses for manual handling when zero eligible candidates exist', async () => {
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    // Project 2 requires membership; none of its members have Flutter (skill 3)
    const task = await taskService.createTask(
      {
        title: 'Impossible task',
        projectId: 2,
        priority: 'MEDIUM',
        estimatedHours: 4,
        deadline,
        requiredSkills: [{ skillId: 3, minProficiencyLevel: 'EXPERT' }],
        autoAssignDelayMinutes: 2
      },
      adminUser
    );

    // Check #1 -> backfire #1
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);
    const poke1 = await runTimers();
    expect(poke1.results[0].outcome).toBe('DEFERRED');

    // Check #2 -> backfire #2
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);
    const poke2 = await runTimers();
    expect(poke2.results[0].outcome).toBe('DEFERRED');

    // Check #3 -> paused for manual handling
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);
    const poke3 = await runTimers();
    expect(poke3.summary.paused).toBe(1);
    expect(poke3.results[0]).toMatchObject({
      taskId: task.id,
      outcome: 'PAUSED_FOR_MANUAL',
      attempt: 3
    });

    const updated = await taskRepository.getTaskById(task.id);
    expect(updated.status).toBe('PENDING');
    expect(updated.assigned_employee_id).toBeNull();
    expect(updated.auto_assign_at).toBeNull();
    expect(updated.auto_assign_paused).toBe(1);
    expect(updated.auto_assign_last_reason).toContain('no eligible candidates');

    // Later runs ignore paused tasks
    const poke4 = await runTimers();
    expect(poke4.processedCount).toBe(0);

    const history = await taskRepository.getHistory(task.id);
    expect(history.some((h) => h.action === 'AUTO_ASSIGN_PAUSED')).toBe(true);
  });

  it('allows scheduling and cancelling auto-assignment on a pending task', async () => {
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    const task = await taskService.createTask(
      {
        title: 'Unassigned task',
        projectId: 1,
        priority: 'MEDIUM',
        estimatedHours: 4,
        deadline,
        requiredSkills: []
      },
      adminUser
    );

    expect(task.auto_assign_at).toBeNull();
    const scheduled = await taskService.scheduleTaskAutoAssign(task.id, { delayMinutes: 15 }, adminUser);
    expect(scheduled.auto_assign_at).not.toBeNull();

    const cancelled = await taskService.cancelTaskAutoAssign(task.id, adminUser);
    expect(cancelled.auto_assign_at).toBeNull();
    expect(cancelled.auto_assign_paused).toBe(0);

    const history = await taskRepository.getHistory(task.id);
    expect(history.some((h) => h.action === 'AUTO_ASSIGN_CANCELLED')).toBe(true);
  });

  it('runs a due timer from the notification poll, with no external scheduler', async () => {
    const admin = await login(ACCOUNTS.admin);
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    const task = await taskService.createTask(
      {
        title: 'Poll-triggered task',
        projectId: 3,
        priority: 'HIGH',
        estimatedHours: 3,
        deadline,
        requiredSkills: [{ skillId: 9, minProficiencyLevel: 'ADVANCED' }],
        autoAssignDelayMinutes: 2
      },
      adminUser
    );
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);

    expect((await api(admin).get('/notifications')).statusCode).toBe(200);
    expect((await taskRepository.getTaskById(task.id)).status).toBe('ASSIGNED');
  });

  it('keeps the timer after a momentary database error and assigns on the next run', async () => {
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    const task = await taskService.createTask(
      {
        title: 'Survives a database blip',
        projectId: 3,
        priority: 'HIGH',
        estimatedHours: 3,
        deadline,
        requiredSkills: [{ skillId: 9, minProficiencyLevel: 'ADVANCED' }],
        autoAssignDelayMinutes: 2
      },
      adminUser
    );
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);

    // Fail the assignment write the way a lock would: not a business-rule error.
    await query("CREATE TRIGGER test_blip BEFORE INSERT ON task_assignments BEGIN SELECT RAISE(ABORT, 'database is locked'); END");
    try {
      expect((await runTimers()).processedCount).toBe(0);
    } finally {
      await query('DROP TRIGGER test_blip');
    }

    const kept = await taskRepository.getTaskById(task.id);
    expect(kept.auto_assign_paused).toBe(0);
    expect(kept.auto_assign_at).not.toBeNull();

    expect((await runTimers()).summary.assigned).toBe(1);
  });
});
