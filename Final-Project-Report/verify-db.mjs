// Read-only helper for the live demonstration: prints the newest rows of one table.
// Run from the project root:  node Final-Project-Report/verify-db.mjs tasks 5
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const backend = path.resolve(here, '../backend');
const require = createRequire(path.join(backend, 'package.json'));
require('dotenv').config({ path: path.join(backend, '.env') });
const { createClient } = require('@libsql/client');

const ALLOWED = ['departments', 'users', 'employees', 'skills', 'employee_skills', 'projects', 'project_members', 'tasks',
  'task_skills', 'task_assignments', 'work_logs', 'task_history', 'comments', 'attachments', 'notifications',
  'employee_points', 'email_outbox'];
const COLUMNS = { tasks: 'id, title, status, priority, project_id, estimated_hours, deadline, points', employees: 'id, employee_code, full_name, job_position, department_id, is_active', projects: 'id, name, client_name, requires_membership, is_archived, created_at', users: 'id, email, role, approval_status, is_active, created_at', email_outbox: 'id, to_email, subject, event_type, status, attempts, created_at' };

const [rawTable, count = "5"] = process.argv.slice(2);
const table = (rawTable || "").replace(/-/g, "_");
if (!ALLOWED.includes(table)) {
  console.log('Usage: node Final-Project-Report/verify-db.mjs <table> [rows]  (use hyphens, for example task-assignments)\nTables: ' + ALLOWED.join(', ').replace(/_/g, '-'));
  process.exit(1);
}
const url = process.env.TURSO_DATABASE_URL || 'file:' + path.join(backend, 'data', process.env.DB_FILE || 'smart_workflow.db').replace(/\\/g, '/');
const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
const limit = Math.min(50, Math.max(1, Number(count) || 5));
const total = (await client.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n;
const order = ['employee_skills', 'project_members', 'task_skills'].includes(table) ? 'rowid' : 'id';
const rows = await client.execute(`SELECT ${COLUMNS[table] || '*'} FROM ${table} ORDER BY ${order} DESC LIMIT ${limit}`);
console.log(`${table}: ${total} rows in total (${process.env.TURSO_DATABASE_URL ? 'Turso hosted database' : 'local SQLite file'}). Newest ${rows.rows.length}:`);
console.table(rows.rows.map((r) => Object.fromEntries(rows.columns.map((c) => [c, r[c]]))));
client.close();
