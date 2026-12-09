# Viva Preparation: Smart Workflow and Task Allocation System

Personal defence notes. Not part of the submitted report. Figures checked against the code on 2026-12-10 (schema v10, 20 tables, 100 endpoints, 122 tests in 11 suites).

## A. Project and design

**1. What problem does the system solve?**
It removes guesswork from task assignment. For every employee it checks skills, current workload, availability and deadline, ranks them, and records every decision.

**2. Why routes, controllers, services and repositories?**
Each layer has one job. Routes decide who may call, controllers validate and answer, services hold business rules, repositories hold SQL. Files stay small, people can work in parallel, and each rule is easy to test.

**3. Authentication versus authorisation?**
Authentication proves who you are (password and token). Authorisation decides what you may do (role and ownership checks).

**4. Why a React Query cache in the frontend?**
It caches server data and refetches after a change, so screens stay current without hand-written refresh code and without needless requests.

## B. Security

**5. How does login work?**
The server finds the user by e-mail and compares the password with the stored bcrypt hash. If the e-mail is unknown it still compares against a dummy hash, so timing does not reveal valid e-mails. On success it signs a JWT (user id and role), valid 24 hours.

**6. The token holds the role. What if the role changes while the token is valid?**
The server does not trust the token alone. On every request it reloads the account from the database, so a changed role, deactivation or revoked approval applies at once. A password change also rejects older tokens.

**7. How are the three roles enforced?**
In route middleware that allows only the listed roles, and again in services and controllers for ownership rules (an employee opens only their own tasks and deletes only their own comments). The interface hides buttons only for convenience.

**8. How do you prevent SQL injection?**
Every query uses bound parameters; user input never becomes SQL text. Request bodies are also validated by Zod before they reach a service.

**9. How are passwords and secrets protected?**
Passwords are bcrypt hashes. Reset tokens are stored as SHA-256 hashes, expire after 30 minutes and work once. The SMTP password is encrypted with AES-256-GCM. The JWT secret must be at least 32 characters or the server will not start. The n8n secret is compared in constant time.

**10. How do uploads stay safe?**
Only allowed types whose extension matches the declared type, with size and count limits. Files are stored under random names, never the user-supplied name. Failed requests delete files already written.

## C. Allocation and automation

**11. Explain the allocation algorithm.**
Stage 1 removes employees who lack a required skill, have too low a level, are inactive or are not project members. Stage 2 scores the rest 0 to 100: skill match 40 %, workload balance 25 %, availability 20 %, deadline fit 15 %. Order: score, then remaining capacity, then name.

**12. How is workload balance calculated?**
`weekly capacity = daily capacity x 5`; `outstanding = sum of (estimated hours - logged hours)` over the employee's ASSIGNED / IN_PROGRESS / REVIEW tasks; `score = (weekly capacity - outstanding) / weekly capacity x 100`, clamped to 0..100. Example: 40 h capacity, 10 h outstanding gives 75, which adds 18.75 points.

**13. Why those weights?**
Skill fit matters most because a wrong skill makes the task fail. Workload protects people from overload. Availability and deadline fit refine the choice. Weights sit in one object (`WEIGHTS` in `allocationEngine.js`) and can be changed in one place.

**14. What if nobody is eligible?**
The list marks everybody ineligible with reasons. Manual assignment needs an explicit admin override, recorded in the history. Automatic assignment pauses the task and tells the admins.

**15. What is a backfire in auto assign?**
If the best candidate is not ideal (score below 70 or already at full workload), the task is deferred 5 minutes in case capacity frees up. This can happen twice. Then a final check assigns the best eligible person or pauses the task.

**16. Why is n8n used and what does it do now?**
n8n is only the clock. Two workflows: Auto-Assign (every 2 minutes, plus a 30-second poll of upcoming timers that waits until each is due) and E-mail Flush (every 60 seconds). Vercel cannot call n8n, so n8n calls the API with an `x-n8n-secret` header. All data lives in Turso; the backend also handles overdue timers when task pages are read, so short n8n downtime is harmless.

**17. Why did you remove the n8n Data Table mirror?**
It duplicated data that Turso already holds, added 48 triggers, an outbox and a two-way sync that could lose or overwrite rows, and n8n never needed the data. Removing it (migration 10) left one source of truth and a simpler n8n.

**18. How does e-mail work without slowing the request?**
The e-mail row is written to the outbox in the same transaction as the event. A worker claims due rows in batches of 20 with a lease, sends over pooled SMTP, and retries up to 3 times (after 60 s and 240 s). On Vercel it is flushed after each request and by n8n every minute. The outbox feeds e-mail only.

## D. Database

**19. Which database and why not MySQL?**
libSQL (SQLite compatible): a local file for development and tests, hosted Turso online. No separate server, which suits serverless hosting. The repository also holds a MySQL version of the first schema and reference SQL files for the course.

**20. How many tables and how are they related?**
20 tables: 19 business tables plus `schema_migrations`. Users own employees one to one. Employees and skills, tasks and skills, employees and projects are many to many through link tables. Tasks own assignments, work logs, history, comments and attachments.

**21. Is the schema normalised?**
Yes, third normal form. Skills are stored once and linked; assignments are history rows, not repeated columns; the numeric score of a level is a generated column.

**22. How do you stop two current assignees on one task?**
A unique partial index on `task_assignments (task_id) WHERE is_current = 1`. Even simultaneous requests cannot both succeed.

**23. What is a transaction and where is one used?**
A group of statements that all succeed or all roll back. Assignments, status changes, registrations and point awards use one, so the status change, history line, notification and e-mail row are never partly saved.

**24. How do migrations work?**
Ten versioned migrations, each run once in its own transaction; the version is stored in `schema_migrations`, so an existing database upgrades safely at start. A local file is copied to a backups folder first.

**25. What happens when a task is deleted?**
Only pending or cancelled tasks. Child rows are removed by cascade and uploaded files are deleted from disk. The points ledger keeps its rows with the task reference set to null.

## E. Ranking, testing, deployment

**26. How is the ranking calculated?**
Task and client points, plus 2 points per logged hour, plus 5 points per task finished on time, for today, 7 days, 30 days or all time. Reopening a task removes its completion points.

**27. How did you test the system?**
122 automated Jest and Supertest tests in 11 suites run the real app against an in-memory database (access control, allocation, auth, auto assign, CRUD, e-mail, rankings, reports, uploads, workflow, health). An end-to-end script against the running API also passed 17 of 17 checks (login, task, timer, auto assign, e-mail flush). The frontend is checked by lint, build and the manual demo.

**28. How is it deployed?**
Vercel serves the Vite frontend as static files and the Express API as one serverless function (30 s limit). The database is Turso. Locally `npm run dev` starts both parts.

## F. Reflection

**29. What was the hardest part?**
Keeping data consistent across moving parts: assignment rules, the e-mail outbox, and timers that run while people edit tasks. One transaction per change solved most of it. A later lesson: a second copy of the data (the n8n mirror) was harder to keep right than it was worth, so we removed it.

**30. What would you improve next?**
Object storage for uploads, automated browser tests, the token in an HttpOnly cookie with refresh tokens, and overload-aware scoring (subtract the new task's hours from remaining capacity).

**31. Known weak spot to admit honestly.**
Workload balance ignores the hours of the task being assigned, so a nearly full employee with strong skills can still win. The engine only warns ("would exceed weekly capacity").

---

# Live Demonstration Checklist

About 15 to 20 minutes on the running software. Run commands from the project root. Table names in `verify-db.mjs` use hyphens (for example `task-assignments`); it is read only and prints the newest rows plus the row total.

## 0. Before the session

- [ ] `npm run db:status` prints `Schema version: v10` and `Status: up to date`.
- [ ] `npm run dev`; wait for "listening on port 5000" and the Vite address (normally http://localhost:5173).
- [ ] Open `http://localhost:5000/api/health`: status UP, schema 10, storage mode (`turso` or `local-sqlite`).
- [ ] Two browser windows: normal = administrator, private = employee.
- [ ] Second terminal ready for `node Final-Project-Report/verify-db.mjs <table> 3`.
- [ ] n8n: both workflows active (Auto-Assign and E-mail Flush). If n8n is off, say so; the backend still handles due timers when task pages are read.
- [ ] Super Admin e-mail transport set to **Log only** (no real mail during the demo).
- [ ] Demo logins: see `backend/src/config/seedData.js` (the report only shows placeholders).

## 1. Login flow (2 min)

- [ ] Sign in with a wrong password; show the error.
- [ ] Sign in as the administrator.
- [ ] Say: bcrypt hash compared, JWT valid 24 h, account reloaded on every request, so a deactivated user is blocked at once.
- [ ] Show a role difference: the employee window has a shorter menu and sees only own tasks.

## 2. Adding new data (4 min)

- [ ] In the private window register a new user; try to sign in: "approval pending".
- [ ] Admin: Users and Approvals, approve it; point at the notification counter.
- [ ] DB: `users 3`, `employees 3` (new row, PENDING then APPROVED, generated employee code).
- [ ] Admin: add a department, a skill, a project (client name, dates), and a task with priority, estimate, future deadline, points and one required skill with a minimum level.
- [ ] DB: `projects 3`, `tasks 3`, `task-skills 3`.

## 3. Allocation and employee work cycle (4 min)

- [ ] Open the task's allocation page: four score bars, weights 40/25/20/15, failure reasons, warnings.
- [ ] Assign the top candidate; the History tab shows the new line.
- [ ] DB: `task-assignments 3`, `task-history 3`.
- [ ] Employee window: start the task, add a work log, a comment, upload a small file, submit for review.
- [ ] Admin: approve (drag to Completed). Rankings show the points; give a bonus in the award dialog.
- [ ] DB: `work-logs 3`, `attachments 3`, `employee-points 3`.

## 4. Updating data (2 min)

- [ ] Edit the task (priority or estimate) and an employee's daily capacity; the History tab records the edit.
- [ ] Reassign a task with a reason; show both notifications.
- [ ] DB: `tasks 3`, `task-assignments 3` and compare with the earlier output (old row is_current = 0).

## 5. Deleting data (2 min)

- [ ] Delete your own comment, work log or attachment, then the pending test task.
- [ ] Show the refusals: delete a task that is in progress; delete a department that still has employees (clear 409 message).
- [ ] DB: `tasks 3` shows the row gone; its history, comments and files disappeared by cascade.

## 6. Auto-assign timer (3 min)

- [ ] Create a pending task with required skills; start the auto-assign timer with a short delay (2 minutes default) and show the countdown and the cancel button.
- [ ] Explain: ideal match = score of at least 70 and under 100 % workload; otherwise a backfire (5 min, at most 2); then the final check assigns or pauses for manual handling.
- [ ] n8n runs the clock: a 2-minute schedule plus a 30-second poll of upcoming timers that waits for the exact second. Open the n8n Executions tab if you want to show it (successful runs are not saved, so only errors appear).
- [ ] When it fires: the task is Assigned, the History tab says it was automatic, admins get a notification.
- [ ] DB: `task-assignments 3`, `task-history 3`.

## 7. E-mail notifications (2 min)

- [ ] Super Admin: open E-mail settings; show transport Log only, the event switches and that the SMTP password is stored encrypted. Send a test message.
- [ ] Trigger an event (assignment, or "Forgot password" for the pending demo user).
- [ ] Super Admin: open the outbox viewer; show the queued or sent message and the retry and flush buttons.
- [ ] DB: `email-outbox 3` (status, attempts, event type).
- [ ] Say: the row is written in the same transaction as the event, a worker sends it with 3 attempts (60 s and 240 s backoff), and n8n flushes the outbox every 60 seconds on Vercel.

## 8. Reports and tests (2 min)

- [ ] Reports: open the five tabs; mention the workload formula. Dashboard: cards and charts.
- [ ] Third terminal: `npm test` shows 11 suites and 122 tests passing (about 30 s).

## If something goes wrong

- Hosted database slow or offline: start without the hosted database settings; the local SQLite file works the same, and `verify-db.mjs` prints which storage it reads.
- Port busy: stop other programs using 5000 or 5173.
- Timer does not fire: check n8n is active; otherwise open the task list, which triggers the backend fallback for due timers.
- E-mail not arriving: expected in Log only mode; show the outbox row instead.
