import { jest } from '@jest/globals';

process.env.N8N_ROW_SYNC_URL = 'http://n8n.test/webhook/sw-db/row';

// Every POST to n8n is recorded; `n8nDown` makes it fail like an outage.
const batches = [];
let n8nDown = false;
global.fetch = jest.fn(async (url, options) => {
  if (n8nDown) return { ok: false, status: 503 };
  batches.push(JSON.parse(options.body).events);
  return { ok: true, status: 200 };
});

const { default: request } = await import('supertest');
const { default: app } = await import('../src/app.js');
const db = await import('../src/config/db.js');
const { TABLES, PRIVATE_TABLES } = await import('../src/config/syncTables.js');

const syncRow = (body) =>
  request(app).post('/api/n8n/sync-row').set('x-n8n-secret', process.env.N8N_WEBHOOK_SECRET).send(body);

/** Waits for the background flush and returns every event sent since the last call. */
const sent = async () => {
  await db.syncIdle();
  return batches.splice(0).flat();
};
const outbox = () => db.query('SELECT * FROM sync_outbox');

beforeEach(async () => {
  n8nDown = false;
  await db.resetDatabase();
  await db.flushSync(); // the seed rows
  await sent();
});

it('syncs every table except the private ones', async () => {
  const names = (await db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).map((t) => t.name);
  expect([...Object.keys(TABLES), ...PRIVATE_TABLES].sort()).toEqual(names.sort());
});

it('sends one batch per request with one event per changed row, including cascades', async () => {
  const { insertId } = await db.query('INSERT INTO departments (name) VALUES (?)', ['Sync']);
  expect(await sent()).toEqual([expect.objectContaining({ table: 'departments', action: 'create', id: String(insertId) })]);

  fetch.mockClear();
  await db.query('DELETE FROM tasks WHERE id = 1');
  const events = await sent();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(events).toContainEqual({ table: 'tasks', action: 'delete', id: '1', data: null });
  expect(events.some((e) => e.table === 'task_skills' && e.action === 'delete')).toBe(true);
  expect(await outbox()).toEqual([]);
});

it('collapses several writes to one row into a single event with the final values', async () => {
  await db.withTransaction(async (tx) => {
    await tx.query("UPDATE skills SET name = 'first' WHERE id = 1");
    await tx.query("UPDATE skills SET name = 'final' WHERE id = 1");
  });
  expect(await sent()).toEqual([expect.objectContaining({ table: 'skills', id: '1', data: expect.objectContaining({ name: 'final' }) })]);
});

it('sends nothing for a rolled back transaction', async () => {
  await expect(
    db.withTransaction(async (tx) => {
      await tx.query('INSERT INTO departments (name) VALUES (?)', ['Nope']);
      throw new Error('boom');
    })
  ).rejects.toThrow('boom');
  expect(await sent()).toEqual([]);
  expect(await outbox()).toEqual([]);
});

it('keeps changes while n8n is down and sends them once it is back', async () => {
  n8nDown = true;
  await db.query('INSERT INTO departments (name) VALUES (?)', ['Offline']);
  await db.syncIdle();
  const [kept] = await outbox();
  expect(kept).toMatchObject({ tbl: 'departments', op: 'create', attempts: 1 });
  expect(kept.next_attempt_at).not.toBeNull();

  n8nDown = false;
  await db.query('UPDATE sync_outbox SET next_attempt_at = NULL'); // the retry delay has passed
  expect(await sent()).toEqual([expect.objectContaining({ table: 'departments', data: expect.objectContaining({ name: 'Offline' }) })]);
  expect(await outbox()).toEqual([]);
});

it('never sends private tables or columns', async () => {
  await db.query("UPDATE users SET role = 'ADMIN', password_hash = 'x' WHERE id = 3");
  await db.query("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (3, 'h', DATETIME('now', '+1 hour'))");
  const events = await sent();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ table: 'users', id: '3' });
  expect(events[0].data).not.toHaveProperty('password_hash');
  expect(events[0].data).not.toHaveProperty('role');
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
  expect(await sent()).toEqual([]);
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

it('ignores role and password changes from n8n and refuses new users', async () => {
  const before = await db.queryOne('SELECT role, password_hash FROM users WHERE id = 3');
  const res = await syncRow({ table: 'users', action: 'update', id: '3', data: { role: 'SUPER_ADMIN', password_hash: 'hacked', is_active: 1 } });
  expect(res.status).toBe(200);
  expect(res.body.data.data).not.toHaveProperty('password_hash');
  expect(await db.queryOne('SELECT role, password_hash FROM users WHERE id = 3')).toEqual(before);

  const created = await syncRow({ table: 'users', action: 'create', data: { email: 'x@y.z', password_hash: 'secret123' } });
  expect(created.status).toBe(400);
});

it('restores a row in n8n when the database refuses its deletion', async () => {
  const res = await syncRow({ table: 'users', action: 'delete', id: '1' });
  expect(res.status).toBe(400);
  expect(await sent()).toEqual([expect.objectContaining({ table: 'users', action: 'update', id: '1' })]);
});

it('rejects unknown or private tables and bad ids', async () => {
  expect((await syncRow({ table: 'nope', action: 'delete', id: '1' })).status).toBe(400);
  expect((await syncRow({ table: 'password_resets', action: 'delete', id: '1' })).status).toBe(400);
  expect((await syncRow({ table: 'tasks', action: 'delete', id: 'abc' })).status).toBe(400);
});

it('refuses the n8n secret in the query string', async () => {
  const res = await request(app).post(`/api/n8n/flush?secret=${process.env.N8N_WEBHOOK_SECRET}`);
  expect(res.status).toBe(401);
});

it('pushes every synced row on request', async () => {
  const { queued, pending } = await db.pushAllRows();
  const events = await sent();
  expect(pending).toBe(0);
  expect(events.length).toBe(queued);
  expect(events.every((e) => Object.hasOwn(TABLES, e.table) && e.action === 'update')).toBe(true);
  expect(events.filter((e) => e.table === 'users').every((e) => !('password_hash' in e.data))).toBe(true);
});

describe('pull mode (n8n reads the outbox)', () => {
  const n8n = (req) => req.set('x-n8n-secret', process.env.N8N_WEBHOOK_SECRET);
  const pull = () => n8n(request(app).get('/api/n8n/sync/pull?limit=50'));
  const ack = (ids) => n8n(request(app).post('/api/n8n/sync/ack')).send({ ids });

  it('hands out a batch, keeps it until acked, then removes only the acked ids', async () => {
    n8nDown = true; // the push fails, so the change stays in the outbox
    await db.query("UPDATE skills SET name = 'Pulled Skill' WHERE id = 1");
    await db.flushSync();

    const first = (await pull()).body.data;
    expect(first.events).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'skills', id: '1', data: expect.objectContaining({ name: 'Pulled Skill' }) })]));
    // No ack yet (e.g. n8n failed mid-write): the same batch comes back.
    expect((await pull()).body.data.ids).toEqual(first.ids);

    expect((await ack(first.ids)).body.data.removed).toBe(first.ids.length);
    expect((await pull()).body.data.ids).not.toEqual(expect.arrayContaining(first.ids));
  });

  it('refuses a malformed ack and calls without the secret', async () => {
    expect((await ack('1,2')).status).toBe(400);
    expect((await ack([0])).status).toBe(400);
    expect((await request(app).get('/api/n8n/sync/pull')).status).toBe(401);
  });
});
