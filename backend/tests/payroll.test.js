import { api, login, ACCOUNTS } from './helpers.js';
import { query, queryOne } from '../src/config/db.js';
import { processDueAutoPayments } from '../src/services/payrollService.js';
import { flushOutbox } from '../src/services/mailService.js';

describe('Money management, auto-payroll & email payment receipts', () => {
  let superAdmin;
  let admin;
  let john;
  let jane;

  beforeAll(async () => {
    superAdmin = await login(ACCOUNTS.superAdmin);
    admin = await login(ACCOUNTS.admin);
    john = await login(ACCOUNTS.john);
    jane = await login(ACCOUNTS.jane);

    // Enable email (LOG transport) so receipt queuing and outbox delivery can be verified
    await api(superAdmin).put('/settings/email', {
      enabled: true,
      transport: 'LOG',
      smtpHost: '',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: '',
      fromName: 'Smart Workflow',
      fromEmail: 'no-reply@smartworkflow.org',
      replyTo: '',
      appUrl: 'http://localhost:5173',
      disabledEvents: []
    });
  });

  it('blocks employees from admin payroll endpoints', async () => {
    expect((await api(john).get('/payroll/overview')).statusCode).toBe(403);
    expect((await api(john).put('/payroll/settings', { autoPayEnabled: true, defaultPayDay: 1, currency: 'BDT', companyName: 'Test' })).statusCode).toBe(403);
    expect((await api(john).post('/payroll/payments', { employeeId: 3, payPeriod: '2026-12', baseAmount: 1000 })).statusCode).toBe(403);
  });

  it('configures payroll schedule and employee salary settings', async () => {
    const settingsRes = await api(admin).put('/payroll/settings', {
      autoPayEnabled: true,
      defaultPayDay: 5,
      currency: 'BDT',
      companyName: 'Smart Workflow Tech',
      sendReceiptEmail: true
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(settingsRes.body.data).toMatchObject({
      auto_pay_enabled: true,
      default_pay_day: 5,
      currency: 'BDT',
      company_name: 'Smart Workflow Tech'
    });

    const empRes = await api(admin).patch('/payroll/employees/3', {
      monthlySalary: 70000,
      payDay: 1,
      autoPayEnabled: true,
      paymentMethod: 'BANK_TRANSFER',
      accountNumber: 'DBBL-99887766'
    });
    expect(empRes.statusCode).toBe(200);
    expect(empRes.body.data).toMatchObject({
      monthly_salary: 70000,
      pay_day: 1,
      auto_pay_enabled: 1,
      account_number: 'DBBL-99887766'
    });
  });

  it('records a manual payment, credits account balance, prevents duplicate monthly salary, and emails a receipt', async () => {
    const beforeEmp = await queryOne('SELECT account_balance FROM employees WHERE id = 4');
    const payRes = await api(admin).post('/payroll/payments', {
      employeeId: 4,
      payPeriod: '2026-11',
      paymentType: 'MONTHLY_SALARY',
      baseAmount: 58000,
      bonusAmount: 2000,
      deductionAmount: 500,
      paymentMethod: 'BANK_TRANSFER',
      accountNumber: 'BRAC-2044-119023',
      notes: 'November salary + UI excellence bonus',
      sendEmailReceipt: true
    });
    expect(payRes.statusCode).toBe(201);
    expect(payRes.body.data.net_amount).toBe(59500);
    expect(payRes.body.data.receipt_number).toMatch(/^PAY-202611-\d{4}$/);

    // Account balance increased by net_amount
    const afterEmp = await queryOne('SELECT account_balance FROM employees WHERE id = 4');
    expect(Number(afterEmp.account_balance)).toBe(Number(beforeEmp.account_balance) + 59500);

    // Duplicate monthly salary for same employee & period is rejected
    const dup = await api(admin).post('/payroll/payments', {
      employeeId: 4,
      payPeriod: '2026-11',
      paymentType: 'MONTHLY_SALARY',
      baseAmount: 58000
    });
    expect(dup.statusCode).toBe(409);

    // Bonus payment for same period is allowed
    const bonus = await api(admin).post('/payroll/payments', {
      employeeId: 4,
      payPeriod: '2026-11',
      paymentType: 'BONUS',
      baseAmount: 5000,
      notes: 'Spot bonus'
    });
    expect(bonus.statusCode).toBe(201);

    // Check email outbox has itemized SALARY_RECEIPT email for Jane
    await flushOutbox();
    const emails = await query(
      `SELECT * FROM email_outbox WHERE to_email = ? AND event_type = 'SALARY_RECEIPT' ORDER BY id`,
      [ACCOUNTS.jane]
    );
    expect(emails.length).toBeGreaterThanOrEqual(2);
    expect(emails[0].subject).toContain(payRes.body.data.receipt_number);
    expect(emails[0].html_body).toContain('PAYMENT RECEIPT');
    expect(emails[0].html_body).toContain('59,500.00');
    expect(emails[0].status).toBe('SENT');
  });

  it('automatically credits monthly salary on the configured pay day and never double-pays', async () => {
    // Configure employee 5 (Alex) for payDay = 25, autoPayEnabled = true
    await api(admin).patch('/payroll/employees/5', {
      monthlySalary: 55000,
      payDay: 25,
      autoPayEnabled: true,
      paymentMethod: 'BKASH',
      accountNumber: '01711-000004'
    });

    // Before pay day (2027-03-20): Alex should NOT be paid yet
    const beforeRun = await processDueAutoPayments({ now: new Date(2027, 2, 20) });
    expect(beforeRun.processed.some((p) => p.employee_id === 5)).toBe(false);

    // On pay day (2027-03-25): Alex SHOULD be auto-credited and emailed receipt
    const onPayDay = await processDueAutoPayments({ now: new Date(2027, 2, 25) });
    const alexPayment = onPayDay.processed.find((p) => p.employee_id === 5);
    expect(alexPayment).toBeTruthy();
    expect(alexPayment.is_auto).toBe(1);
    expect(alexPayment.net_amount).toBe(55000);
    expect(alexPayment.pay_period).toBe('2027-03');

    // Running again later in the same month (2027-03-28) must NOT double-pay Alex
    const secondRun = await processDueAutoPayments({ now: new Date(2027, 2, 28) });
    expect(secondRun.processed.some((p) => p.employee_id === 5)).toBe(false);

    // Verify Alex received an email receipt in outbox
    const alexMail = await query(
      `SELECT * FROM email_outbox WHERE to_email = ? AND event_type = 'SALARY_RECEIPT' AND subject LIKE ?`,
      [ACCOUNTS.alex, `%${alexPayment.receipt_number}%`]
    );
    expect(alexMail).toHaveLength(1);
  });

  it('clamps pay day 31 to February last day so auto-pay never skips shorter months', async () => {
    await api(admin).patch('/payroll/employees/7', {
      monthlySalary: 48000,
      payDay: 31,
      autoPayEnabled: true,
      paymentMethod: 'NAGAD',
      accountNumber: '01711-000006'
    });

    // Feb 28, 2027 (non-leap year): payDay 31 clamps to 28 -> due!
    const febRun = await processDueAutoPayments({ now: new Date(2027, 1, 28) });
    const rahimPay = febRun.processed.find((p) => p.employee_id === 7);
    expect(rahimPay).toBeTruthy();
    expect(rahimPay.pay_period).toBe('2027-02');
  });

  it('scopes /payroll/my and receipt access strictly to the logged-in employee', async () => {
    const janePayroll = await api(jane).get('/payroll/my');
    expect(janePayroll.statusCode).toBe(200);
    expect(janePayroll.body.data.payments.length).toBeGreaterThanOrEqual(1);
    const janePaymentId = janePayroll.body.data.payments[0].id;

    // John cannot view Jane's receipt
    expect((await api(john).get(`/payroll/payments/${janePaymentId}`)).statusCode).toBe(403);
    // Jane can view her own receipt
    expect((await api(jane).get(`/payroll/payments/${janePaymentId}`)).statusCode).toBe(200);
  });
});
