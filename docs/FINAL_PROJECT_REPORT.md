# Final Project Report
## Smart Workflow & Task Allocation System

**Course:** Software Development II  
**Repository:** `smart_workflow-master`  
**Document Status:** Aligned with Implemented System (Backend Schema **v6**, **21 Tables**, **121 Passing Integration Tests**, React 19 + Express 4 + SQLite `sql.js`)

---

## Table of Contents

1. [Introduction](#1-introduction)
2. [Requirement Analysis](#2-requirement-analysis)
3. [Use Case Diagram (UCD)](#3-use-case-diagram-ucd)
4. [Entity Relationship Diagram (ERD)](#4-entity-relationship-diagram-erd)
5. [System Design](#5-system-design)
6. [Implementation and Testing](#6-implementation-and-testing)
7. [Individual Contribution](#7-individual-contribution)
8. [Conclusion and Future Scope](#8-conclusion-and-future-scope)

---

## 1. Introduction

### 1.1 Project Overview
The **Smart Workflow & Task Allocation System** is a full-stack web application designed to automate and optimize how organizations assign, monitor, and evaluate employee tasks. Instead of relying on ad-hoc manual task distribution, the system uses a relational database and an explainable scoring engine that evaluates every employee across four weighted criteria—**skill match (40%)**, **workload balance (25%)**, **availability (20%)**, and **deadline fit (15%)**—to recommend or automatically assign the best-suited candidate.

Beyond core allocation, the implemented platform enforces a role-checked task lifecycle (`PENDING` → `ASSIGNED` → `IN_PROGRESS` → `REVIEW` → `COMPLETED` / `CANCELLED`) through an interactive Kanban board and task detail workspace with time logging, comments, file attachments, immutable audit history, in-app notifications, transactional e-mail delivery, employee ranking leaderboards, and automated payroll management.

### 1.2 Problem Statement
In traditional team environments, managers often assign work from memory or count tasks equally without accounting for effort hours, skill depth, or deadlines:
1. **Unequal Workload Distribution:** Assigning two 10-hour tasks to one employee and two 2-hour tasks to another looks balanced by task count, yet creates severe overload and idle capacity.
2. **Skill Mismatch:** Tasks are assigned without verifying whether an employee meets the minimum required proficiency (`BEGINNER`, `INTERMEDIATE`, `ADVANCED`, `EXPERT`).
3. **Lack of Visibility & Accountability:** Without centralized state tracking, work logs, and audit history, managers cannot easily spot overdue tasks, bottlenecks in review, or who changed what.
4. **Disconnected Operations:** Registration approvals, project membership restrictions, notifications, performance points, and salary payouts are often scattered across spreadsheets and emails.

### 1.3 Objectives
- Build a centralized, database-driven platform with role-based access control (`SUPER_ADMIN`, `ADMIN`, `EMPLOYEE`).
- Maintain structured records of departments, employees, daily work capacities, skills, projects, and tasks in a normalized relational schema (3NF).
- Implement an explainable **Smart Allocation Engine** with hard eligibility filters (active/approved status, required skill thresholds, optional project membership) and weighted scoring, plus **immediate and scheduled auto-assignment**.
- Enforce a deterministic task state machine with server-side validation, time tracking (`work_logs`), file attachments, comments, and immutable `task_history`.
- Provide real-time dashboards, analytical reports (with CSV export), employee performance rankings, automated payroll processing, and transactional e-mail receipts/password resets.

### 1.4 Scope
**In Scope (Implemented):**
- Authentication, self-registration with admin approval workflow, JWT session management, profile & avatar upload, and password recovery via e-mail.
- Department, Skill, Employee, and Project management (including project archiving and members-only allocation rules).
- Task CRUD, Kanban drag-and-drop & list views, smart candidate recommendations, manual/forced assignment, auto-assignment, scheduled auto-assign countdown worker, reassignment, and unassignment.
- Work logs (remaining hours automatically update workload), task comments, file attachments (Multer), audit history, and in-app notifications.
- Admin analytics dashboards, 5 operational reports with CSV export, daily/weekly/all-time employee rankings (`employee_points`), and payroll management (`payroll_settings`, `salary_payments`, automatic pay-day worker, itemized e-mail receipts).
- Super-admin runtime e-mail settings (`SMTP` with AES-256-GCM encrypted password or `LOG` mode) and transactional `email_outbox` with automatic retry backoff.

**Out of Scope:**
- Real-time WebSocket push notifications (currently uses React Query refetching and background polling workers).
- Native mobile application (the React web UI is responsive for mobile browsers).
- Multi-tenant / multi-company isolation and third-party SSO (Google/Microsoft OAuth).

---

## 2. Requirement Analysis

### 2.1 Functional Requirements

| ID | Module | Requirement Description |
| --- | --- | --- |
| **FR-01** | Authentication & Approval | Users can self-register (`PENDING` status); login is blocked until an Admin/Super Admin approves the account. |
| **FR-02** | Role-Based Access Control | Enforce three roles (`SUPER_ADMIN`, `ADMIN`, `EMPLOYEE`) server-side on every endpoint; employees only view/act on their own assigned tasks and personal records. |
| **FR-03** | Department & Skill Management | Admins can create, update, and delete departments and organizational skills (deletion prevented if referenced by active employees/projects/tasks). |
| **FR-04** | Employee & Skill Profiles | Admins manage employee capacity (`daily_capacity_hours`), department, and active status; employees and admins can update employee skill proficiencies (`BEGINNER`–`EXPERT`). |
| **FR-05** | Project Management | Admins create projects (with optional `client_name` and `requires_membership`), manage project members, and archive/restore projects. |
| **FR-06** | Task & Lifecycle Management | Admins create/edit/cancel/reopen tasks with priority, points, estimated hours, future deadline, and required skills; status transitions follow a strict role-checked state machine. |
| **FR-07** | Smart Task Allocation | System filters eligible employees and ranks them (`0–100` score) using Skill Match (40%), Workload (25%), Availability (20%), and Deadline Fit (15%), supporting manual assign, override (`force`), instant auto-assign, and scheduled auto-assign. |
| **FR-08** | Work Logs, Comments & Files | Current assignees log work hours (capped at 24h/day; first log auto-moves `ASSIGNED` → `IN_PROGRESS`), post comments, and upload/download attachments (up to 5 files, validated MIME/size). |
| **FR-09** | Dashboards & Reports | Role-tailored dashboards (KPIs, 14-day/7-day trends, needs-attention list) and 5 admin reports (Workload, Overdue Tasks, Department Workload, Project Progress, Employee Performance) with CSV export. |
| **FR-10** | Rankings & Points | System automatically awards `task.points` on task completion (and revokes on reopen); admins can award/delete client/bonus points; leaderboards rank 1st/2nd/3rd (`GOLD`/`SILVER`/`BRONZE`) over daily, weekly, and all-time windows. |
| **FR-11** | Payroll & Salary Receipts | Admins configure global/employee salary settings and issue manual/bonus payments; a background worker automatically processes monthly pay-day salaries (with month-end clamping and duplicate prevention) and queues itemized e-mail receipts. |
| **FR-12** | Global E-mail & Outbox | Super Admins configure SMTP or LOG transport at runtime, toggle per-event notifications, test settings, inspect/retry `email_outbox` entries, and enable forgot/reset password e-mails. |

### 2.2 Non-Functional Requirements

| Category | Requirement | How Implemented |
| --- | --- | --- |
| **Security** | Credential protection, authorization, and injection defense | Passwords hashed with `bcryptjs` (10 rounds); SMTP passwords encrypted with AES-256-GCM; JWT verified on every request with live DB account check; Zod schema validation (`schemas.js`); parameterised SQL queries; Helmet headers; rate limiting. |
| **Data Integrity & Atomicity** | Consistent multi-step updates and relational integrity | `PRAGMA foreign_keys = ON` enforced on every query; `withTransaction` (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`) wraps multi-table mutations; `runExclusive` promise queue serialises `sql.js` writes; atomic `.tmp` + rename persistence. |
| **Reliability** | Fault-tolerant e-mail and scheduled workers | Transactional `email_outbox` prevents lost or ghost e-mails on rollback and retries failed deliveries with backoff (3 attempts); startup schema migrations automatically back up the existing `.db` file first. |
| **Usability** | Responsive, intuitive UI with immediate feedback | Responsive React SPA with collapsible sidebar, Kanban drag-and-drop with valid-column highlighting, optimistic updates, toast notifications, and command palette (`Ctrl+K`). |
| **Maintainability** | Modular layered architecture and automated tests | Strict separation into Routes → Controllers → Services → Repositories; 121 automated integration tests (Jest + Supertest) and `oxlint` static analysis. |

---

## 3. Use Case Diagram (UCD)

### 3.1 Actors
- **Guest / Applicant:** Unauthenticated user accessing the landing page, registration, login, and password reset.
- **Employee:** Authenticated, approved team member who executes assigned tasks, logs work, tracks personal rank, and views salary receipts.
- **Admin:** Project/operations manager who approves users, manages departments/skills/projects/tasks, runs smart allocation, awards points, views reports, and manages payroll.
- **Super Admin:** Highest-privilege administrator who performs all Admin functions plus role promotion/demotion and global SMTP/e-mail outbox configuration.
- **Background Workers:** Automated system processes (`autoAssignWorker`, `payrollWorker`, `mailService` outbox worker).

### 3.2 Use Case Diagram

```mermaid
flowchart LR
    Guest["Guest / Applicant"]
    Emp["Employee"]
    Admin["Admin"]
    Super["Super Admin"]
    Worker["Background Workers"]

    subgraph SWTA["Smart Workflow and Task Allocation System"]
        UC1(["Register / Login / Reset Password"])
        UC2(["Manage Profile, Avatar & Own Skills"])
        UC3(["View Assigned Tasks & Kanban Board"])
        UC4(["Start Work, Log Hours, Comment & Upload Files"])
        UC5(["Submit Task for Review"])
        UC6(["View Rankings & My Salary Receipts"])
        UC7(["Approve / Reject Registrations & Reset Passwords"])
        UC8(["Manage Departments, Skills, Employees & Projects"])
        UC9(["Create Tasks & Configure Required Skills"])
        UC10(["Run Smart Allocation / Auto-Assign / Reassign"])
        UC11(["Review & Approve / Reopen Tasks"])
        UC12(["View Dashboards, Reports & Export CSV"])
        UC13(["Award Client Points & Manage Payroll"])
        UC14(["Manage User Roles"])
        UC15(["Configure E-mail Settings & Manage Outbox"])
        UC16(["Execute Scheduled Auto-Assign, Pay-Day Payroll & Mail Retries"])
    end

    Guest --> UC1
    Emp --> UC1
    Emp --> UC2
    Emp --> UC3
    Emp --> UC4
    Emp --> UC5
    Emp --> UC6

    Admin -.->|inherits| Emp
    Admin --> UC7
    Admin --> UC8
    Admin --> UC9
    Admin --> UC10
    Admin --> UC11
    Admin --> UC12
    Admin --> UC13

    Super -.->|inherits| Admin
    Super --> UC14
    Super --> UC15

    Worker --> UC16
```

---

## 4. Entity Relationship Diagram (ERD)

The implemented database runs on **SQLite** (via `sql.js`, WebAssembly) in `backend/data/smart_workflow.db` at **Schema Version 6**, consisting of **21 normalized tables** (`PRAGMA foreign_keys = ON`).

### 4.1 Complete ERD (21 Tables)

```mermaid
erDiagram
    DEPARTMENTS ||--o{ EMPLOYEES : "has"
    DEPARTMENTS ||--o{ PROJECTS : "hosts"

    USERS ||--o| EMPLOYEES : "profile"
    USERS ||--o{ USERS : "approves"
    USERS ||--o{ PROJECTS : "creates"
    USERS ||--o{ TASKS : "creates"
    USERS ||--o{ TASK_ASSIGNMENTS : "assigns"
    USERS ||--o{ COMMENTS : "writes"
    USERS ||--o{ TASK_HISTORY : "acts"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--o{ ATTACHMENTS : "uploads"
    USERS ||--o{ PASSWORD_RESETS : "resets"
    USERS ||--o{ EMAIL_OUTBOX : "receives"
    USERS ||--o{ EMPLOYEE_POINTS : "awards"
    USERS ||--o{ SALARY_PAYMENTS : "processes"

    EMPLOYEES ||--o{ EMPLOYEE_SKILLS : "possesses"
    SKILLS ||--o{ EMPLOYEE_SKILLS : "mapped_in"

    PROJECTS ||--o{ TASKS : "contains"
    PROJECTS ||--o{ PROJECT_MEMBERS : "includes"
    EMPLOYEES ||--o{ PROJECT_MEMBERS : "joins"

    TASKS ||--o{ TASK_SKILLS : "requires"
    SKILLS ||--o{ TASK_SKILLS : "required_by"

    TASKS ||--o{ TASK_ASSIGNMENTS : "tracked_by"
    EMPLOYEES ||--o{ TASK_ASSIGNMENTS : "assigned_to"

    TASKS ||--o{ WORK_LOGS : "has"
    EMPLOYEES ||--o{ WORK_LOGS : "logs"

    TASKS ||--o{ COMMENTS : "discusses"
    TASKS ||--o{ TASK_HISTORY : "audits"
    TASKS ||--o{ ATTACHMENTS : "stores"

    EMPLOYEES ||--o{ EMPLOYEE_POINTS : "earns"
    PROJECTS ||--o{ EMPLOYEE_POINTS : "links"
    TASKS ||--o{ EMPLOYEE_POINTS : "awards"

    EMPLOYEES ||--o{ SALARY_PAYMENTS : "paid"
    EMAIL_OUTBOX ||--o| SALARY_PAYMENTS : "receipt"

    USERS {
        INTEGER id PK
        TEXT email UK
        TEXT password_hash
        TEXT role
        TEXT approval_status
        INTEGER is_active
        INTEGER approved_by FK
    }
    DEPARTMENTS {
        INTEGER id PK
        TEXT name UK
        INTEGER is_active
    }
    EMPLOYEES {
        INTEGER id PK
        INTEGER user_id FK
        TEXT employee_code UK
        TEXT full_name
        INTEGER department_id FK
        REAL daily_capacity_hours
        REAL monthly_salary
        INTEGER pay_day
        REAL account_balance
    }
    SKILLS {
        INTEGER id PK
        TEXT name UK
        TEXT category
    }
    EMPLOYEE_SKILLS {
        INTEGER employee_id PK
        INTEGER skill_id PK
        TEXT proficiency_level
        INTEGER numeric_score
    }
    PROJECTS {
        INTEGER id PK
        TEXT name
        TEXT client_name
        INTEGER department_id FK
        INTEGER requires_membership
        INTEGER is_archived
        INTEGER created_by FK
    }
    PROJECT_MEMBERS {
        INTEGER project_id PK
        INTEGER employee_id PK
    }
    TASKS {
        INTEGER id PK
        TEXT title
        INTEGER project_id FK
        TEXT priority
        INTEGER points
        REAL estimated_hours
        TEXT deadline
        TEXT status
        TEXT auto_assign_at
        INTEGER created_by FK
    }
    TASK_SKILLS {
        INTEGER task_id PK
        INTEGER skill_id PK
        TEXT min_proficiency_level
        INTEGER min_numeric_score
    }
    TASK_ASSIGNMENTS {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER employee_id FK
        INTEGER assigned_by FK
        INTEGER is_current
    }
    WORK_LOGS {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER employee_id FK
        TEXT work_date
        REAL hours_worked
    }
    TASK_HISTORY {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER actor_id FK
        TEXT action
        TEXT details
    }
    COMMENTS {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER user_id FK
        TEXT content
    }
    ATTACHMENTS {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER uploaded_by FK
        TEXT stored_name UK
        INTEGER size_bytes
    }
    NOTIFICATIONS {
        INTEGER id PK
        INTEGER user_id FK
        TEXT title
        TEXT type
        INTEGER is_read
    }
    EMAIL_SETTINGS {
        INTEGER id PK
        INTEGER enabled
        TEXT transport
        TEXT smtp_host
        INTEGER smtp_port
    }
    EMAIL_OUTBOX {
        INTEGER id PK
        INTEGER user_id FK
        TEXT to_email
        TEXT event_type
        TEXT status
        INTEGER attempts
    }
    PASSWORD_RESETS {
        INTEGER id PK
        INTEGER user_id FK
        TEXT token_hash UK
        TEXT expires_at
    }
    EMPLOYEE_POINTS {
        INTEGER id PK
        INTEGER employee_id FK
        INTEGER project_id FK
        INTEGER task_id FK
        INTEGER points
        TEXT source
        INTEGER awarded_by FK
    }
    PAYROLL_SETTINGS {
        INTEGER id PK
        INTEGER auto_pay_enabled
        INTEGER default_pay_day
        TEXT currency
        INTEGER updated_by FK
    }
    SALARY_PAYMENTS {
        INTEGER id PK
        TEXT receipt_number UK
        INTEGER employee_id FK
        TEXT pay_period
        TEXT payment_type
        REAL net_amount
        INTEGER paid_by FK
        INTEGER email_outbox_id FK
    }
```

### 4.2 Schema & Constraint Summary (3NF)
- **1NF / 2NF / 3NF Compliance:** Every table has atomic columns, composite keys (`employee_skills`, `project_members`, `task_skills`) have no partial dependencies, and non-key attributes depend strictly on the primary key.
- **Integrity Rules:** `CHECK` constraints enforce valid enums (`role`, `approval_status`, `priority`, `status`, `proficiency_level`, `source`, `payment_type`), positive durations (`estimated_hours > 0`, `0 < hours_worked <= 24`), and singleton configuration tables (`id = 1` on `email_settings` and `payroll_settings`).
- **Partial Unique Indexes:** `uq_assignments_one_current` guarantees at most one active assignee per task (`WHERE is_current = 1`); `uq_salary_monthly_period` prevents duplicate `MONTHLY_SALARY` payouts for the same employee and period (`WHERE payment_type = 'MONTHLY_SALARY' AND status = 'PAID'`).

---

## 5. System Design

### 5.1 System Architecture

```mermaid
flowchart LR
    subgraph Client["Browser (React 19 SPA)"]
        UI["Pages & Components (Tailwind v4, Recharts)"]
        RQ["TanStack Query Cache"]
        API["Fetch API Client (JWT Bearer)"]
        UI --> RQ --> API
    end

    subgraph Server["Node.js + Express 4 Process"]
        MW["Security & Parsing (Helmet, CORS, Rate Limit, JSON)"]
        AUTH["authenticate() & requireAdmin / requireSuperAdmin"]
        RT["Express Routers (/api/*)"]
        CT["Controllers + Zod Schemas"]
        SV["Services & Allocation Engine"]
        RP["Repositories (Parameterised SQL)"]
        WK["Background Workers (Mail, Auto-Assign, Payroll)"]
        DB[("SQLite via sql.js + Exclusive Queue + Atomic Disk Save")]

        MW --> AUTH --> RT --> CT --> SV --> RP --> DB
        CT --> RP
        WK --> SV
    end

    API -- "HTTP /api/* (Vite proxy in dev)" --> MW
```

### 5.2 Class Diagram (Core Domain & Service Architecture)

```mermaid
classDiagram
    class User {
        +int id
        +string email
        +string role
        +string approvalStatus
        +bool isActive
        +verifyPassword()
    }
    class Employee {
        +int id
        +int userId
        +string employeeCode
        +string fullName
        +float dailyCapacityHours
        +float monthlySalary
        +int payDay
        +float accountBalance
    }
    class Department {
        +int id
        +string name
        +bool isActive
    }
    class Skill {
        +int id
        +string name
        +string category
    }
    class Project {
        +int id
        +string name
        +string clientName
        +bool requiresMembership
        +bool isArchived
    }
    class Task {
        +int id
        +string title
        +string priority
        +int points
        +float estimatedHours
        +datetime deadline
        +string status
        +datetime autoAssignAt
    }
    class TaskAssignment {
        +int id
        +int taskId
        +int employeeId
        +bool isCurrent
        +datetime assignedAt
    }
    class WorkLog {
        +int id
        +int taskId
        +int employeeId
        +date workDate
        +float hoursWorked
    }
    class AllocationEngine {
        +calculateTaskRecommendations(taskId)
        +skillComponentScore()
        +workloadComponentScore()
        +availabilityComponentScore()
        +deadlineFitScore()
    }
    class TaskService {
        +createTask(data, user)
        +assignTask(taskId, employeeId)
        +autoAssignTask(taskId)
        +changeStatus(taskId, status, user)
        +processDueAutoAssignments()
    }
    class PayrollService {
        +recordPayment(payload, actor)
        +processDueAutoPayments()
    }

    User "1" -- "0..1" Employee : owns profile
    Department "1" -- "0..*" Employee : groups
    Department "1" -- "0..*" Project : owns
    Employee "0..*" -- "0..*" Skill : employee_skills
    Project "1" -- "0..*" Task : contains
    Task "0..*" -- "0..*" Skill : task_skills
    Task "1" -- "0..*" TaskAssignment : history
    Employee "1" -- "0..*" TaskAssignment : receives
    Task "1" -- "0..*" WorkLog : tracks
    TaskService ..> AllocationEngine : uses
    TaskService ..> Task : manages
    PayrollService ..> Employee : credits salary
```

### 5.3 Activity Diagram (Task Creation, Allocation & Completion Workflow)

```mermaid
flowchart TD
    Start(["Start: Admin Creates Task"]) --> Validate["Zod Validates Input & Future Deadline"]
    Validate --> SaveTask["Save Task (PENDING), Required Skills & History"]
    SaveTask --> AutoCheck{"Auto-Assign Mode?"}
    AutoCheck -- "Instant Auto-Assign" --> RunEngine["Run Allocation Engine (Hard Filters + 40/25/20/15 Score)"]
    AutoCheck -- "Scheduled Timer" --> WaitTimer["Background Worker Polls auto_assign_at"]
    WaitTimer --> RunEngine
    AutoCheck -- "Manual Assign" --> PickEmp["Admin Selects Candidate (or Force Override)"]
    PickEmp --> AssignDB["Create Assignment (ASSIGNED) + Notify Employee"]
    RunEngine --> Eligible{"Eligible Candidate Found?"}
    Eligible -- "Yes" --> AssignDB
    Eligible -- "No" --> StayPending["Keep PENDING + Log AUTO_ASSIGN_FAILED"]
    AssignDB --> StartWork["Employee Starts Work or Logs Hours (IN_PROGRESS)"]
    StartWork --> SubmitReview["Employee Submits for Review (REVIEW)"]
    SubmitReview --> AdminDecision{"Admin Approves?"}
    AdminDecision -- "Request Changes" --> StartWork
    AdminDecision -- "Approve" --> Complete["Mark COMPLETED + Award Task Points + Notify"]
    Complete --> EndNode(["End"])
```

### 5.4 Sequence Diagrams

#### A. Smart Task Allocation & Assignment
```mermaid
sequenceDiagram
    participant UI as React AllocationPage
    participant API as Express Router & Auth
    participant Ctrl as taskController
    participant Svc as taskService
    participant Eng as allocationEngine
    participant DB as SQLite (sql.js)

    UI->>API: POST /api/tasks/:id/assign {employeeId, force}
    API->>DB: authenticate() reload user & check role
    API->>Ctrl: assignTask(req, res)
    Ctrl->>Ctrl: assignSchema.parse(req.body)
    Ctrl->>Svc: assignTask(taskId, employeeId, user, {force})
    Svc->>DB: BEGIN IMMEDIATE (runExclusive)
    Svc->>Eng: calculateTaskRecommendations(taskId, tx)
    Eng->>DB: Query task skills, employees, remaining hours
    Eng-->>Svc: Ranked candidates + eligibility + score
    Svc->>DB: INSERT task_assignments, UPDATE tasks.status = ASSIGNED
    Svc->>DB: INSERT task_history, notifications, email_outbox
    Svc->>DB: COMMIT & saveDb() atomically
    Svc-->>Ctrl: {employeeName, score, warnings}
    Ctrl-->>UI: 200 OK {success: true, data}
```

#### B. Task Completion, Points Award & Payroll Receipt
```mermaid
sequenceDiagram
    participant Admin as Admin UI
    participant TS as taskService
    participant PS as payrollService
    participant Mail as mailService (Outbox)
    participant DB as SQLite (sql.js)

    Admin->>TS: PATCH /api/tasks/:id/status {status: COMPLETED}
    TS->>DB: BEGIN IMMEDIATE
    TS->>DB: UPDATE tasks SET status=COMPLETED, completed_at=NOW
    TS->>DB: INSERT employee_points (source=TASK_COMPLETION)
    TS->>DB: INSERT notifications & email_outbox
    TS->>DB: COMMIT & saveDb()

    Admin->>PS: POST /api/payroll/payments {employeeId, payPeriod, baseAmount}
    PS->>DB: BEGIN IMMEDIATE
    PS->>DB: INSERT salary_payments (receipt_number, net_amount)
    PS->>DB: UPDATE employees SET account_balance = account_balance + net_amount
    PS->>DB: INSERT email_outbox (event_type=SALARY_RECEIPT)
    PS->>DB: COMMIT & saveDb()
    Mail->>DB: Worker sends email via SMTP/LOG & marks SENT
```

---

## 6. Implementation and Testing

### 6.1 Technology Stack

| Layer | Implemented Technology | Version / Details |
| --- | --- | --- |
| **Frontend Framework** | React + Vite | `react` 19.2.8, `vite` 8.3.0, `react-router` 8.4.0 |
| **UI Styling & Charts** | Tailwind CSS + Recharts + Lucide | `tailwindcss` 4.3.3, `recharts` 3.10.1, `react-hot-toast` |
| **Server State** | TanStack React Query | `@tanstack/react-query` 5.104.2 |
| **Backend Runtime** | Node.js + Express | `express` 4.19.2 (ES Modules), `helmet`, `cors`, `express-rate-limit` |
| **Database & Persistence** | SQLite via `sql.js` | `sql.js` 1.12.0 (WASM), persisted to `backend/data/smart_workflow.db` |
| **Validation & Security** | Zod, JWT, bcryptjs, crypto | `zod` 3.23.8, `jsonwebtoken` 9.0.2, `bcryptjs` 2.4.3, AES-256-GCM |
| **Files & E-mail** | Multer + Nodemailer | `multer` 2.4.0, `nodemailer` 10.0.12 |
| **Testing & Linting** | Jest + Supertest + oxlint | `jest` 29.7.0, `supertest` 7.0.0, `oxlint` 1.81.0 |

### 6.2 Module Implementation Summary

| Module | Backend Files | Frontend Pages / Components |
| --- | --- | --- |
| **Auth, Users & Approvals** | `authRoutes.js`, `adminRoutes.js`, `authService.js`, `authMiddleware.js` | `LoginPage.jsx`, `RegisterPage.jsx`, `ForgotPasswordPage.jsx`, `ResetPasswordPage.jsx`, `ApprovalsPage.jsx`, `ProfilePage.jsx` |
| **Org Structure & Projects** | `departmentRoutes.js`, `skillRoutes.js`, `employeeRoutes.js`, `projectRoutes.js` | `DepartmentsPage.jsx`, `SkillsPage.jsx`, `EmployeesPage.jsx`, `EmployeeDetailPage.jsx`, `ProjectsPage.jsx`, `ProjectDetailPage.jsx` |
| **Tasks & Kanban Workflow** | `taskRoutes.js`, `taskService.js`, `taskRepository.js` | `TasksPage.jsx`, `TaskBoard.jsx`, `TaskDetailPage.jsx`, `TaskFormModal.jsx`, `TaskAttachments.jsx` |
| **Smart Allocation & Auto-Assign** | `allocationEngine.js`, `autoAssignWorker.js` | `AllocationPage.jsx`, `AutoAssignControl.jsx` |
| **Dashboards & Reports** | `dashboardRoutes.js`, `reportRoutes.js`, `dashboardService.js`, `reportRepository.js` | `DashboardPage.jsx`, `ReportsPage.jsx`, `csv.js` |
| **Rankings & Client Points** | `rankingRoutes.js`, `rankingService.js`, `rankingRepository.js` | `RankingsPage.jsx` |
| **Payroll & Money Management** | `payrollRoutes.js`, `payrollService.js`, `payrollWorker.js`, `payrollRepository.js` | `PayrollPage.jsx`, `MySalaryPage.jsx`, `ReceiptModal.jsx` |
| **Notifications & E-mail Outbox** | `notificationRoutes.js`, `settingsRoutes.js`, `mailService.js`, `emailTemplates.js` | `NotificationsPage.jsx`, `EmailSettingsPage.jsx` |

### 6.3 Application Screenshots

| View | Preview |
| --- | --- |
| **Admin Dashboard** | ![Admin Dashboard](../frontend/public/screenshots/dashboard.jpg) |
| **Kanban Board** | ![Kanban Board](../frontend/public/screenshots/board.jpg) |
| **Kanban Drag & Drop** | ![Kanban Drag and Drop](screenshots/kanban.png) |
| **Smart Allocation Recommendations** | ![Smart Allocation](../frontend/public/screenshots/allocation.jpg) |
| **Task Detail Workspace** | ![Task Detail](../frontend/public/screenshots/task-detail.jpg) |
| **Employee Profile & Skills** | ![Employee Profile](../frontend/public/screenshots/employee.jpg) |
| **Reports & Analytics** | ![Reports](../frontend/public/screenshots/reports.jpg) |
| **E-mail Settings (Super Admin)** | ![E-mail Settings](screenshots/email-settings.png) |
| **E-mail Outbox Log** | ![E-mail Outbox](screenshots/email-outbox.png) |
| **Forgot Password Flow** | ![Forgot Password](screenshots/forgot-password.png) |

### 6.4 Automated Test Suites & Representative Test Cases

Running `npm test` executes **12 integration test suites (121 test cases)** against isolated in-memory SQLite databases, while `npm run lint` (`oxlint`) verifies **0 errors and 0 warnings** across all 54 frontend files.

| Test ID | Suite | Test Case Scenario | Expected Result | Status |
| --- | --- | --- | --- | --- |
| **TC-01** | `health.test.js` | `GET /api/health` | Returns `200`, `status: "UP"`, and `schemaVersion: 6` | Passed |
| **TC-02** | `auth.test.js` | Login with wrong password or unapproved (`PENDING`) account | Returns `401` / `403` with clear status error; no password backdoor | Passed |
| **TC-03** | `access.test.js` | Employee requests admin endpoint or another employee's task | Server returns `403 Forbidden`; `/tasks` scopes results to `req.user.employeeId` | Passed |
| **TC-04** | `crud.test.js` | Delete skill referenced by a task or department with active employees | Refused with `409 Conflict` preserving referential integrity | Passed |
| **TC-05** | `allocation.test.js` | Score calculation for candidates with different workload & skill levels | Weights sum to 1.0; remaining hours reflect logged work; project membership enforced | Passed |
| **TC-06** | `workflow.test.js` | Assign task, log hours, transition `ASSIGNED → IN_PROGRESS → REVIEW → COMPLETED` | First work log auto-moves to `IN_PROGRESS`; immutable `task_history` recorded | Passed |
| **TC-07** | `autoAssign.test.js` | Schedule auto-assign timer and expire `auto_assign_at` | Worker picks highest-scoring candidate or logs `AUTO_ASSIGN_FAILED` cleanly | Passed |
| **TC-08** | `reports.test.js` | Admin fetches workload, overdue, department, project, and performance reports | Accurate aggregations returned; overdue tasks flagged; employees blocked (`403`) | Passed |
| **TC-09** | `uploads.test.js` | Upload disguised `.exe`/`.html` or oversized attachment; path traversal on avatar | Rejected with `400`/`404` and orphan files cleaned from disk | Passed |
| **TC-10** | `email.test.js` | Transaction rollback after notification; failed SMTP delivery retry | Outbox unchanged on rollback; retries 3 times with backoff then marks `FAILED` | Passed |
| **TC-11** | `rankings.test.js` | Task completion awards points; reopening task revokes completion points | Points inserted/removed in `employee_points`; leaderboards re-sort dynamically | Passed |
| **TC-12** | `payroll.test.js` | Issue monthly salary, duplicate period attempt, pay-day auto-pay & Feb 28 clamping | Duplicate returns `409`; balance credited once; `SALARY_RECEIPT` queued in outbox | Passed |

---

## 7. Individual Contribution

> **Instructions before final submission:** Replace the placeholder values (`[Member Name]`, `[Student ID]`, etc.) below with each group member's actual name, university ID, and assigned responsibilities/features.

| Member Name | Student ID | Role / Assigned Responsibility | Modules & Specific Features Implemented |
| --- | --- | --- | --- |
| **[Member 1 Name]** | **[ID-1]** | Project Lead, Backend Architecture & Smart Allocation | Express API setup, `sql.js` DB queue & migrations (`v1–v6`), Smart Allocation scoring engine, Scheduled Auto-Assign worker, Jest test suites |
| **[Member 2 Name]** | **[ID-2]** | Frontend UI/UX & Task Workflow | React 19 SPA routing, Kanban drag-and-drop board, Task Form/Detail pages, Work Logs, Attachments, Responsive layout & Command Palette |
| **[Member 3 Name]** | **[ID-3]** | Auth, Organization, Rankings & Payroll | JWT authentication, RBAC & approval workflow, Departments/Skills/Projects CRUD, Employee Rankings & Points, Payroll & Receipt module |
| **[Member 4 Name]** | **[ID-4]** | Reports, E-mail Outbox & Documentation | Admin Dashboards, 5 Reports + CSV export, Global E-mail settings & outbox worker, ERD/UCD/System diagrams & Project Report |

### Detailed Member Breakdown
- **[Member 1 Name] ([ID-1]):** *[List specific files, endpoints, or features owned]*
- **[Member 2 Name] ([ID-2]):** *[List specific files, components, or features owned]*
- **[Member 3 Name] ([ID-3]):** *[List specific files, endpoints, or features owned]*
- **[Member 4 Name] ([ID-4]):** *[List specific files, reports, or diagrams owned]*

---

## 8. Conclusion and Future Scope

### 8.1 Project Outcomes
The **Smart Workflow & Task Allocation System** successfully bridges relational database design with practical workforce management. By replacing manual task assignment with an explainable multi-factor scoring engine, enforcing a strict task state machine, and integrating real-time workload tracking (remaining hours), automated background allocation, employee rankings, and payroll receipts, the system delivers a complete, tested, end-to-end solution verified by **121 passing integration tests** and clean frontend static analysis.

### 8.2 Limitations
1. **Single-Process In-Memory SQLite (`sql.js`):** Suitable for university, SME, and single-server deployments via serialised exclusive queuing and atomic disk writes, but not designed for multi-instance horizontal scaling.
2. **Polling-Based Background Workers:** Auto-assignment, payroll pay-day runs, and e-mail outbox flushing run on periodic intervals rather than external job queues (e.g., Redis/BullMQ) or WebSocket push.
3. **Automated Test Scope:** Automated Jest integration tests thoroughly verify the backend API and database rules (121 tests), while frontend UI flows are verified through `oxlint`, production builds, and manual end-to-end walkthroughs rather than committed browser E2E scripts.

### 8.3 Future Scope
- **PostgreSQL Migration for Multi-Instance Scale:** Swap the repository executor in `db.js` to `pg` / PostgreSQL for high-concurrency multi-server deployments.
- **Real-Time WebSocket Updates:** Push live Kanban moves, notifications, and auto-assign countdown updates via Socket.IO or Server-Sent Events.
- **AI / NLP Skill Extraction:** Automatically suggest required skills and estimated hours from a task's natural-language description.
- **Committed E2E Browser Suite & Leave/Attendance Module:** Add Playwright CI tests and expand HR workflows with leave requests and attendance calendars.
