import { isTest } from '../config/env.js';
import { processDueAutoPayments } from './payrollService.js';

let intervalTimer = null;
const POLL_INTERVAL_MS = 60_000; // Check every 60 seconds

export const flushDuePayroll = async () => {
  try {
    await processDueAutoPayments();
  } catch (err) {
    console.error('[PayrollWorker] Error processing due salaries:', err.message);
  }
};

export const startPayrollWorker = () => {
  if (isTest || intervalTimer) return;
  intervalTimer = setInterval(flushDuePayroll, POLL_INTERVAL_MS);
  intervalTimer.unref?.();
  flushDuePayroll();
};

export const stopPayrollWorker = () => {
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
};
