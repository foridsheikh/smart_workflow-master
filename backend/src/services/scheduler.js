import { runAutoAssignFallback } from './taskService.js';
import { scheduleMailFlush } from './mailService.js';

/*
 * Background work: due auto-assign timers and e-mail retries.
 * Serverless has no resident process, so requests the UI already makes (the
 * 30 s notification poll, dashboard, task pages) call runDueJobs().
 * A long-running server calls startScheduler() instead of waiting for traffic.
 */
const MAIL_RETRY_COOLDOWN_MS = 60_000;
const TICK_MS = 30_000;
let lastMailRun = 0;
let timer = null;

/** Safe to call on any request: throttled, and it never throws. */
export const runDueJobs = async () => {
  await runAutoAssignFallback();
  if (Date.now() - lastMailRun < MAIL_RETRY_COOLDOWN_MS) return;
  lastMailRun = Date.now();
  scheduleMailFlush();
};

export const startScheduler = () => {
  if (timer) return;
  timer = setInterval(runDueJobs, TICK_MS);
  timer.unref?.();
};

export const stopScheduler = () => {
  clearInterval(timer);
  timer = null;
};
