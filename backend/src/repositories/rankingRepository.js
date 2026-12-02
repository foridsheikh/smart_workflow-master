import { defaultExecutor } from '../config/db.js';

const PERIOD_CUTOFF = {
  daily: "DATE('now')",
  weekly: "DATE('now', '-6 days')",
  monthly: "DATE('now', '-29 days')"
};

const dateFilter = (column, period, isDateOnly = false) => {
  if (!period || period === 'all') return '1 = 1';
  const cutoff = PERIOD_CUTOFF[period] || PERIOD_CUTOFF.weekly;
  const lhs = isDateOnly ? column : `DATE(${column})`;
  return period === 'daily' ? `${lhs} = ${cutoff}` : `${lhs} >= ${cutoff}`;
};

/**
 * Computes auto-ranked employee leaderboard for a time window (`daily`, `weekly`, `monthly`, `all`).
 * Score combines client/task points, logged work hours (2 pts/hr), and on-time completion bonus (+5/task).
 */
export const getEmployeeRankings = async ({ period = 'weekly', departmentId = null } = {}, ex = defaultExecutor) => {
  const pointsWhere = dateFilter('ep.awarded_at', period);
  const completedWhere = dateFilter('t.completed_at', period);
  const logsWhere = dateFilter('wl.work_date', period, true);

  const params = [];
  let deptWhere = '';
  if (departmentId) {
    deptWhere = 'AND e.department_id = ?';
    params.push(departmentId);
  }

  const rows = await ex.query(
    `WITH pts AS (
       SELECT ep.employee_id,
              COALESCE(SUM(ep.points), 0) AS total_points,
              COALESCE(SUM(CASE WHEN ep.source = 'TASK_COMPLETION' THEN ep.points ELSE 0 END), 0) AS task_points,
              COALESCE(SUM(CASE WHEN ep.source != 'TASK_COMPLETION' THEN ep.points ELSE 0 END), 0) AS client_points,
              COUNT(*) AS point_events
       FROM employee_points ep
       WHERE ${pointsWhere}
       GROUP BY ep.employee_id
     ),
     done AS (
       SELECT ta.employee_id,
              COUNT(*) AS completed_tasks,
              SUM(CASE WHEN t.completed_at <= t.deadline THEN 1 ELSE 0 END) AS on_time_tasks
       FROM task_assignments ta
       INNER JOIN tasks t ON t.id = ta.task_id
       WHERE ta.is_current = 1 AND t.status = 'COMPLETED' AND ${completedWhere}
       GROUP BY ta.employee_id
     ),
     logs AS (
       SELECT wl.employee_id,
              COALESCE(SUM(wl.hours_worked), 0) AS hours_logged
       FROM work_logs wl
       WHERE ${logsWhere}
       GROUP BY wl.employee_id
     )
     SELECT
       e.id AS employee_id,
       e.user_id,
       e.employee_code,
       e.full_name,
       e.job_position,
       e.department_id,
       d.name AS department_name,
       CASE WHEN u.avatar_file IS NOT NULL THEN '/api/files/avatars/' || u.avatar_file END AS avatar_url,
       COALESCE(p.total_points, 0) AS total_points,
       COALESCE(p.task_points, 0) AS task_points,
       COALESCE(p.client_points, 0) AS client_points,
       COALESCE(p.point_events, 0) AS point_events,
       COALESCE(dn.completed_tasks, 0) AS completed_tasks,
       COALESCE(dn.on_time_tasks, 0) AS on_time_tasks,
       ROUND(COALESCE(lg.hours_logged, 0), 2) AS hours_logged,
       (
         COALESCE(p.total_points, 0)
         + CAST(ROUND(COALESCE(lg.hours_logged, 0) * 2) AS INTEGER)
         + (COALESCE(dn.on_time_tasks, 0) * 5)
       ) AS total_score
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN pts p ON p.employee_id = e.id
     LEFT JOIN done dn ON dn.employee_id = e.id
     LEFT JOIN logs lg ON lg.employee_id = e.id
     WHERE e.is_active = 1
       AND u.is_active = 1
       AND u.approval_status = 'APPROVED'
       AND u.role = 'EMPLOYEE'
       ${deptWhere}
     ORDER BY total_score DESC, total_points DESC, completed_tasks DESC, hours_logged DESC, e.full_name ASC`,
    params
  );

  return rows.map((r, idx) => {
    const rank = idx + 1;
    const totalScore = Number(r.total_score) || 0;
    const completedTasks = Number(r.completed_tasks) || 0;
    const onTimeTasks = Number(r.on_time_tasks) || 0;
    return {
      ...r,
      rank,
      medal: rank === 1 ? 'GOLD' : rank === 2 ? 'SILVER' : rank === 3 ? 'BRONZE' : null,
      total_points: Number(r.total_points) || 0,
      task_points: Number(r.task_points) || 0,
      client_points: Number(r.client_points) || 0,
      point_events: Number(r.point_events) || 0,
      completed_tasks: completedTasks,
      on_time_tasks: onTimeTasks,
      on_time_rate: completedTasks > 0 ? Math.round((onTimeTasks / completedTasks) * 100) : 0,
      hours_logged: Number(r.hours_logged) || 0,
      total_score: totalScore
    };
  });
};

export const insertPointEntry = async (
  { employeeId, projectId = null, taskId = null, clientName = null, points, source = 'CLIENT_WORK', reason = null, awardedBy = null },
  ex = defaultExecutor
) => {
  const result = await ex.query(
    `INSERT INTO employee_points (employee_id, project_id, task_id, client_name, points, source, reason, awarded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [employeeId, projectId, taskId, clientName, points, source, reason, awardedBy]
  );
  return result.insertId;
};

export const getPointEntryById = (id, ex = defaultExecutor) =>
  ex.queryOne(
    `SELECT ep.*, e.full_name AS employee_name, e.employee_code, p.name AS project_name,
            t.title AS task_title, COALESCE(ae.full_name, au.email) AS awarded_by_name
     FROM employee_points ep
     INNER JOIN employees e ON e.id = ep.employee_id
     LEFT JOIN projects p ON p.id = ep.project_id
     LEFT JOIN tasks t ON t.id = ep.task_id
     LEFT JOIN users au ON au.id = ep.awarded_by
     LEFT JOIN employees ae ON ae.user_id = ep.awarded_by
     WHERE ep.id = ?`,
    [id]
  );

export const listPointEntries = ({ employeeId = null, period = 'all', limit = 50 } = {}, ex = defaultExecutor) => {
  const where = [dateFilter('ep.awarded_at', period)];
  const params = [];
  if (employeeId) {
    where.push('ep.employee_id = ?');
    params.push(employeeId);
  }
  return ex.query(
    `SELECT ep.*, e.full_name AS employee_name, e.employee_code,
            CASE WHEN u.avatar_file IS NOT NULL THEN '/api/files/avatars/' || u.avatar_file END AS avatar_url,
            p.name AS project_name, t.title AS task_title,
            COALESCE(ae.full_name, au.email) AS awarded_by_name
     FROM employee_points ep
     INNER JOIN employees e ON e.id = ep.employee_id
     INNER JOIN users u ON u.id = e.user_id
     LEFT JOIN projects p ON p.id = ep.project_id
     LEFT JOIN tasks t ON t.id = ep.task_id
     LEFT JOIN users au ON au.id = ep.awarded_by
     LEFT JOIN employees ae ON ae.user_id = ep.awarded_by
     WHERE ${where.join(' AND ')}
     ORDER BY ep.awarded_at DESC, ep.id DESC
     LIMIT ?`,
    [...params, limit]
  );
};

export const deleteTaskCompletionPoints = (taskId, ex = defaultExecutor) =>
  ex.query(`DELETE FROM employee_points WHERE task_id = ? AND source = 'TASK_COMPLETION'`, [taskId]);

export const deletePointEntry = (id, ex = defaultExecutor) =>
  ex.query('DELETE FROM employee_points WHERE id = ?', [id]);
