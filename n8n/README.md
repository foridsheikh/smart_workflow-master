# n8n Setup (timers and e-mail)

The database is **Turso** (hosted libSQL) and the only store of app data. n8n holds no copy of it: it only runs two small workflows that call the backend (`x-n8n-secret` header).

| Workflow | File | What it does |
| --- | --- | --- |
| Auto-Assign | [smart-workflow-auto-assign.workflow.json](smart-workflow-auto-assign.workflow.json) | Every 2 minutes processes due tasks; waits for each timer's exact second (`GET /api/n8n/auto-assign/upcoming`). |
| E-mail Flush | [smart-workflow-email-flush.workflow.json](smart-workflow-email-flush.workflow.json) | Every 60 s `POST /api/n8n/email/flush`: sends retries and anything a request ran out of time for (Vercel has no background timer). |

Mail normally leaves right after the request that queued it; the flush is a safety net.

## Setup

1. Import both workflows.
2. Check every HTTP Request node uses the `Smart Workflow Secret Header` credential (header `x-n8n-secret`, same value as `N8N_WEBHOOK_SECRET`).
3. Set `backendUrl` in each `Config: Backend URL` / URL field. It must be reachable from n8n (not `localhost`).
4. Activate both.

## Environment variables

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | From the Turso dashboard (required on Vercel) |
| `JWT_SECRET` | 32+ random characters |
| `N8N_WEBHOOK_SECRET` | Same value as the n8n header credential (header only, never `?secret=`) |

## Limits

- Attachment and avatar **files** live in `/tmp` on Vercel and are lost on redeploys; use object storage (e.g. Vercel Blob) for files.
