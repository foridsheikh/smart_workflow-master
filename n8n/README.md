# n8n Row Sync & Auto-Assign Setup

The database is **Turso** (hosted libSQL). n8n Data Tables are a two-way **mirror** for automations, never the primary store.

| Direction | How | Delay |
| --- | --- | --- |
| Backend → n8n | Triggers write each changed row to `sync_outbox` in the same transaction. After the response the backend sends `POST /webhook/sw-db/row` `{ events: [...] }` (up to 200 rows per request). | about 1 s |
| n8n → Backend | Every 15 s the workflow compares the tables with `sw_sync_ledger` and calls `POST /api/n8n/sync-row` for each edited row | up to 15 s |

n8n has no Data Table trigger, so edits made inside n8n are found by polling.

**No change is lost:** if n8n is down or answers with an error, the rows stay in `sync_outbox` and are retried (5 s, 20 s, 45 s … up to every 5 min). The webhook answers only after every write has finished, so a failed write is retried too.

## Tables

One Data Table per synced table, named `sw_<table>`: departments, users, employees, skills, employee_skills, projects, project_members, tasks, task_skills, task_assignments, work_logs, task_history, comments, attachments, notifications, employee_points. Plus `sw_sync_ledger` (do not edit it).

**Never synced:** `password_resets`, `email_settings`, `email_outbox` (holds reset links), and the `users` columns `password_hash` and `role`. n8n cannot create users or change their role or password.

## Setup checklist

1. [ ] `cd backend && npm run db:import` copies `backend/data/smart_workflow.db` into Turso and checks every table's row count.
2. [ ] Import [smart-workflow-db-server.workflow.json](smart-workflow-db-server.workflow.json). Check that the webhook and HTTP Request nodes use the `Smart Workflow Secret Header` credential (header `x-n8n-secret`).
3. [ ] If the `sw_users` table exists from the old design, delete its `password_hash` and `role` columns in n8n.
4. [ ] Run the **`Setup: create tables`** trigger once (existing tables are kept).
5. [ ] Set `backendUrl` in **`Config: Backend URL`**. It must be reachable from n8n (not `localhost`).
6. [ ] Deactivate the old database-server workflow, then activate this one.
7. [ ] Set the environment variables below, deploy, then run `npm run n8n:push` once to fill the tables.
8. [ ] Optional safety net: a schedule (n8n or Vercel Cron) calling `POST /api/n8n/flush` with the secret header every minute sends anything still waiting.

## Environment variables

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | From the Turso dashboard (required on Vercel) |
| `JWT_SECRET` | 32+ random characters |
| `N8N_WEBHOOK_SECRET` | Same value as the n8n header credential (header only, never `?secret=`) |
| `N8N_ROW_SYNC_URL` | `https://<your-n8n>/webhook/sw-db/row` |

If `N8N_ROW_SYNC_URL` is unset but `N8N_DB_URL` ends in `/sw-db/state`, the row URL is derived from it.

## Editing rows in n8n

- **Add:** leave `row_id` empty; it is filled in after the next poll. Users cannot be added from n8n.
- **Edit / delete:** just do it. `row_id` is `5`, or `3:7` for two-column keys.
- A change the database refuses (bad value, missing reference) is retried on every poll and listed under **Rejected by backend** when run manually. A refused delete is restored.
- More than 50 rows vanishing from one table stops the sync with an error, so an emptied table cannot wipe the database.

## Limits

- Attachment and avatar **files** are not synced, only their rows. On Vercel they live in `/tmp` and are lost on redeploys; use object storage (e.g. Vercel Blob) for files.
- After a schema change run `node n8n/build-workflow.mjs`, re-import, and add the new columns to the Data Tables.

## Auto-assign

[smart-workflow-auto-assign.workflow.json](smart-workflow-auto-assign.workflow.json) is unchanged: every 2 minutes it processes due tasks. Set `backendUrl` in its **`Config: Backend URL`** node.
