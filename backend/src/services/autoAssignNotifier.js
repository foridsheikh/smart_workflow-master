import { env } from '../config/env.js';
import * as taskRepository from '../repositories/taskRepository.js';
import { fromSqlDateTime } from '../utils/dates.js';

/*
 * Tells n8n the moment a task's auto-assign timer is set, so its Wait node can
 * run the assignment at that exact second (instead of the next 2-minute poll).
 * Awaited by callers because Vercel stops a function once its response is sent.
 * Never throws: if n8n is unreachable, the 2-minute poll and the read fallback still apply.
 */
const backendUrl = () => {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return host ? `https://${host}` : undefined;
};

export const notifyAutoAssignScheduled = async (...taskIds) => {
  if (!env.N8N_AUTO_ASSIGN_WEBHOOK_URL || !env.N8N_WEBHOOK_SECRET) return;
  for (const taskId of taskIds) {
    try {
      const task = await taskRepository.getTaskById(taskId);
      if (!task?.auto_assign_at || task.auto_assign_paused || task.status !== 'PENDING') continue;
      const res = await fetch(env.N8N_AUTO_ASSIGN_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-n8n-secret': env.N8N_WEBHOOK_SECRET },
        body: JSON.stringify({
          taskId: task.id,
          autoAssignAt: fromSqlDateTime(task.auto_assign_at).toISOString(),
          backendUrl: backendUrl()
        }),
        signal: AbortSignal.timeout(4000)
      });
      if (!res.ok) console.warn(`[auto-assign notify] n8n answered ${res.status} for task ${taskId}`);
    } catch (err) {
      console.warn(`[auto-assign notify] task ${taskId}: ${err.message}`);
    }
  }
};
