// Pull mode, as on Vercel: N8N_ROW_SYNC_URL is unset, n8n reads the outbox and acks.
import request from 'supertest';
import app from '../src/app.js';
import * as db from '../src/config/db.js';

const n8n = (req) => req.set('x-n8n-secret', process.env.N8N_WEBHOOK_SECRET);
const pull = () => n8n(request(app).get('/api/n8n/sync/pull?limit=50'));
const ack = (ids) => n8n(request(app).post('/api/n8n/sync/ack')).send({ ids });

beforeEach(async () => {
  await db.resetDatabase();
  await db.query('DELETE FROM sync_outbox');
});

it('leases a batch, hands it out again only after the lease ends, and removes acked ids', async () => {
  await db.query("UPDATE skills SET name = 'Pulled Skill' WHERE id = 1");

  const first = (await pull()).body.data;
  expect(first.events).toEqual([expect.objectContaining({ table: 'skills', action: 'update', id: '1', data: expect.objectContaining({ name: 'Pulled Skill' }) })]);
  // One batch in flight: while it is leased, even new changes wait.
  await db.query("UPDATE skills SET name = 'Second change' WHERE id = 2");
  expect((await pull()).body.data.ids).toEqual([]);
  await db.query('DELETE FROM sync_outbox WHERE id NOT IN (' + first.ids.join(',') + ')');
  // No ack before the lease ends (n8n failed mid-write): the same batch comes back.
  await db.query("UPDATE sync_outbox SET next_attempt_at = DATETIME('now', '-1 second')");
  expect((await pull()).body.data.ids).toEqual(first.ids);

  expect((await ack(first.ids)).body.data.removed).toBe(first.ids.length);
  expect((await db.query('SELECT COUNT(*) AS n FROM sync_outbox'))[0].n).toBe(0);
});

it('never sends private columns', async () => {
  await db.query("UPDATE users SET email = email WHERE id = 3");
  const { events } = (await pull()).body.data;
  expect(events.length).toBeGreaterThan(0);
  expect(events.every((e) => !('password_hash' in (e.data || {})))).toBe(true);
});

it('refuses a malformed ack and calls without the secret', async () => {
  expect((await ack('1,2')).status).toBe(400);
  expect((await ack([0])).status).toBe(400);
  expect((await request(app).get('/api/n8n/sync/pull')).status).toBe(401);
});
