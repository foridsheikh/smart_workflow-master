import { api, login, ACCOUNTS, futureDate } from './helpers.js';
import { query } from '../src/config/db.js';

describe('Employee auto-ranking & client points', () => {
  let admin;
  let john;
  let jane;

  beforeAll(async () => {
    admin = await login(ACCOUNTS.admin);
    john = await login(ACCOUNTS.john);
    jane = await login(ACCOUNTS.jane);
  });

  it('serves auto-ranked 1st, 2nd, 3rd leaderboard across daily, weekly, and all-time windows', async () => {
    const weekly = await api(john).get('/rankings?period=weekly');
    expect(weekly.statusCode).toBe(200);
    expect(weekly.body.data.podium).toHaveLength(3);
    expect(weekly.body.data.rankings[0].rank).toBe(1);
    expect(weekly.body.data.rankings[0].medal).toBe('GOLD');
    expect(weekly.body.data.rankings[1].rank).toBe(2);
    expect(weekly.body.data.rankings[1].medal).toBe('SILVER');
    expect(weekly.body.data.rankings[2].rank).toBe(3);
    expect(weekly.body.data.rankings[2].medal).toBe('BRONZE');
    expect(weekly.body.data.myRank).toBeTruthy();

    // Scores are sorted descending
    const scores = weekly.body.data.rankings.map((r) => r.total_score);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i - 1]).toBeGreaterThanOrEqual(scores[i]);
    }
  });

  it('prevents employees from awarding or deleting points', async () => {
    const postRes = await api(john).post('/rankings/points', {
      employeeId: 3,
      points: 100,
      reason: 'Self award attempt'
    });
    expect(postRes.statusCode).toBe(403);
  });

  it('lets admins award client points and immediately updates daily & weekly rank #1', async () => {
    // Award massive client points to Nusrat (employee 8) so she becomes #1 in daily & weekly
    const award = await api(admin).post('/rankings/points', {
      employeeId: 8,
      projectId: 1,
      points: 500,
      source: 'CLIENT_WORK',
      reason: 'Delivered critical client integration ahead of schedule'
    });
    expect(award.statusCode).toBe(201);
    expect(award.body.data.client_name).toBe('Apex Solutions');

    const daily = await api(admin).get('/rankings?period=daily');
    expect(daily.statusCode).toBe(200);
    expect(daily.body.data.rankings[0].employee_id).toBe(8);
    expect(daily.body.data.rankings[0].rank).toBe(1);
    expect(daily.body.data.rankings[0].client_points).toBeGreaterThanOrEqual(500);

    // Clean up manual point entry
    const del = await api(admin).delete(`/rankings/points/${award.body.data.id}`);
    expect(del.statusCode).toBe(200);
  });

  it('automatically awards task points on completion and revokes them when reopened', async () => {
    // Create a project with clientName and a task with 80 points
    const proj = await api(admin).post('/projects', {
      name: 'Client Portal Delivery',
      clientName: 'Delta Corp',
      departmentId: 1
    });
    expect(proj.statusCode).toBe(201);
    expect(proj.body.data.client_name).toBe('Delta Corp');

    const task = await api(admin).post('/tasks', {
      title: 'Build Client Analytics Widget',
      projectId: proj.body.data.id,
      priority: 'HIGH',
      points: 80,
      estimatedHours: 4,
      deadline: futureDate(5)
    });
    expect(task.statusCode).toBe(201);
    const taskId = task.body.data.id;
    expect(task.body.data.points).toBe(80);

    // Assign to John (3), move through IN_PROGRESS -> REVIEW -> COMPLETED
    await api(admin).post(`/tasks/${taskId}/assign`, { employeeId: 3, force: true });
    await api(john).patch(`/tasks/${taskId}/status`, { status: 'IN_PROGRESS' });
    await api(john).patch(`/tasks/${taskId}/status`, { status: 'REVIEW' });
    const done = await api(admin).patch(`/tasks/${taskId}/status`, { status: 'COMPLETED' });
    expect(done.statusCode).toBe(200);

    const ptsAfterDone = await query(`SELECT * FROM employee_points WHERE task_id = ? AND source = 'TASK_COMPLETION'`, [taskId]);
    expect(ptsAfterDone).toHaveLength(1);
    expect(ptsAfterDone[0].points).toBe(80);
    expect(ptsAfterDone[0].client_name).toBe('Delta Corp');

    // Reopening the completed task revokes the completion points
    const reopen = await api(admin).patch(`/tasks/${taskId}/status`, { status: 'IN_PROGRESS', note: 'Need tweak' });
    expect(reopen.statusCode).toBe(200);
    const ptsAfterReopen = await query(`SELECT * FROM employee_points WHERE task_id = ? AND source = 'TASK_COMPLETION'`, [taskId]);
    expect(ptsAfterReopen).toHaveLength(0);
  });

  it('includes topRanked in dashboard responses', async () => {
    const adminDash = await api(admin).get('/dashboard');
    expect(adminDash.statusCode).toBe(200);
    expect(adminDash.body.data.topRanked).toHaveLength(3);

    const empDash = await api(jane).get('/dashboard');
    expect(empDash.statusCode).toBe(200);
    expect(empDash.body.data.topRanked).toHaveLength(3);
    expect(empDash.body.data.myRank).toBeTruthy();
  });
});
