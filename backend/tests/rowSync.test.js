import { jest } from '@jest/globals';

process.env.N8N_ROW_SYNC_URL = 'http://n8n.test/webhook/sw-db/row';

const sent = [];
global.fetch = jest.fn(async (url, options) => {
  sent.push(JSON.parse(options.body));
  return { ok: true };
});

const { default: request } = await import('supertest');
const { default: app } = await import('../src/app.js');
const db = await import('../src/config/db.js');
const { TABLES, syncIdle, loadTables, allRowEvents } = await import('../src/config/rowSync.js');

const syncRow = (body) =>
  request(app).post('/api/n8n/sync-row').set('x-n8n-secret', 'smart_workflow_n8n_secret').send(body);

const flush = async () => {
  await syncIdle();
  return sent.splice(0);
};

beforeEach(async () => {
  db.resetDatabase();
  await flush();
});

it('covers every table in the schema', () => {
  const names = db.db
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")[0]
    .values.map(([n]) => n);
  expect(Object.keys(TABLES).sort()).toEqual(names.sort());
});

it('sends one event per changed row, including cascades', async () => {
  const { insertId } = await db.query('INSERT INTO departments (name) VALUES (?)', ['Sync']);
  expect(await flush()).toEqual([
    expect.objectContaining({ table: 'departments', action: 'create', id: String(insertId) })
  ]);

  await db.query('DELETE FROM tasks WHERE id = 1');
  const events = await flush();
  expect(events).toContainEqual({ table: 'tasks', action: 'delete', id: '1', data: null });
  expect(events.some((e) => e.table === 'task_skills' && e.action === 'delete')).toBe(true);
});

it('sends nothing for a rolled back transaction', async () => {
  await expect(
    db.withTransaction(async (tx) => {
      await tx.query('INSERT INTO departments (name) VALUES (?)', ['Nope']);
      throw new Error('boom');
    })
  ).rejects.toThrow('boom');
  expect(await flush()).toEqual([]);
});

it('creates, updates and deletes a row coming from n8n without echoing it', async () => {
  const created = await syncRow({ table: 'skills', action: 'create', data: { name: 'n8n skill', category: null } });
  expect(created.status).toBe(200);
  const { id } = created.body.data;
  expect(created.body.data.data.category).toBe('General');

  const updated = await syncRow({ table: 'skills', action: 'update', id, data: { name: 'renamed', description: null } });
  expect(updated.body.data.data.name).toBe('renamed');

  expect((await syncRow({ table: 'skills', action: 'delete', id })).status).toBe(200);
  expect(await db.queryOne('SELECT * FROM skills WHERE id = ?', [id])).toBeNull();
  expect(await flush()).toEqual([]);
});

it('handles composite keys and ignores generated columns', async () => {
  const skill = await db.queryOne('SELECT * FROM employee_skills LIMIT 1');
  const id = `${skill.employee_id}:${skill.skill_id}`;
  const res = await syncRow({
    table: 'employee_skills',
    action: 'update',
    id,
    data: { ...skill, proficiency_level: 'EXPERT', numeric_score: 1 }
  });
  expect(res.body.data.data.numeric_score).toBe(100);
});

it('hashes a plain password for a user added in n8n', async () => {
  const res = await syncRow({ table: 'users', action: 'create', data: { email: 'x@y.z', password_hash: 'secret123' } });
  expect(res.body.data.data.password_hash).toMatch(/^\$2/);
});

it('restores a row in n8n when SQLite refuses its deletion', async () => {
  const res = await syncRow({ table: 'users', action: 'delete', id: '1' });
  expect(res.status).toBe(400);
  expect(await flush()).toEqual([expect.objectContaining({ table: 'users', action: 'update', id: '1' })]);
});

it('rejects unknown tables and bad ids', async () => {
  expect((await syncRow({ table: 'nope', action: 'delete', id: '1' })).status).toBe(400);
  expect((await syncRow({ table: 'tasks', action: 'delete', id: 'abc' })).status).toBe(400);
});

it('rebuilds an identical database from the n8n rows', () => {
  const snapshot = allRowEvents(db.db);
  const tables = {};
  for (const { table, id, data } of snapshot) (tables[table] ||= []).push({ ...data, row_id: id });
  loadTables(db.db, tables);
  expect(allRowEvents(db.db)).toEqual(snapshot);
});
