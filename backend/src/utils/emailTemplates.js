/*
 * E-mail event catalogue and HTML/text rendering. Pure functions: no DB, no I/O.
 *
 * Every in-app notification type can also go out by e-mail; the super admin
 * can switch individual events off. "Required" events (password-reset links,
 * test messages) are always sent while e-mail is enabled.
 */

export const EMAIL_EVENTS = [
  { type: 'REGISTRATION', group: 'Accounts', label: 'New self-registration (to admins)', path: '/app/approvals' },
  { type: 'ACCOUNT_APPROVED', group: 'Accounts', label: 'Account approved', path: '/login' },
  { type: 'ACCOUNT_REJECTED', group: 'Accounts', label: 'Registration rejected', path: '/' },
  { type: 'ACCOUNT_CREATED', group: 'Accounts', label: 'Account created by an admin', path: '/login' },
  { type: 'ROLE_CHANGED', group: 'Accounts', label: 'Role changed', path: '/app' },
  { type: 'PASSWORD_RESET', group: 'Accounts', label: 'Password reset by an admin', path: '/login' },
  { type: 'PASSWORD_CHANGED', group: 'Accounts', label: 'Password changed via reset link', path: '/login' },
  { type: 'TASK_ASSIGNED', group: 'Tasks', label: 'Task assigned', path: '/app/tasks' },
  { type: 'TASK_UNASSIGNED', group: 'Tasks', label: 'Task taken away / reassigned', path: '/app/tasks' },
  { type: 'TASK_STARTED', group: 'Tasks', label: 'Work started (to admins)', path: '/app/tasks' },
  { type: 'TASK_REVIEW', group: 'Tasks', label: 'Submitted for review (to admins)', path: '/app/tasks' },
  { type: 'TASK_COMPLETED', group: 'Tasks', label: 'Task approved', path: '/app/tasks' },
  { type: 'TASK_CHANGES_REQUESTED', group: 'Tasks', label: 'Changes requested', path: '/app/tasks' },
  { type: 'TASK_CANCELLED', group: 'Tasks', label: 'Task cancelled', path: '/app/tasks' },
  { type: 'TASK_UPDATED', group: 'Tasks', label: 'Task edited', path: '/app/tasks' },
  { type: 'COMMENT', group: 'Collaboration', label: 'New comment', path: '/app/tasks' },
  { type: 'ATTACHMENT', group: 'Collaboration', label: 'Files attached', path: '/app/tasks' },
  { type: 'POINTS_AWARDED', group: 'Performance', label: 'Client & bonus points awarded', path: '/app/rankings' },
  { type: 'SALARY_RECEIPT', group: 'Payroll', label: 'Salary & payment receipt', path: '/app/salary' },
  { type: 'PASSWORD_RESET_LINK', group: 'System', label: 'Forgot-password link', required: true },
  { type: 'TEST', group: 'System', label: 'Test message', required: true }
];

const EVENT_BY_TYPE = new Map(EMAIL_EVENTS.map((e) => [e.type, e]));

/** Whether an event type should be e-mailed under the given list of disabled types. */
export const isEventEnabled = (type, disabledEvents = []) => {
  const event = EVENT_BY_TYPE.get(type);
  if (event?.required) return true;
  return !disabledEvents.includes(type);
};

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const joinUrl = (base, path) => `${String(base || '').replace(/\/+$/, '')}${path || ''}`;

/**
 * Builds { subject, text, html } for a message.
 * @param {object} p
 * @param {string} p.title    headline (also the subject)
 * @param {string} p.message  body paragraph
 * @param {string} p.type     event type (decides the default button link)
 * @param {string} p.appUrl   public URL of the frontend
 * @param {string} [p.name]   recipient's name for the greeting
 * @param {string} [p.actionUrl]   overrides the button link (absolute)
 * @param {string} [p.actionLabel]
 * @param {string} [p.footnote]
 */
export const renderEmail = ({ title, message, type, appUrl, name, actionUrl, actionLabel, footnote }) => {
  const event = EVENT_BY_TYPE.get(type);
  const link = actionUrl || joinUrl(appUrl, event?.path ?? '/app');
  const label = actionLabel || 'Open Smart Workflow';
  const greeting = name ? `Hi ${name},` : 'Hello,';
  const subject = `${title} · Smart Workflow`;

  const text = [greeting, '', message, '', `${label}: ${link}`, footnote ? `\n${footnote}` : '', '', '— Smart Workflow']
    .filter((line) => line !== undefined)
    .join('\n');

  const html = `<!doctype html>
<!-- Smart Workflow · crafted by Md Forid Sheikh · https://github.com/forid0000 -->
<html><body style="margin:0;padding:0;background:#f1f5f2;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f2;padding:32px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0">
        <tr><td style="background:#054f31;padding:20px 28px;color:#ffffff;font-size:17px;font-weight:700">
          <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;border-radius:7px;background:#12b76a;margin-right:8px">&#10003;</span>Smart Workflow
        </td></tr>
        <tr><td style="padding:28px">
          <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#0f172a">${escapeHtml(title)}</h1>
          <p style="margin:0 0 6px;font-size:15px;color:#334155">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#334155">${escapeHtml(message)}</p>
          <a href="${escapeHtml(link)}" style="display:inline-block;background:#039855;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:10px">${escapeHtml(label)}</a>
          ${footnote ? `<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#64748b">${escapeHtml(footnote)}</p>` : ''}
        </td></tr>
        <tr><td style="padding:16px 28px;border-top:1px solid #f1f5f9;font-size:12px;color:#94a3b8">
          You received this e-mail because of activity in Smart Workflow &amp; Task Allocation System.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return { subject, text, html };
};

const CURRENCY_SYMBOLS = { BDT: '৳', USD: '$', EUR: '€', GBP: '£', INR: '₹' };
const formatReceiptMoney = (amount, currency = 'BDT') => {
  const sym = CURRENCY_SYMBOLS[currency] || `${currency} `;
  const formatted = Number(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sym}${formatted}`;
};

const METHOD_LABELS = {
  BANK_TRANSFER: 'Bank Transfer',
  BKASH: 'bKash',
  NAGAD: 'Nagad',
  ROCKET: 'Rocket',
  CASH: 'Cash',
  CHECK: 'Cheque',
  OTHER: 'Other'
};

const TYPE_LABELS = {
  MONTHLY_SALARY: 'Monthly Salary',
  BONUS: 'Bonus',
  ADVANCE: 'Advance',
  REIMBURSEMENT: 'Reimbursement',
  ADJUSTMENT: 'Adjustment'
};

/**
 * Builds an itemized HTML & plain-text payment receipt e-mail.
 */
export const renderPaymentReceiptEmail = ({
  companyName = 'Smart Workflow',
  receiptNumber,
  employeeName,
  employeeCode,
  departmentName,
  jobPosition,
  payPeriod,
  paymentType = 'MONTHLY_SALARY',
  paymentMethod = 'BANK_TRANSFER',
  accountNumber,
  baseAmount = 0,
  bonusAmount = 0,
  deductionAmount = 0,
  netAmount = 0,
  currency = 'BDT',
  paidAt,
  isAuto = false,
  notes,
  appUrl
}) => {
  const typeLabel = TYPE_LABELS[paymentType] || paymentType;
  const methodLabel = METHOD_LABELS[paymentMethod] || paymentMethod;
  const netStr = formatReceiptMoney(netAmount, currency);
  const baseStr = formatReceiptMoney(baseAmount, currency);
  const bonusStr = formatReceiptMoney(bonusAmount, currency);
  const dedStr = formatReceiptMoney(deductionAmount, currency);
  const link = joinUrl(appUrl, '/app/salary');
  const subject = `Payment Receipt ${receiptNumber} · ${netStr} (${payPeriod}) · ${companyName}`;

  const text = [
    `Hi ${employeeName},`,
    '',
    `Your ${typeLabel.toLowerCase()} payment of ${netStr} for ${payPeriod} has been ${isAuto ? 'automatically credited' : 'processed'}.`,
    '',
    '--- PAYMENT RECEIPT ---',
    `Receipt No:      ${receiptNumber}`,
    `Company:         ${companyName}`,
    `Employee:        ${employeeName} (${employeeCode})`,
    departmentName ? `Department:      ${departmentName}` : null,
    jobPosition ? `Position:        ${jobPosition}` : null,
    `Pay Period:      ${payPeriod}`,
    `Payment Type:    ${typeLabel}`,
    `Payment Method:  ${methodLabel}`,
    accountNumber ? `Account:         ${accountNumber}` : null,
    `Base Amount:     ${baseStr}`,
    Number(bonusAmount) > 0 ? `Bonus:           +${bonusStr}` : null,
    Number(deductionAmount) > 0 ? `Deduction:       -${dedStr}` : null,
    `Net Amount Paid: ${netStr}`,
    `Date Paid:       ${paidAt}`,
    notes ? `Notes:           ${notes}` : null,
    '-----------------------',
    '',
    `View your salary & receipts: ${link}`,
    '',
    `— ${companyName}`
  ]
    .filter((line) => line !== null && line !== undefined)
    .join('\n');

  const rowHtml = (label, value, bold = false, color = '#0f172a') => `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:13px;color:#64748b">${escapeHtml(label)}</td>
      <td align="right" style="padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:13px;font-weight:${bold ? '700' : '600'};color:${color}">${escapeHtml(value)}</td>
    </tr>`;

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f1f5f2;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f2;padding:32px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0">
        <tr><td style="background:#054f31;padding:20px 28px;color:#ffffff">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="font-size:17px;font-weight:700;color:#ffffff">
                <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;border-radius:7px;background:#12b76a;margin-right:8px">&#10003;</span>${escapeHtml(companyName)}
              </td>
              <td align="right" style="font-size:12px;color:#a6f4c5;font-weight:600;letter-spacing:0.5px">PAYMENT RECEIPT</td>
            </tr>
          </table>
        </td></tr>
        <tr><td style="padding:28px">
          <p style="margin:0 0 6px;font-size:14px;color:#64748b">Hi ${escapeHtml(employeeName)},</p>
          <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#0f172a">${escapeHtml(netStr)} ${isAuto ? 'Auto-Credited' : 'Paid'}</h1>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569">
            Your ${escapeHtml(typeLabel.toLowerCase())} for <strong>${escapeHtml(payPeriod)}</strong> has been processed and credited to your account.
          </p>

          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px 20px;margin-bottom:22px">
            <table width="100%" cellpadding="0" cellspacing="0">
              ${rowHtml('Receipt Number', receiptNumber, true)}
              ${rowHtml('Employee', `${employeeName} (${employeeCode})`)}
              ${departmentName ? rowHtml('Department', departmentName) : ''}
              ${rowHtml('Pay Period', payPeriod)}
              ${rowHtml('Payment Type', `${typeLabel}${isAuto ? ' (Auto)' : ''}`)}
              ${rowHtml('Method', methodLabel)}
              ${accountNumber ? rowHtml('Account', accountNumber) : ''}
              ${rowHtml('Date Paid', paidAt)}
            </table>
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px">
              ${rowHtml('Base Amount', baseStr)}
              ${Number(bonusAmount) > 0 ? rowHtml('Bonus', `+${bonusStr}`, false, '#039855') : ''}
              ${Number(deductionAmount) > 0 ? rowHtml('Deductions', `-${dedStr}`, false, '#dc2626') : ''}
              <tr>
                <td style="padding:12px 0 2px;font-size:15px;font-weight:700;color:#0f172a">Net Amount Paid</td>
                <td align="right" style="padding:12px 0 2px;font-size:18px;font-weight:800;color:#039855">${escapeHtml(netStr)}</td>
              </tr>
            </table>
            ${notes ? `<p style="margin:12px 0 0;padding-top:10px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b"><strong>Note:</strong> ${escapeHtml(notes)}</p>` : ''}
          </div>

          <a href="${escapeHtml(link)}" style="display:inline-block;background:#039855;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:10px">View My Salary &amp; Receipts</a>
        </td></tr>
        <tr><td style="padding:16px 28px;border-top:1px solid #f1f5f9;font-size:12px;color:#94a3b8">
          Official payment receipt generated by ${escapeHtml(companyName)} Payroll · Smart Workflow.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return { subject, text, html };
};
