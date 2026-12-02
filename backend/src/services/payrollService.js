import { withTransaction } from '../config/db.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import * as payrollRepository from '../repositories/payrollRepository.js';
import * as emailRepository from '../repositories/emailRepository.js';
import * as notificationRepository from '../repositories/notificationRepository.js';

export const getPayPeriod = (date = new Date()) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

const roundMoney = (val) => Math.round(Number(val || 0) * 100) / 100;

const executePaymentWithinTx = async (
  tx,
  {
    emp,
    settings,
    payPeriod,
    paymentType,
    baseAmount,
    bonusAmount,
    deductionAmount,
    paymentMethod,
    accountNumber,
    notes,
    isAuto,
    paidBy,
    sendEmail = true
  }
) => {
  const base = roundMoney(baseAmount);
  const bonus = roundMoney(bonusAmount);
  const deduction = roundMoney(deductionAmount);
  const netAmount = roundMoney(base + bonus - deduction);
  if (netAmount <= 0) throw badRequest('Net payment amount must be greater than 0.');

  if (paymentType === 'MONTHLY_SALARY') {
    const alreadyPaid = await payrollRepository.hasMonthlySalaryForPeriod(emp.employee_id, payPeriod, tx);
    if (alreadyPaid) {
      throw conflict(`Monthly salary for ${payPeriod} has already been paid to ${emp.full_name}.`);
    }
  }

  const receiptNumber = await payrollRepository.generateReceiptNumber(payPeriod, tx);
  const method = paymentMethod || emp.payment_method || 'BANK_TRANSFER';
  const account = accountNumber !== undefined ? accountNumber : emp.account_number;

  const paymentId = await payrollRepository.insertPayment(
    {
      receiptNumber,
      employeeId: emp.employee_id,
      payPeriod,
      paymentType,
      baseAmount: base,
      bonusAmount: bonus,
      deductionAmount: deduction,
      netAmount,
      currency: settings.currency || 'BDT',
      paymentMethod: method,
      accountNumber: account,
      isAuto,
      notes,
      paidBy
    },
    tx
  );

  await payrollRepository.creditEmployeeBalance(emp.employee_id, netAmount, tx);

  const label = paymentType === 'MONTHLY_SALARY' ? 'Monthly salary' : paymentType.toLowerCase();
  // Create in-app notification without triggering the generic email (we send the itemized receipt instead).
  await tx.query(
    'INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, ?)',
    [
      emp.user_id,
      `${label} credited (${receiptNumber})`,
      `${settings.currency} ${netAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} for ${payPeriod} has been ${isAuto ? 'auto-credited' : 'paid'} to your account.`,
      'SALARY_RECEIPT'
    ]
  );

  const payment = await payrollRepository.getPaymentById(paymentId, tx);

  if (sendEmail && settings.send_receipt_email) {
    const outboxId = await emailRepository.enqueuePaymentReceipt(
      emp.user_id,
      {
        companyName: settings.company_name,
        receiptNumber,
        employeeName: emp.full_name,
        employeeCode: emp.employee_code,
        departmentName: emp.department_name,
        jobPosition: emp.job_position,
        payPeriod,
        paymentType,
        paymentMethod: method,
        accountNumber: account,
        baseAmount: base,
        bonusAmount: bonus,
        deductionAmount: deduction,
        netAmount,
        currency: settings.currency || 'BDT',
        paidAt: payment.paid_at,
        isAuto,
        notes
      },
      tx
    );
    if (outboxId) {
      await payrollRepository.attachEmailOutboxId(paymentId, outboxId, tx);
    }
  }

  return payrollRepository.getPaymentById(paymentId, tx);
};

export const getAdminOverview = async (now = new Date()) => {
  const currentPeriod = getPayPeriod(now);
  const currentDay = now.getDate();
  const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  const [settings, stats, employees, recentPayments, dueEmployees, emailSettings] = await Promise.all([
    payrollRepository.getSettings(),
    payrollRepository.getSummaryStats(currentPeriod),
    payrollRepository.listEmployeePayrollConfigs(currentPeriod),
    payrollRepository.listPayments({ limit: 50 }),
    payrollRepository.findDueAutoPayEmployees(currentDay, lastDayOfMonth, currentPeriod),
    emailRepository.getSettings()
  ]);

  return {
    settings,
    stats: {
      ...stats,
      dueAutoPayCount: dueEmployees.length,
      emailEnabled: Boolean(emailSettings?.enabled),
      emailTransport: emailSettings?.transport || 'LOG'
    },
    employees,
    recentPayments
  };
};

export const getMyPayroll = async (user, now = new Date()) => {
  if (!user.employeeId) throw notFound('Employee profile not found.');
  const currentPeriod = getPayPeriod(now);
  const [settings, config, payments] = await Promise.all([
    payrollRepository.getSettings(),
    payrollRepository.getEmployeePayrollConfig(user.employeeId),
    payrollRepository.listPayments({ employeeId: user.employeeId, limit: 100 })
  ]);
  if (!config) throw notFound('Employee profile not found.');
  return {
    settings: {
      currency: settings.currency,
      companyName: settings.company_name,
      defaultPayDay: settings.default_pay_day,
      globalAutoPayEnabled: settings.auto_pay_enabled
    },
    currentPeriod,
    profile: config,
    payments
  };
};

export const updateSettings = (data, adminUser) =>
  withTransaction(async (tx) => {
    await payrollRepository.updateSettings(data, adminUser.id, tx);
    return payrollRepository.getSettings(tx);
  });

export const updateEmployeeConfig = (employeeId, data) =>
  withTransaction(async (tx) => {
    const emp = await payrollRepository.getEmployeePayrollConfig(employeeId, tx);
    if (!emp) throw notFound('Employee not found');
    await payrollRepository.updateEmployeePayroll(employeeId, data, tx);
    return payrollRepository.getEmployeePayrollConfig(employeeId, tx);
  });

export const createManualPayment = (data, adminUser) =>
  withTransaction(async (tx) => {
    const emp = await payrollRepository.getEmployeePayrollConfig(data.employeeId, tx);
    if (!emp) throw notFound('Employee not found');
    if (!emp.is_active || !emp.user_active || emp.approval_status !== 'APPROVED') {
      throw badRequest(`${emp.full_name} is not an active, approved employee.`);
    }
    const settings = await payrollRepository.getSettings(tx);

    return executePaymentWithinTx(tx, {
      emp,
      settings,
      payPeriod: data.payPeriod,
      paymentType: data.paymentType,
      baseAmount: data.baseAmount,
      bonusAmount: data.bonusAmount,
      deductionAmount: data.deductionAmount,
      paymentMethod: data.paymentMethod,
      accountNumber: data.accountNumber,
      notes: data.notes,
      isAuto: false,
      paidBy: adminUser.id,
      sendEmail: data.sendEmailReceipt !== false
    });
  });

export const getReceiptForUser = async (paymentId, user) => {
  const payment = await payrollRepository.getPaymentById(paymentId);
  if (!payment) throw notFound('Payment receipt not found');
  if (!user.isAdmin && payment.employee_id !== user.employeeId) {
    throw forbidden('You can only view your own payment receipts.');
  }
  const settings = await payrollRepository.getSettings();
  return { payment, companyName: settings.company_name };
};

export const resendReceiptEmail = (paymentId) =>
  withTransaction(async (tx) => {
    const payment = await payrollRepository.getPaymentById(paymentId, tx);
    if (!payment) throw notFound('Payment receipt not found');
    const emp = await payrollRepository.getEmployeePayrollConfig(payment.employee_id, tx);
    const settings = await payrollRepository.getSettings(tx);
    const emailSettings = await emailRepository.getSettings(tx);
    if (!emailSettings?.enabled) {
      throw badRequest('E-mail delivery is currently disabled in E-mail Settings.');
    }

    const outboxId = await emailRepository.enqueuePaymentReceipt(
      emp.user_id,
      {
        companyName: settings.company_name,
        receiptNumber: payment.receipt_number,
        employeeName: payment.employee_name,
        employeeCode: payment.employee_code,
        departmentName: payment.department_name,
        jobPosition: payment.job_position,
        payPeriod: payment.pay_period,
        paymentType: payment.payment_type,
        paymentMethod: payment.payment_method,
        accountNumber: payment.account_number,
        baseAmount: payment.base_amount,
        bonusAmount: payment.bonus_amount,
        deductionAmount: payment.deduction_amount,
        netAmount: payment.net_amount,
        currency: payment.currency,
        paidAt: payment.paid_at,
        isAuto: Boolean(payment.is_auto),
        notes: payment.notes
      },
      tx
    );

    if (!outboxId) {
      throw badRequest('Receipt e-mail could not be queued (check if SALARY_RECEIPT event is enabled and user is active).');
    }
    await payrollRepository.attachEmailOutboxId(paymentId, outboxId, tx);
    return payrollRepository.getPaymentById(paymentId, tx);
  });

/**
 * Processes all monthly salaries due on or before today (`now`) for the current month.
 * Safe to call repeatedly: unique index & existence check prevent double-paying a month.
 */
export const processDueAutoPayments = async ({ now = new Date(), triggeredBy = null, ignoreGlobalToggle = false } = {}) => {
  const settings = await payrollRepository.getSettings();
  if (!settings || (!settings.auto_pay_enabled && !ignoreGlobalToggle)) {
    return { processed: [], skippedReason: 'GLOBAL_AUTO_PAY_DISABLED' };
  }

  const payPeriod = getPayPeriod(now);
  const currentDay = now.getDate();
  const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  const due = await payrollRepository.findDueAutoPayEmployees(currentDay, lastDayOfMonth, payPeriod);
  if (!due.length) return { processed: [], skippedReason: null };

  const processed = [];
  for (const emp of due) {
    try {
      const payment = await withTransaction(async (tx) => {
        const freshSettings = await payrollRepository.getSettings(tx);
        if (!freshSettings.auto_pay_enabled && !ignoreGlobalToggle) return null;
        return executePaymentWithinTx(tx, {
          emp,
          settings: freshSettings,
          payPeriod,
          paymentType: 'MONTHLY_SALARY',
          baseAmount: emp.monthly_salary,
          bonusAmount: 0,
          deductionAmount: 0,
          paymentMethod: emp.payment_method,
          accountNumber: emp.account_number,
          notes: `Scheduled monthly salary (${payPeriod})`,
          isAuto: true,
          paidBy: triggeredBy,
          sendEmail: true
        });
      });
      if (payment) processed.push(payment);
    } catch (err) {
      // Ignore conflict if another run already paid this month; log unexpected failures.
      if (err.statusCode !== 409) {
        console.error(`[Payroll] Failed auto-pay for employee #${emp.employee_id}:`, err.message);
      }
    }
  }

  if (processed.length > 0 && triggeredBy === null) {
    const adminIds = await withTransaction(async (tx) => {
      const rows = await tx.query(`SELECT id FROM users WHERE role IN ('ADMIN', 'SUPER_ADMIN') AND is_active = 1 AND approval_status = 'APPROVED'`);
      const ids = rows.map((r) => r.id);
      await notificationRepository.notifyMany(
        ids,
        'Auto-payroll processed',
        `Automatically credited ${processed.length} monthly salary payment(s) for ${payPeriod}.`,
        'SALARY_RECEIPT',
        tx
      );
      return ids;
    });
    void adminIds;
  }

  return { processed, skippedReason: null };
};
