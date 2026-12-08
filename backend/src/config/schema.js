import bcrypt from 'bcryptjs';
import { TABLES } from './syncTables.js';

/*
 * Versioned schema migrations tracked in the schema_migrations table.
 * Each migration runs once, in order, inside its own transaction.
 * Never edit a released migration — append a new one instead.
 */

const PROFICIENCY_SCORE_CASE = (column) => `
  CASE ${column}
    WHEN 'BEGINNER' THEN 25
    WHEN 'INTERMEDIATE' THEN 50
    WHEN 'ADVANCED' THEN 75
    WHEN 'EXPERT' THEN 100
  END`;

// Hash that shipped with the original seed data. It does not match "password123",
// which is why the original code had a login backdoor. Migration 2 repairs it.
const LEGACY_SEED_HASH = '$2b$10$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQOEg6Lruj3vjPGga31lW';

const migrations = [
  // 1 — base schema (CREATE IF NOT EXISTS keeps it safe for databases created before versioning)
  async (db) => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS departments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        description TEXT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now'))
      );

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'EMPLOYEE' CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE')),
        approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
        is_active INTEGER NOT NULL DEFAULT 1,
        rejection_reason TEXT NULL,
        approved_by INTEGER NULL,
        approved_at TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL UNIQUE,
        employee_code TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Software Engineering',
        department_id INTEGER NULL,
        job_position TEXT NOT NULL,
        phone_number TEXT NULL,
        daily_capacity_hours REAL NOT NULL DEFAULT 8.00 CHECK (daily_capacity_hours > 0 AND daily_capacity_hours <= 24),
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS skills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'General',
        description TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now'))
      );

      CREATE TABLE IF NOT EXISTS employee_skills (
        employee_id INTEGER NOT NULL,
        skill_id INTEGER NOT NULL,
        proficiency_level TEXT NOT NULL CHECK (proficiency_level IN ('BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT')),
        numeric_score INTEGER GENERATED ALWAYS AS (${PROFICIENCY_SCORE_CASE('proficiency_level')}) STORED,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        PRIMARY KEY (employee_id, skill_id),
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
        FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NULL,
        department_id INTEGER NULL,
        start_date TEXT NULL,
        end_date TEXT NULL,
        requires_membership INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS project_members (
        project_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        joined_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        PRIMARY KEY (project_id, employee_id),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NULL,
        project_id INTEGER NOT NULL,
        priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
        estimated_hours REAL NOT NULL CHECK (estimated_hours > 0),
        deadline TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ASSIGNED', 'IN_PROGRESS', 'REVIEW', 'COMPLETED', 'CANCELLED')),
        created_by INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS task_skills (
        task_id INTEGER NOT NULL,
        skill_id INTEGER NOT NULL,
        min_proficiency_level TEXT NOT NULL CHECK (min_proficiency_level IN ('BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT')),
        min_numeric_score INTEGER GENERATED ALWAYS AS (${PROFICIENCY_SCORE_CASE('min_proficiency_level')}) STORED,
        PRIMARY KEY (task_id, skill_id),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        assigned_by INTEGER NOT NULL,
        assigned_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        is_current INTEGER NOT NULL DEFAULT 1,
        unassigned_at TEXT NULL,
        reassignment_reason TEXT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
        FOREIGN KEY (assigned_by) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS work_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        work_date TEXT NOT NULL,
        hours_worked REAL NOT NULL CHECK (hours_worked > 0 AND hours_worked <= 24),
        description TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        actor_id INTEGER NOT NULL,
        action TEXT NOT NULL,
        details TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (actor_id) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'INFO',
        is_read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
      CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, approval_status);
      CREATE INDEX IF NOT EXISTS idx_employees_dept_cat ON employees(department_id, category);
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_status_deadline ON tasks(status, deadline);
      CREATE INDEX IF NOT EXISTS idx_assignments_task_current ON task_assignments(task_id, is_current);
      CREATE INDEX IF NOT EXISTS idx_assignments_emp_current ON task_assignments(employee_id, is_current);
      CREATE INDEX IF NOT EXISTS idx_work_logs_emp_date ON work_logs(employee_id, work_date);
    `);
  },

  // 2 — completion timestamp, extra indexes, one-current-assignment guarantee, legacy seed password repair
  async (db) => {
    const taskColumns = await db.columns('tasks');
    if (!taskColumns.includes('completed_at')) {
      await db.exec('ALTER TABLE tasks ADD COLUMN completed_at TEXT NULL');
    }
    await db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_assignments_one_current
        ON task_assignments(task_id) WHERE is_current = 1;
      CREATE INDEX IF NOT EXISTS idx_work_logs_task ON work_logs(task_id);
      CREATE INDEX IF NOT EXISTS idx_comments_task ON comments(task_id);
      CREATE INDEX IF NOT EXISTS idx_history_task ON task_history(task_id);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read);
    `);
    await db.run('UPDATE users SET password_hash = ? WHERE password_hash = ?', [bcrypt.hashSync('password123', 10), LEGACY_SEED_HASH]);
  },

  // 3 — file uploads: task attachments and profile photos
  async (db) => {
    const userColumns = await db.columns('users');
    if (!userColumns.includes('avatar_file')) {
      await db.exec('ALTER TABLE users ADD COLUMN avatar_file TEXT NULL');
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        uploaded_by INTEGER NOT NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL UNIQUE,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);
    `);
  },

  // 4 — global e-mail configuration, transactional outbox, password-reset tokens, session revocation
  async (db) => {
    const userColumns = await db.columns('users');
    if (!userColumns.includes('password_changed_at')) {
      await db.exec('ALTER TABLE users ADD COLUMN password_changed_at TEXT NULL');
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS email_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        transport TEXT NOT NULL DEFAULT 'LOG' CHECK (transport IN ('SMTP', 'LOG')),
        smtp_host TEXT NULL,
        smtp_port INTEGER NOT NULL DEFAULT 587 CHECK (smtp_port BETWEEN 1 AND 65535),
        smtp_secure INTEGER NOT NULL DEFAULT 0,
        smtp_user TEXT NULL,
        smtp_password_enc TEXT NULL,
        from_name TEXT NOT NULL DEFAULT 'Smart Workflow',
        from_email TEXT NOT NULL DEFAULT 'no-reply@smartworkflow.org',
        reply_to TEXT NULL,
        app_url TEXT NOT NULL DEFAULT 'http://localhost:5173',
        disabled_events TEXT NOT NULL DEFAULT '[]',
        updated_by INTEGER NULL,
        updated_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      );
      INSERT OR IGNORE INTO email_settings (id) VALUES (1);

      CREATE TABLE IF NOT EXISTS email_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NULL,
        to_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        text_body TEXT NOT NULL,
        html_body TEXT NOT NULL,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NULL,
        transport TEXT NULL,
        next_attempt_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        sent_at TEXT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON email_outbox(status, next_attempt_at);

      CREATE TABLE IF NOT EXISTS password_resets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
    `);
  },

  // 5 — scheduled auto-assignment for tasks
  async (db) => {
    const taskColumns = await db.columns('tasks');
    if (!taskColumns.includes('auto_assign_at')) {
      await db.exec('ALTER TABLE tasks ADD COLUMN auto_assign_at TEXT NULL');
    }
    await db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tasks_auto_assign
        ON tasks(status, auto_assign_at) WHERE status = 'PENDING';
    `);
  },

  // 6 — employee rankings (client points & task points)
  async (db) => {
    const projectColumns = await db.columns('projects');
    if (!projectColumns.includes('client_name')) {
      await db.exec('ALTER TABLE projects ADD COLUMN client_name TEXT NULL');
    }

    const taskColumns = await db.columns('tasks');
    if (!taskColumns.includes('points')) {
      await db.exec('ALTER TABLE tasks ADD COLUMN points INTEGER NOT NULL DEFAULT 0');
      await db.exec(`
        UPDATE tasks
        SET points = CASE priority
          WHEN 'CRITICAL' THEN 50
          WHEN 'HIGH' THEN 35
          WHEN 'MEDIUM' THEN 20
          ELSE 10
        END
        WHERE points = 0
      `);
    }

    await db.exec(`
      CREATE TABLE IF NOT EXISTS employee_points (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        project_id INTEGER NULL,
        task_id INTEGER NULL,
        client_name TEXT NULL,
        points INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'CLIENT_WORK' CHECK (source IN ('TASK_COMPLETION', 'CLIENT_WORK', 'BONUS', 'ADJUSTMENT')),
        reason TEXT NULL,
        awarded_by INTEGER NULL,
        awarded_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        created_at TEXT NOT NULL DEFAULT (DATETIME('now')),
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL,
        FOREIGN KEY (awarded_by) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_employee_points_emp_date ON employee_points(employee_id, awarded_at);
      CREATE INDEX IF NOT EXISTS idx_employee_points_task ON employee_points(task_id);
    `);

    // Backfill task completion points for any tasks already completed in an existing database.
    await db.exec(`
      INSERT INTO employee_points (employee_id, project_id, task_id, client_name, points, source, reason, awarded_at)
      SELECT ta.employee_id, t.project_id, t.id, p.client_name, t.points, 'TASK_COMPLETION',
             'Completed task: ' || t.title, COALESCE(t.completed_at, t.updated_at, DATETIME('now'))
      FROM tasks t
      INNER JOIN task_assignments ta ON ta.task_id = t.id AND ta.is_current = 1
      LEFT JOIN projects p ON p.id = t.project_id
      WHERE t.status = 'COMPLETED'
        AND t.points > 0
        AND NOT EXISTS (
          SELECT 1 FROM employee_points ep WHERE ep.task_id = t.id AND ep.source = 'TASK_COMPLETION'
        );
    `);
  },

  // 7 — remove payroll / salary payment tables and employee payroll columns
  async (db) => {
    await db.exec(`
      DROP TABLE IF EXISTS salary_payments;
      DROP TABLE IF EXISTS payroll_settings;
      DELETE FROM notifications WHERE type = 'SALARY_RECEIPT';
      DELETE FROM email_outbox WHERE event_type = 'SALARY_RECEIPT';
    `);

    const empColumns = await db.columns('employees');
    const payrollCols = [
      'monthly_salary',
      'pay_day',
      'auto_pay_enabled',
      'payment_method',
      'account_number',
      'account_balance',
      'last_paid_at'
    ];
    for (const col of payrollCols) {
      if (empColumns.includes(col)) {
        await db.exec(`ALTER TABLE employees DROP COLUMN ${col}`);
      }
    }
  },

  // 8 — deferred auto-assign retry/backfire tracking for n8n-driven allocation
  async (db) => {
    const taskColumns = await db.columns('tasks');
    if (!taskColumns.includes('auto_assign_attempts')) {
      await db.exec('ALTER TABLE tasks ADD COLUMN auto_assign_attempts INTEGER NOT NULL DEFAULT 0');
    }
    if (!taskColumns.includes('auto_assign_paused')) {
      await db.exec('ALTER TABLE tasks ADD COLUMN auto_assign_paused INTEGER NOT NULL DEFAULT 0');
    }
    if (!taskColumns.includes('auto_assign_last_reason')) {
      await db.exec('ALTER TABLE tasks ADD COLUMN auto_assign_last_reason TEXT NULL');
    }
    await db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tasks_auto_assign_due
        ON tasks(status, auto_assign_paused, auto_assign_at)
        WHERE status = 'PENDING' AND auto_assign_paused = 0 AND auto_assign_at IS NOT NULL;
    `);
  }
];


// 9 — transactional outbox for the n8n mirror: triggers record every changed row
//     in the same transaction as the change, so no event can be lost.
migrations.push(async (db) => {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS sync_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tbl TEXT NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('create', 'update', 'delete')),
      row_key TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NULL,
      created_at TEXT NOT NULL DEFAULT (DATETIME('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sync_outbox_due ON sync_outbox(next_attempt_at, id);
  `);
  await installSyncTriggers(db);
});

/** (Re)creates the outbox triggers. Call it again from any migration that adds a synced table. */
export const installSyncTriggers = async (db) => {
  const statements = [];
  for (const [table, pk] of Object.entries(TABLES)) {
    for (const [event, op, ref] of [['INSERT', 'create', 'NEW'], ['UPDATE', 'update', 'NEW'], ['DELETE', 'delete', 'OLD']]) {
      statements.push(`DROP TRIGGER IF EXISTS sync_${table}_${op};`);
      statements.push(`CREATE TRIGGER sync_${table}_${op} AFTER ${event} ON ${table}
        BEGIN
          INSERT INTO sync_outbox (tbl, op, row_key)
          VALUES ('${table}', '${op}', json_array(${pk.map((c) => `${ref}.${c}`).join(', ')}));
        END;`);
    }
  }
  await db.exec(statements.join('\n'));
};

export const SCHEMA_VERSION = migrations.length;

/** Adapts a libSQL transaction to the small API the migrations use. */
const migrationApi = (tx) => ({
  exec: (sql) => tx.executeMultiple(sql),
  run: (sql, args = []) => tx.execute({ sql, args }),
  columns: async (table) => (await tx.execute(`PRAGMA table_info(${table})`)).rows.map((r) => r.name)
});

/**
 * Current schema version. Stored in `schema_migrations` because hosted libSQL
 * may not persist PRAGMA user_version; older local files still carry the pragma.
 */
export const readSchemaVersion = async (client) => {
  const tables = await client.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'");
  if (tables.rows.length) {
    const row = (await client.execute('SELECT version FROM schema_migrations LIMIT 1')).rows[0];
    if (row) return Number(row.version);
  }
  return Number((await client.execute('PRAGMA user_version')).rows[0]?.[0] ?? 0);
};

/** Applies pending migrations, each in its own write transaction. Returns { from, to }. */
export const runMigrations = async (client) => {
  const from = await readSchemaVersion(client);
  await client.execute('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER NOT NULL)');
  if (!(await client.execute('SELECT 1 FROM schema_migrations')).rows.length) {
    await client.execute({ sql: 'INSERT INTO schema_migrations (version) VALUES (?)', args: [from] });
  }
  for (let version = from + 1; version <= migrations.length; version++) {
    const tx = await client.transaction('write');
    try {
      await migrations[version - 1](migrationApi(tx));
      await tx.execute({ sql: 'UPDATE schema_migrations SET version = ?', args: [version] });
      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw new Error(`Database migration ${version} failed: ${err.message}`);
    } finally {
      tx.close();
    }
  }
  return { from, to: migrations.length };
};
