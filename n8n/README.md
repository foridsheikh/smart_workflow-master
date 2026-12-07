# n8n Row Sync & Auto-Assign Setup

SQLite and n8n Data Tables are kept in step **one row at a time**. No database file is sent anywhere.

| Direction | How | Delay |
| --- | --- | --- |
| Backend → n8n | `POST /webhook/sw-db/row` `{ table, action, id, data }`, sent after the API response | under a second |
| n8n → Backend | Workflow compares the tables with `sw_sync_ledger` and calls `POST /api/n8n/sync-row` | up to 1 minute |
| Vercel cold start | `GET /webhook/sw-db/rows` loads all rows into memory | first request, then every 15 s of use |

n8n has no Data Table trigger, so edits made inside n8n are found by polling.

## Tables

One Data Table per schema table, named `sw_<table>`: departments, users, employees, skills, employee_skills, projects, project_members, tasks, task_skills, task_assignments, work_logs, task_history, comments, attachments, notifications, employee_points, email_settings, email_outbox, password_resets. Plus `sw_sync_ledger` (do not edit it).

## Setup checklist

Do the steps in order. Steps 1 and 7 apply only when moving from the old snapshot design.

1. [ ] With the **old** workflow still active: `cd backend && npm run n8n:import-snapshot` (copies the current data into `backend/data/`).
2. [ ] Import [smart-workflow-db-server.workflow.json](smart-workflow-db-server.workflow.json). Check that the webhook and HTTP Request nodes use the `Smart Workflow Secret Header` credential (header `x-n8n-secret`).
3. [ ] Run the **`Setup: create tables`** trigger once. It creates all 20 Data Tables.
4. [ ] Set `backendUrl` in **`Config: Backend URL`**. It must be reachable from n8n (not `localhost`).
5. [ ] Deactivate the old database-server workflow, then activate this one.
6. [ ] Set `N8N_ROW_SYNC_URL=https://19874.run.itnut.net/webhook/sw-db/row` and run `npm run n8n:push` to fill the tables.
7. [ ] Deactivate **`Smart Workflow — Domain Tables Sync`** (replaced by this).
8. [ ] Deploy the backend.

## Environment variables

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `JWT_SECRET` | 32+ character secret |
| `N8N_WEBHOOK_SECRET` | Same value as the n8n header credential |
| `N8N_ROW_SYNC_URL` | `https://19874.run.itnut.net/webhook/sw-db/row` |
| `N8N_REFRESH_SECONDS` | Optional, Vercel only (default 15) |

If `N8N_ROW_SYNC_URL` is unset but `N8N_DB_URL` ends in `/sw-db/state`, the row URL is derived from it.

## Editing rows in n8n

- **Add:** leave `row_id` empty; it is filled in after the next poll. For `users`, a plain password typed into `password_hash` is hashed.
- **Edit / delete:** just do it. `row_id` is `5`, or `3:7` for two-column keys.
- A change the database refuses (bad value, missing reference) is retried every minute and listed under **Rejected by backend** when run manually. A refused delete is restored.
- More than 50 rows vanishing from one table stops the sync with an error, so an emptied table cannot wipe SQLite.

## Limits

- If n8n is unreachable for a send (3 attempts), that change is only logged. `npm run n8n:push` re-sends all rows; it does not remove rows deleted meanwhile.
- Vercel runs several instances: another instance can be up to 15 s behind, and simultaneous inserts can pick the same id. For strict consistency run one long-lived backend.
- Attachment and avatar **files** are not synced, only their rows.
- After a schema change run `node n8n/build-workflow.mjs`, re-import, and add the new columns to the Data Tables.

## Auto-assign

[smart-workflow-auto-assign.workflow.json](smart-workflow-auto-assign.workflow.json) is unchanged: every 2 minutes it processes due tasks. Set `backendUrl` in its **`Config: Backend URL`** node.
