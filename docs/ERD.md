# Entity Relationship Diagram (ERD) & Relational Schema

> **Database Engine:** SQLite via `sql.js` (WebAssembly), persisted atomically to `backend/data/smart_workflow.db` (Schema **v6**, **21 tables**). See [backend/src/config/schema.js](../backend/src/config/schema.js) and [docs/ai/DATABASE.md](ai/DATABASE.md).

## System Architecture ERD (Mermaid Diagram)

```mermaid
erDiagram
    DEPARTMENTS ||--o{ EMPLOYEES : "belongs to"
    DEPARTMENTS ||--o{ PROJECTS : "hosts"

    USERS ||--o| EMPLOYEES : "has profile"
    USERS ||--o{ USERS : "approves"
    USERS ||--o{ PROJECTS : "creates"
    USERS ||--o{ TASKS : "creates"
    USERS ||--o{ TASK_ASSIGNMENTS : "assigns"
    USERS ||--o{ COMMENTS : "posts"
    USERS ||--o{ TASK_HISTORY : "performs action"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--o{ ATTACHMENTS : "uploads"
    USERS ||--o{ PASSWORD_RESETS : "requests"
    USERS ||--o{ EMAIL_OUTBOX : "receives/triggers"
    USERS ||--o{ EMPLOYEE_POINTS : "awards"
    USERS ||--o{ SALARY_PAYMENTS : "pays"

    EMPLOYEES ||--o{ EMPLOYEE_SKILLS : "possesses"
    SKILLS ||--o{ EMPLOYEE_SKILLS : "classified in"

    PROJECTS ||--o{ TASKS : "contains"
    PROJECTS ||--o{ PROJECT_MEMBERS : "has member"
    EMPLOYEES ||--o{ PROJECT_MEMBERS : "joined"

    TASKS ||--o{ TASK_SKILLS : "requires"
    SKILLS ||--o{ TASK_SKILLS : "needed for"

    TASKS ||--o{ TASK_ASSIGNMENTS : "assigned via"
    EMPLOYEES ||--o{ TASK_ASSIGNMENTS : "assigned to"

    TASKS ||--o{ WORK_LOGS : "logged on"
    EMPLOYEES ||--o{ WORK_LOGS : "logs time"

    TASKS ||--o{ COMMENTS : "commented on"
    TASKS ||--o{ TASK_HISTORY : "audit log"
    TASKS ||--o{ ATTACHMENTS : "has files"

    EMPLOYEES ||--o{ EMPLOYEE_POINTS : "earns"
    PROJECTS ||--o{ EMPLOYEE_POINTS : "client work"
    TASKS ||--o{ EMPLOYEE_POINTS : "completion points"

    EMPLOYEES ||--o{ SALARY_PAYMENTS : "receives"
    EMAIL_OUTBOX ||--o| SALARY_PAYMENTS : "receipt email"

    EMAIL_SETTINGS {
        INTEGER id PK "CHECK (id = 1)"
        INTEGER enabled
        TEXT transport "SMTP | LOG"
        TEXT smtp_host
        INTEGER smtp_port
    }

    PAYROLL_SETTINGS {
        INTEGER id PK "CHECK (id = 1)"
        INTEGER auto_pay_enabled
        INTEGER default_pay_day
        TEXT currency "BDT"
        TEXT company_name
    }
```

## All 21 Implemented Tables (Schema v6)

| # | Table | Primary Key | Key Foreign Keys & Constraints |
| --- | --- | --- | --- |
| 1 | `departments` | `id` | `name` UNIQUE, `is_active` |
| 2 | `users` | `id` | `email` UNIQUE; `role` (`SUPER_ADMIN`, `ADMIN`, `EMPLOYEE`); `approval_status` (`PENDING`, `APPROVED`, `REJECTED`); `approved_by` → `users(id)` |
| 3 | `employees` | `id` | `user_id` UNIQUE → `users(id)` (CASCADE); `department_id` → `departments(id)` (SET NULL); `employee_code` UNIQUE; salary & payroll fields |
| 4 | `skills` | `id` | `name` UNIQUE, `category` |
| 5 | `employee_skills` | `(employee_id, skill_id)` | `employee_id` → `employees(id)`, `skill_id` → `skills(id)`; generated `numeric_score` (25/50/75/100) |
| 6 | `projects` | `id` | `department_id` → `departments(id)`, `created_by` → `users(id)`; `client_name`, `requires_membership`, `is_archived` |
| 7 | `project_members` | `(project_id, employee_id)` | `project_id` → `projects(id)`, `employee_id` → `employees(id)` |
| 8 | `tasks` | `id` | `project_id` → `projects(id)`, `created_by` → `users(id)`; `priority`, `points`, `status`, `estimated_hours > 0`, `deadline`, `completed_at`, `auto_assign_at` |
| 9 | `task_skills` | `(task_id, skill_id)` | `task_id` → `tasks(id)`, `skill_id` → `skills(id)`; generated `min_numeric_score` |
| 10 | `task_assignments` | `id` | `task_id` → `tasks(id)`, `employee_id` → `employees(id)`, `assigned_by` → `users(id)`; unique partial index `uq_assignments_one_current` (`is_current = 1`) |
| 11 | `work_logs` | `id` | `task_id` → `tasks(id)`, `employee_id` → `employees(id)`; `hours_worked` (0–24) |
| 12 | `task_history` | `id` | `task_id` → `tasks(id)`, `actor_id` → `users(id)`; immutable audit log |
| 13 | `comments` | `id` | `task_id` → `tasks(id)`, `user_id` → `users(id)` |
| 14 | `notifications` | `id` | `user_id` → `users(id)` |
| 15 | `attachments` | `id` | `task_id` → `tasks(id)`, `uploaded_by` → `users(id)`; `stored_name` UNIQUE |
| 16 | `email_settings` | `id` (`CHECK id = 1`) | `updated_by` → `users(id)`; AES-256-GCM encrypted `smtp_password_enc` |
| 17 | `email_outbox` | `id` | `user_id` → `users(id)`; `status` (`PENDING`, `SENT`, `FAILED`) |
| 18 | `password_resets` | `id` | `user_id` → `users(id)`; `token_hash` UNIQUE |
| 19 | `employee_points` | `id` | `employee_id` → `employees(id)`, `project_id` → `projects(id)`, `task_id` → `tasks(id)`, `awarded_by` → `users(id)` |
| 20 | `payroll_settings` | `id` (`CHECK id = 1`) | `updated_by` → `users(id)` |
| 21 | `salary_payments` | `id` | `receipt_number` UNIQUE; `employee_id` → `employees(id)`, `paid_by` → `users(id)`, `email_outbox_id` → `email_outbox(id)`; unique monthly salary index |
