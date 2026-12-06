# n8n Server, Database & Auto-Assign Setup

Smart Workflow runs seamlessly on **Vercel Serverless** using **n8n Data Tables + Webhooks** on your remote n8n instance (`https://19874.run.itnut.net/`) as the persistent database and background scheduler.

## Live n8n Architecture (Already Deployed)

1. **n8n Data Tables (5 Tables):**
   - `SW Database Store` (`5UWWQknCNvcbhadD`): Authoritative compressed SQLite binary state + SHA-256 checksum + schema version.
   - `SW Employees` (`rcvBw0j8OOWSoPw0`): Live mirror of employees.
   - `SW Projects` (`vLn99leMzq29KtFu`): Live mirror of projects.
   - `SW Tasks` (`SWhgJNUSs7kcxFzE`): Live mirror of tasks & auto-assign timers/backfires.
   - `SW Employee Points` (`kk6RpKpbdM9XsmRP`): Live mirror of ranking/client points.

2. **n8n Workflows:**
   - **`Smart Workflow — Database Server (Pull & Push API)`** (`xFagSruWOwKfJoUo`, [smart-workflow-db-server.workflow.json](smart-workflow-db-server.workflow.json)):
     - `GET /webhook/sw-db/state` — pulls latest DB state (returns `{ unchanged: true }` if checksum matches).
     - `POST /webhook/sw-db/state` — validates and upserts compressed DB state on every write.
   - **`Smart Workflow — Domain Tables Sync`** (`bc1k0VLRvANVGqy3`, [smart-workflow-domain-sync.workflow.json](smart-workflow-domain-sync.workflow.json)):
     - `POST /webhook/sw-db/sync-tables` — asynchronously mirrors `employees`, `projects`, `tasks`, and `points` into n8n Data Tables.
   - **`Smart Workflow — Auto-Assign & 2-Backfire Router`** (`Cw7ceu0RNJQ9UvZj`, [smart-workflow-auto-assign.workflow.json](smart-workflow-auto-assign.workflow.json)):
     - Schedule Trigger (**Every 2 Minutes**) + Webhook (`POST /webhook/smart-workflow-auto-assign`) evaluating due tasks with **2-backfire (+5m)** and **3rd-attempt assign/pause** branching.

## Vercel Environment Variables

Set these in **Vercel Project → Settings → Environment Variables** before deploying:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `JWT_SECRET` | Strong 32+ character secret |
| `N8N_WEBHOOK_SECRET` | Same secret as n8n's `Smart Workflow Secret Header` credential (`x-n8n-secret`) |
| `N8N_DB_URL` | `https://19874.run.itnut.net/webhook/sw-db/state` |
| `N8N_SYNC_TABLES_URL` | `https://19874.run.itnut.net/webhook/sw-db/sync-tables` |

After deploying to Vercel (e.g. `https://your-app.vercel.app`), open **`Smart Workflow — Auto-Assign & 2-Backfire Router`** in n8n and set `backendUrl` in the **`Config: Backend URL`** node to `https://your-app.vercel.app`.
