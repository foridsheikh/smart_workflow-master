import request from 'supertest';
import { query, resetDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import * as taskRepository from '../src/repositories/taskRepository.js';
import * as taskService from '../src/services/taskService.js';
import { toSqlDateTime } from '../src/utils/dates.js';
import { ACCOUNTS, api, app, login } from './helpers.js';

describe('n8n Deferred Auto-Assignment & Backfire Policy', () => {
  beforeEach(() => {
    resetDatabase();
  });

  const adminUser = { id: 2, fullName: 'System Administrator', isAdmin: true };
  const pastTime = () => toSqlDateTime(new Date(Date.now() - 5000));
  const pokeN8n = () => request(app).post('/api/n8n/auto-assign').set('x-n8n-secret', env.N8N_WEBHOOK_SECRET);

  it('requires valid x-n8n-secret or admin JWT on /api/n8n routes', async () => {
    const noAuth = await request(app).post('/api/n8n/auto-assign');
    expect(noAuth.statusCode).toBe(401);

    const badSecret = await request(app).post('/api/n8n/auto-assign').set('x-n8n-secret', 'wrong-secret');
    expect(badSecret.statusCode).toBe(401);

    const john = await login(ACCOUNTS.john);
    const empAttempt = await api(john).post('/n8n/auto-assign');
    expect(empAttempt.statusCode).toBe(403);

    const okSecret = await pokeN8n();
    expect(okSecret.statusCode).toBe(200);
    expect(okSecret.body.success).toBe(true);
    expect(okSecret.body.data.processedCount).toBe(0);

    const statusRes = await request(app).get('/api/n8n/auto-assign/status').set('x-n8n-secret', env.N8N_WEBHOOK_SECRET);
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body.data.policy).toMatchObject({
      defaultDelayMinutes: 2,
      backfireDelayMinutes: 5,
      maxBackfires: 2,
      minIdealScore: 70
    });
  });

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

    // Poking n8n before the 2 minutes expire must NOT assign it yet
    const earlyPoke = await pokeN8n();
    expect(earlyPoke.statusCode).toBe(200);
    expect(earlyPoke.body.data.processedCount).toBe(0);

    const stillPending = await taskRepository.getTaskById(taskId);
    expect(stillPending.status).toBe('PENDING');
  });

  it('assigns immediately on first n8n poke when an ideal match is available', async () => {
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

    const poke = await pokeN8n();
    expect(poke.statusCode).toBe(200);
    expect(poke.body.data.summary.assigned).toBe(1);
    expect(poke.body.data.results[0]).toMatchObject({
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
    const poke1 = await pokeN8n();
    expect(poke1.body.data.summary.deferred).toBe(1);
    expect(poke1.body.data.results[0]).toMatchObject({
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
    const poke2 = await pokeN8n();
    expect(poke2.body.data.summary.deferred).toBe(1);
    expect(poke2.body.data.results[0]).toMatchObject({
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
    const poke3 = await pokeN8n();
    expect(poke3.body.data.summary.assigned).toBe(1);
    expect(poke3.body.data.results[0]).toMatchObject({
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
    const poke1 = await pokeN8n();
    expect(poke1.body.data.results[0].outcome).toBe('DEFERRED');

    // Check #2 -> backfire #2
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);
    const poke2 = await pokeN8n();
    expect(poke2.body.data.results[0].outcome).toBe('DEFERRED');

    // Check #3 -> paused for manual handling
    await query('UPDATE tasks SET auto_assign_at = ? WHERE id = ?', [pastTime(), task.id]);
    const poke3 = await pokeN8n();
    expect(poke3.body.data.summary.paused).toBe(1);
    expect(poke3.body.data.results[0]).toMatchObject({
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

    // Subsequent n8n pokes ignore paused tasks
    const poke4 = await pokeN8n();
    expect(poke4.body.data.processedCount).toBe(0);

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

  it('supports granular n8n due/assign/defer/pause endpoints for visual n8n branching', async () => {
    const deadline = toSqlDateTime(new Date(Date.now() + 7 * 86400000));
    const task = await taskService.createTask(
      {
        title: 'Granular n8n branch test',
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

    const dueRes = await request(app).get('/api/n8n/auto-assign/due').set('x-n8n-secret', env.N8N_WEBHOOK_SECRET);
    expect(dueRes.statusCode).toBe(200);
    expect(dueRes.body.data.dueCount).toBe(1);
    expect(dueRes.body.data.items[0]).toMatchObject({
      taskId: task.id,
      isIdealMatch: true,
      canBackfire: true
    });

    const deferRes = await request(app)
      .post(`/api/n8n/tasks/${task.id}/defer`)
      .set('x-n8n-secret', env.N8N_WEBHOOK_SECRET)
      .send({ reason: 'Waiting for candidate capacity' });
    expect(deferRes.statusCode).toBe(200);
    expect(deferRes.body.data.backfireCount).toBe(1);

    const assignRes = await request(app)
      .post(`/api/n8n/tasks/${task.id}/assign`)
      .set('x-n8n-secret', env.N8N_WEBHOOK_SECRET)
      .send({ employeeId: dueRes.body.data.items[0].bestCandidate.employeeId });
    expect(assignRes.statusCode).toBe(200);
    expect(assignRes.body.data.outcome).toBe('ASSIGNED');
  });
});
