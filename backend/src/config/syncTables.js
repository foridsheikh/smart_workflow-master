/*
 * Which tables are mirrored to n8n Data Tables, and what never leaves the database.
 * Kept free of imports so schema.js, rowSync.js and the n8n generator can all use it.
 */

/** Synced tables and their primary keys, parents before children. */
export const TABLES = {
  departments: ['id'],
  users: ['id'],
  employees: ['id'],
  skills: ['id'],
  employee_skills: ['employee_id', 'skill_id'],
  projects: ['id'],
  project_members: ['project_id', 'employee_id'],
  tasks: ['id'],
  task_skills: ['task_id', 'skill_id'],
  task_assignments: ['id'],
  work_logs: ['id'],
  task_history: ['id'],
  comments: ['id'],
  attachments: ['id'],
  notifications: ['id'],
  employee_points: ['id']
};

/**
 * Never synced: password_resets (reset tokens), email_settings (SMTP password),
 * email_outbox (bodies hold reset links), plus internal bookkeeping tables.
 */
export const PRIVATE_TABLES = ['password_resets', 'email_settings', 'email_outbox', 'sync_outbox', 'schema_migrations'];

/** Columns that are neither sent to n8n nor accepted from it. */
export const PRIVATE_COLUMNS = { users: ['password_hash', 'role'] };

export const isPrivateColumn = (table, column) => (PRIVATE_COLUMNS[table] || []).includes(column);
