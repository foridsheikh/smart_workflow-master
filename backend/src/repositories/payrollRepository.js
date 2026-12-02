import { defaultExecutor } from '../config/db.js';

const parseSettings = (row) =>
  row && {
    ...row,
    auto_pay_enabled: Boolean(row.auto_pay_enabled),
    send_receipt_email: Boolean(row.send_receipt_email)
  };

export const getSettings = async (ex = defaultExecutor) =>
  parseSettings(await ex.queryOne('SELECT * FROM payroll_settings WHERE id = 1'));

export const updateSettings = (s, updatedBy, ex = defaultExecutor) =>
  ex.query(
    `UPDATE payroll_settings
     SET auto_pay_enabled = ?, default_pay_day = ?, currency = ?, company_name = ?,
         send_receipt_email = ?, updated_by = ?, updated_at = DATETIME('now')
     WHERE id = 1`,
    [
      s.autoPayEnabled ? 1 : 0,
      s.defaultPayDay,
      s.currency,
      s.companyName,
      s.sendReceiptEmail ? 1 : 0,
      updatedBy
    ]
  );

export const listEmployeePayrollConfigs = (currentPeriod, ex = defaultExecutor) =>
  ex.query(
    `SELECT
       e.id AS employee_id,
       e.user_id,
       e.employee_code,
       e.full_name,
       e.job_position,
       u.email,
       u.role,
       d.name AS department_name,
       CASE WHEN u.avatar_file IS NOT NULL THEN '/api/files/avatars/' || u.avatar_file END AS avatar_url,
       COALESCE(e.monthly_salary, 0) AS monthly_salary,
       e.pay_day,
       COALESCE(e.pay_day, ps.default_pay_day) AS effective_pay_day,
       COALESCE(e.auto_pay_enabled, 0) AS auto_pay_enabled,
       COALESCE(e.payment_method, 'BANK_TRANSFER') AS payment_method,
       e.account_number,
       COALESCE(e.account_balance, 0) AS account_balance,
       e.last_paid_at,
       (SELECT sp.id FROM salary_payments sp
        WHERE sp.employee_id = e.id AND sp.pay_period = ? AND sp.payment_type = 'MONTHLY_SALARY' AND sp.status = 'PAID'
        LIMIT 1) AS current_month_payment_id,
       (SELECT COALESCE(SUM(sp.net_amount), 0) FROM salary_payments sp
        WHERE sp.employee_id = e.id AND sp.status = 'PAID') AS total_paid_all_time
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     LEFT JOIN departments d ON d.id = e.department_id
     CROSS JOIN payroll_settings ps ON ps.id = 1
     WHERE e.is_active = 1 AND u.is_active = 1 AND u.approval_status = 'APPROVED'
     ORDER BY CASE WHEN u.role = 'EMPLOYEE' THEN 0 ELSE 1 END, e.full_name ASC`,
    [currentPeriod]
  );

export const getEmployeePayrollConfig = (employeeId, ex = defaultExecutor) =>
  ex.queryOne(
    `SELECT
       e.id AS employee_id, e.user_id, e.employee_code, e.full_name, e.job_position,
       u.email, u.role, u.is_active AS user_active, u.approval_status, e.is_active,
       d.name AS department_name,
       COALESCE(e.monthly_salary, 0) AS monthly_salary,
       e.pay_day,
       COALESCE(e.pay_day, ps.default_pay_day) AS effective_pay_day,
       COALESCE(e.auto_pay_enabled, 0) AS auto_pay_enabled,
       COALESCE(e.payment_method, 'BANK_TRANSFER') AS payment_method,
       e.account_number,
       COALESCE(e.account_balance, 0) AS account_balance,
       e.last_paid_at
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     LEFT JOIN departments d ON d.id = e.department_id
     CROSS JOIN payroll_settings ps ON ps.id = 1
     WHERE e.id = ?`,
    [employeeId]
  );

export const updateEmployeePayroll = (employeeId, fields, ex = defaultExecutor) => {
  const columns = {
    monthlySalary: 'monthly_salary',
    payDay: 'pay_day',
    autoPayEnabled: 'auto_pay_enabled',
    paymentMethod: 'payment_method',
    accountNumber: 'account_number'
  };
  const sets = [];
  const params = [];
  for (const [key, column] of Object.entries(columns)) {
    if (fields[key] !== undefined) {
      sets.push(`${column} = ?`);
      params.push(typeof fields[key] === 'boolean' ? (fields[key] ? 1 : 0) : fields[key]);
    }
  }
  if (sets.length === 0) return Promise.resolve({ affectedRows: 0 });
  sets.push(`updated_at = DATETIME('now')`);
  return ex.query(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...params, employeeId]);
};

export const findDueAutoPayEmployees = (currentDay, lastDayOfMonth, payPeriod, ex = defaultExecutor) =>
  ex.query(
    `SELECT
       e.id AS employee_id, e.user_id, e.employee_code, e.full_name, e.job_position,
       u.email, d.name AS department_name,
       e.monthly_salary, e.pay_day, COALESCE(e.pay_day, ps.default_pay_day) AS effective_pay_day,
       e.payment_method, e.account_number
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     LEFT JOIN departments d ON d.id = e.department_id
     CROSS JOIN payroll_settings ps ON ps.id = 1
     WHERE e.is_active = 1
       AND u.is_active = 1
       AND u.approval_status = 'APPROVED'
       AND e.auto_pay_enabled = 1
       AND e.monthly_salary > 0
       AND (CASE WHEN COALESCE(e.pay_day, ps.default_pay_day) > ? THEN ? ELSE COALESCE(e.pay_day, ps.default_pay_day) END) <= ?
       AND NOT EXISTS (
         SELECT 1 FROM salary_payments sp
         WHERE sp.employee_id = e.id
           AND sp.pay_period = ?
           AND sp.payment_type = 'MONTHLY_SALARY'
           AND sp.status = 'PAID'
       )
     ORDER BY e.id ASC`,
    [lastDayOfMonth, lastDayOfMonth, currentDay, payPeriod]
  );

export const hasMonthlySalaryForPeriod = async (employeeId, payPeriod, ex = defaultExecutor) =>
  Boolean(
    await ex.queryOne(
      `SELECT 1 AS yes FROM salary_payments
       WHERE employee_id = ? AND pay_period = ? AND payment_type = 'MONTHLY_SALARY' AND status = 'PAID'
       LIMIT 1`,
      [employeeId, payPeriod]
    )
  );

export const generateReceiptNumber = async (payPeriod, ex = defaultExecutor) => {
  const row = await ex.queryOne('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM salary_payments');
  return `PAY-${payPeriod.replace('-', '')}-${String(Number(row.next_id)).padStart(4, '0')}`;
};

export const insertPayment = async (p, ex = defaultExecutor) => {
  const result = await ex.query(
    `INSERT INTO salary_payments
       (receipt_number, employee_id, pay_period, payment_type, base_amount, bonus_amount,
        deduction_amount, net_amount, currency, payment_method, account_number, status, is_auto, notes, paid_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PAID', ?, ?, ?)`,
    [
      p.receiptNumber,
      p.employeeId,
      p.payPeriod,
      p.paymentType,
      p.baseAmount,
      p.bonusAmount,
      p.deductionAmount,
      p.netAmount,
      p.currency,
      p.paymentMethod,
      p.accountNumber ?? null,
      p.isAuto ? 1 : 0,
      p.notes ?? null,
      p.paidBy ?? null
    ]
  );
  return result.insertId;
};

export const creditEmployeeBalance = (employeeId, amount, ex = defaultExecutor) =>
  ex.query(
    `UPDATE employees
     SET account_balance = ROUND(COALESCE(account_balance, 0) + ?, 2),
         last_paid_at = DATETIME('now'),
         updated_at = DATETIME('now')
     WHERE id = ?`,
    [amount, employeeId]
  );

export const attachEmailOutboxId = (paymentId, outboxId, ex = defaultExecutor) =>
  ex.query('UPDATE salary_payments SET email_outbox_id = ? WHERE id = ?', [outboxId, paymentId]);

const PAYMENT_SELECT = `
  SELECT
    sp.*,
    e.employee_code,
    e.full_name AS employee_name,
    e.job_position,
    u.email AS employee_email,
    d.name AS department_name,
    CASE WHEN u.avatar_file IS NOT NULL THEN '/api/files/avatars/' || u.avatar_file END AS avatar_url,
    COALESCE(pe.full_name, pu.email, 'System Auto-Pay') AS paid_by_name,
    eo.status AS email_status,
    eo.sent_at AS email_sent_at
  FROM salary_payments sp
  INNER JOIN employees e ON e.id = sp.employee_id
  INNER JOIN users u ON u.id = e.user_id
  LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN users pu ON pu.id = sp.paid_by
  LEFT JOIN employees pe ON pe.user_id = sp.paid_by
  LEFT JOIN email_outbox eo ON eo.id = sp.email_outbox_id`;

export const getPaymentById = (id, ex = defaultExecutor) =>
  ex.queryOne(`${PAYMENT_SELECT} WHERE sp.id = ? LIMIT 1`, [id]);

export const listPayments = ({ employeeId, payPeriod, paymentType, search, limit = 100 } = {}, ex = defaultExecutor) => {
  const where = ['1 = 1'];
  const params = [];
  if (employeeId) {
    where.push('sp.employee_id = ?');
    params.push(employeeId);
  }
  if (payPeriod) {
    where.push('sp.pay_period = ?');
    params.push(payPeriod);
  }
  if (paymentType) {
    where.push('sp.payment_type = ?');
    params.push(paymentType);
  }
  if (search) {
    where.push('(sp.receipt_number LIKE ? OR e.full_name LIKE ? OR e.employee_code LIKE ? OR sp.notes LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }
  return ex.query(
    `${PAYMENT_SELECT}
     WHERE ${where.join(' AND ')}
     ORDER BY sp.paid_at DESC, sp.id DESC
     LIMIT ?`,
    [...params, limit]
  );
};

export const getSummaryStats = async (currentPeriod, ex = defaultExecutor) => {
  const [monthRow, allRow, configRow] = await Promise.all([
    ex.queryOne(
      `SELECT COALESCE(SUM(net_amount), 0) AS paid_this_month, COUNT(*) AS count_this_month
       FROM salary_payments WHERE pay_period = ? AND status = 'PAID'`,
      [currentPeriod]
    ),
    ex.queryOne(
      `SELECT COALESCE(SUM(net_amount), 0) AS total_paid_all_time, COUNT(*) AS total_payments_count
       FROM salary_payments WHERE status = 'PAID'`
    ),
    ex.queryOne(
      `SELECT
         COALESCE(SUM(CASE WHEN monthly_salary > 0 THEN monthly_salary ELSE 0 END), 0) AS monthly_commitment,
         SUM(CASE WHEN monthly_salary > 0 THEN 1 ELSE 0 END) AS configured_count,
         SUM(CASE WHEN auto_pay_enabled = 1 AND monthly_salary > 0 THEN 1 ELSE 0 END) AS auto_pay_count
       FROM employees e
       INNER JOIN users u ON u.id = e.user_id
       WHERE e.is_active = 1 AND u.is_active = 1 AND u.approval_status = 'APPROVED'`
    )
  ]);

  return {
    currentPeriod,
    paidThisMonth: Number(monthRow.paid_this_month) || 0,
    paymentsThisMonthCount: Number(monthRow.count_this_month) || 0,
    totalPaidAllTime: Number(allRow.total_paid_all_time) || 0,
    totalPaymentsCount: Number(allRow.total_payments_count) || 0,
    monthlyCommitment: Number(configRow.monthly_commitment) || 0,
    configuredEmployeesCount: Number(configRow.configured_count) || 0,
    autoPayEmployeesCount: Number(configRow.auto_pay_count) || 0
  };
};
