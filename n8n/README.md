# n8n External Auto-Assign Scheduler

Smart Workflow no longer auto-assigns tasks instantaneously or via an in-memory `setInterval`. Instead, tasks are queued with a scheduled time (`auto_assign_at`, defaulting to **2 minutes**), and **n8n** periodically pokes the backend to evaluate due tasks with visible conditional branching on the n8n canvas.

## How the Visual n8n Workflow Works

1. **Triggers:**
   - **Every 2 Minutes** (`Schedule Trigger`) — automatically polls for due tasks.
   - **Manual / External Webhook Trigger** (`Webhook` POST `/webhook/smart-workflow-auto-assign`) — allows on-demand triggering.
2. **Fetch Due Tasks & Candidates** (`GET /api/n8n/auto-assign/due`):
   - Fetches every `PENDING` task whose `auto_assign_at <= NOW` and `auto_assign_paused = 0`, along with `bestCandidate`, `isIdealMatch`, `canBackfire`, and `eligibleCount`.
3. **Branching Conditions in n8n:**
   - **Any Due Tasks?** (`dueCount > 0`) → if false, stops cleanly at `Idle`.
   - **Split Due Tasks** → iterates over each due task (`data.items`).
   - **Ideal Match Available?** (`isIdealMatch === true`, i.e., eligible, `workloadPercentage < 100`, `totalScore >= 70`):
     - **True** → `POST /api/n8n/tasks/:id/assign` (**Assign Ideal Candidate**)
     - **False** → **Backfire Budget Remaining?** (`canBackfire === true`, i.e., `autoAssignAttempts < 2`):
       - **True (Backfire #1 or #2)** → `POST /api/n8n/tasks/:id/defer` (**Backfire +5 min Defer**)
       - **False (3rd Check after 2 Backfires)** → **3rd Check: Any Eligible Candidate?** (`eligibleCount > 0`):
         - **True** → `POST /api/n8n/tasks/:id/assign` with `finalAttempt: true` (**Assign Final Attempt**)
         - **False** → `POST /api/n8n/tasks/:id/pause` (**Pause for Manual Handling** & notify admins)

## Setup in n8n

1. Import [smart-workflow-auto-assign.workflow.json](smart-workflow-auto-assign.workflow.json) into n8n (**Workflows → Import from File**) — or use the already-deployed workflow (`Cw7ceu0RNJQ9UvZj`) on `https://19874.run.itnut.net/`.
2. Create/verify an **HTTP Header Auth** credential in n8n named **`Smart Workflow Secret Header`**:
   - Header Name: `x-n8n-secret`
   - Header Value: matches `N8N_WEBHOOK_SECRET` in `backend/.env` (development default: `smart_workflow_n8n_secret`).
3. In the **`Config: Backend URL`** node, set `backendUrl` to the URL where n8n can reach your backend (for a remote n8n instance, expose port `5000` via `cloudflared tunnel --url http://localhost:5000`, `ngrok http 5000`, or `npx localtunnel --port 5000` and paste that `https://...` URL; you can also override it per-call via `POST /webhook/smart-workflow-auto-assign` with `{"backendUrl":"https://..."}`).
4. Toggle the workflow **Active** in n8n.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/n8n/auto-assign/due` | `x-n8n-secret` or Admin JWT | Lists due tasks with candidate scoring & backfire flags |
| `POST` | `/api/n8n/tasks/:id/assign` | `x-n8n-secret` or Admin JWT | Assigns a due task (`{ employeeId?, finalAttempt? }`) |
| `POST` | `/api/n8n/tasks/:id/defer` | `x-n8n-secret` or Admin JWT | Backfires a due task (+5 min, increments `auto_assign_attempts`) |
| `POST` | `/api/n8n/tasks/:id/pause` | `x-n8n-secret` or Admin JWT | Pauses a task for manual assignment after max backfires |
| `POST` | `/api/n8n/auto-assign` | `x-n8n-secret` or Admin JWT | Single-call batch tick (runs the same 2-backfire state machine) |
| `GET` | `/api/n8n/auto-assign/status` | `x-n8n-secret` or Admin JWT | Inspects queued, due-now, and paused tasks plus policy config |
