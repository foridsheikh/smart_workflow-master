import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
  Banknote,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Download,
  Mail,
  Play,
  Plus,
  Receipt,
  Save,
  Settings2,
  SlidersHorizontal,
  TriangleAlert,
  Users,
  Wallet,
} from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { payrollApi } from '../../lib/endpoints'
import { exportCsv } from '../../lib/csv'
import { currentPayPeriod, formatDateTime, formatMoney, ordinal, PAYMENT_METHOD_META, PAYMENT_TYPE_META } from '../../lib/format'
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  FormError,
  Input,
  Modal,
  PageHeader,
  QueryView,
  SearchInput,
  Select,
  Skeleton,
  StatCard,
  Tabs,
  Textarea,
  Toggle,
} from '../../components/ui'
import ReceiptModal from './ReceiptModal'

const TABS = [
  { value: 'employees', label: 'Employees & Salaries' },
  { value: 'history', label: 'Payment History & Receipts' },
  { value: 'settings', label: 'Auto-Pay Schedule & Settings' },
]

const CURRENCIES = ['BDT', 'USD', 'EUR', 'GBP', 'INR']
const METHODS = Object.entries(PAYMENT_METHOD_META)
const TYPES = Object.entries(PAYMENT_TYPE_META)

export default function PayrollPage() {
  const { isSuperAdmin } = useAuth()
  const [tab, setTab] = useState('employees')
  const [payingEmployee, setPayingEmployee] = useState(null)
  const [editingEmployee, setEditingEmployee] = useState(null)
  const [viewingPayment, setViewingPayment] = useState(null)

  const overview = useQuery({ queryKey: ['payroll-overview'], queryFn: payrollApi.overview })

  return (
    <div>
      <PageHeader
        title="Money Management & Payroll"
        description="Configure monthly employee salaries, automate scheduled payouts, track every payment, and email receipts."
        actions={
          overview.data && (
            <Button icon={Plus} onClick={() => setPayingEmployee({ employee: null })}>
              Record payment
            </Button>
          )
        }
      />

      <QueryView
        query={overview}
        loader={
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-28" />
              ))}
            </div>
            <Skeleton className="h-96" />
          </div>
        }
      >
        {(data) => (
          <PayrollBody
            data={data}
            tab={tab}
            setTab={setTab}
            isSuperAdmin={isSuperAdmin}
            onPay={(employee) => setPayingEmployee({ employee })}
            onConfigure={setEditingEmployee}
            onViewReceipt={setViewingPayment}
          />
        )}
      </QueryView>

      {payingEmployee && overview.data && (
        <PayEmployeeModal
          employees={overview.data.employees}
          currency={overview.data.settings.currency}
          initialEmployee={payingEmployee.employee}
          onClose={() => setPayingEmployee(null)}
        />
      )}

      {editingEmployee && overview.data && (
        <ConfigureEmployeeModal
          employee={editingEmployee}
          currency={overview.data.settings.currency}
          defaultPayDay={overview.data.settings.default_pay_day}
          onClose={() => setEditingEmployee(null)}
        />
      )}

      {viewingPayment && (
        <ReceiptModal
          payment={viewingPayment}
          companyName={overview.data?.settings?.company_name}
          isAdmin
          onClose={() => setViewingPayment(null)}
        />
      )}
    </div>
  )
}

function PayrollBody({ data, tab, setTab, isSuperAdmin, onPay, onConfigure, onViewReceipt }) {
  const { settings, stats, employees, recentPayments } = data
  const currency = settings.currency || 'BDT'

  return (
    <div className="space-y-6">
      {!stats.emailEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="flex items-center gap-2">
            <TriangleAlert className="size-4 shrink-0" />
            E-mail delivery is currently disabled, so payment receipts are saved in-app only.
          </span>
          {isSuperAdmin && (
            <Button size="xs" variant="secondary" to="/app/settings/email">
              Open E-mail Settings
            </Button>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          label={`Paid (${stats.currentPeriod})`}
          value={formatMoney(stats.paidThisMonth, currency)}
          icon={Banknote}
          tone="green"
          hint={`${stats.paymentsThisMonthCount} payment(s) this month`}
        />
        <StatCard
          label="Monthly Payroll Total"
          value={formatMoney(stats.monthlyCommitment, currency)}
          icon={Wallet}
          tone="blue"
          hint={`${stats.configuredEmployeesCount} staff with salary set`}
        />
        <StatCard
          label="Auto-Pay Schedule"
          value={settings.auto_pay_enabled ? `${ordinal(stats.defaultPayDay)} of month` : 'Paused'}
          icon={CalendarClock}
          tone={settings.auto_pay_enabled ? 'violet' : 'amber'}
          hint={`${stats.autoPayEmployeesCount} enrolled · ${stats.dueAutoPayCount} due now`}
        />
        <StatCard
          label="Total Disbursed"
          value={formatMoney(stats.totalPaidAllTime, currency)}
          icon={Receipt}
          tone="brand"
          hint={`${stats.totalPaymentsCount} total receipts`}
        />
      </div>

      <Tabs tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'employees' && (
        <EmployeesPayrollTab
          employees={employees}
          currency={currency}
          recentPayments={recentPayments}
          onPay={onPay}
          onConfigure={onConfigure}
          onViewReceipt={onViewReceipt}
        />
      )}

      {tab === 'history' && <PaymentHistoryTab currency={currency} onViewReceipt={onViewReceipt} />}

      {tab === 'settings' && <PayrollSettingsTab key={settings.updated_at} settings={settings} stats={stats} />}
    </div>
  )
}

function EmployeesPayrollTab({ employees, currency, recentPayments, onPay, onConfigure, onViewReceipt }) {
  const [search, setSearch] = useState('')
  const paymentById = useMemo(() => new Map(recentPayments.map((p) => [p.id, p])), [recentPayments])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return employees
    return employees.filter(
      (e) =>
        e.full_name.toLowerCase().includes(q) ||
        e.employee_code.toLowerCase().includes(q) ||
        (e.department_name || '').toLowerCase().includes(q),
    )
  }, [employees, search])

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Employee Salary &amp; Account Setup</h2>
          <p className="text-sm text-slate-500">Set monthly salary, account number, payment method, and monthly auto-pay day.</p>
        </div>
        <SearchInput value={search} onChange={setSearch} placeholder="Search employee…" className="sm:w-64" />
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={Users} title="No employees found" className="py-12" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Monthly Salary</th>
                <th>Pay Day</th>
                <th>Method &amp; Account</th>
                <th>Auto-Pay</th>
                <th>Credited Balance</th>
                <th>This Month</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((e) => {
                const paidPayment = e.current_month_payment_id ? paymentById.get(e.current_month_payment_id) : null
                return (
                  <tr key={e.employee_id}>
                    <td>
                      <Link to={`/app/employees/${e.employee_id}`} className="flex items-center gap-2.5 font-semibold text-slate-900 hover:text-brand-700">
                        <Avatar name={e.full_name} src={e.avatar_url} size="xs" />
                        <div>
                          <span className="block">{e.full_name}</span>
                          <span className="block text-xs font-normal text-slate-500">
                            {e.employee_code} · {e.department_name || e.job_position}
                          </span>
                        </div>
                      </Link>
                    </td>
                    <td className="font-semibold text-slate-900 tabular-nums">
                      {Number(e.monthly_salary) > 0 ? formatMoney(e.monthly_salary, currency) : <span className="text-slate-400">Not set</span>}
                    </td>
                    <td className="whitespace-nowrap text-slate-700">
                      {ordinal(e.effective_pay_day)}
                      {e.pay_day ? <span className="ml-1 text-xs text-slate-400">(custom)</span> : <span className="ml-1 text-xs text-slate-400">(default)</span>}
                    </td>
                    <td>
                      <p className="text-xs font-semibold text-slate-700">{PAYMENT_METHOD_META[e.payment_method] || e.payment_method}</p>
                      <p className="font-mono text-xs text-slate-500">{e.account_number || 'No account set'}</p>
                    </td>
                    <td>
                      {e.auto_pay_enabled ? (
                        <Badge tone="green" dot>
                          Auto ON
                        </Badge>
                      ) : (
                        <Badge tone="slate">Manual</Badge>
                      )}
                    </td>
                    <td className="font-semibold text-brand-700 tabular-nums">{formatMoney(e.account_balance, currency)}</td>
                    <td>
                      {e.current_month_payment_id ? (
                        paidPayment ? (
                          <button
                            type="button"
                            onClick={() => onViewReceipt(paidPayment)}
                            className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-600/20 hover:bg-emerald-100"
                          >
                            <CheckCircle2 className="size-3.5" /> Paid
                          </button>
                        ) : (
                          <Badge tone="green">Paid</Badge>
                        )
                      ) : (
                        <Badge tone="amber">Pending</Badge>
                      )}
                    </td>
                    <td className="text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button size="xs" variant="secondary" icon={SlidersHorizontal} onClick={() => onConfigure(e)}>
                          Setup
                        </Button>
                        <Button size="xs" icon={Banknote} onClick={() => onPay(e)}>
                          Pay
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function PaymentHistoryTab({ currency, onViewReceipt }) {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [payPeriod, setPayPeriod] = useState('')
  const [paymentType, setPaymentType] = useState('')

  const payments = useQuery({
    queryKey: ['payroll-payments', payPeriod, paymentType, search],
    queryFn: () =>
      payrollApi.payments({
        payPeriod: payPeriod || undefined,
        paymentType: paymentType || undefined,
        search: search.trim() || undefined,
      }),
  })

  const resend = useMutation({
    mutationFn: (id) => payrollApi.resendReceipt(id),
    onSuccess: (res) => {
      toast.success(res.message)
      queryClient.invalidateQueries({ queryKey: ['payroll-payments'] })
      queryClient.invalidateQueries({ queryKey: ['email-outbox'] })
    },
    onError: (e) => toast.error(e.message),
  })

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-slate-100 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2.5">
          <SearchInput value={search} onChange={setSearch} placeholder="Receipt #, employee, note…" className="w-60" />
          <Input
            type="month"
            value={payPeriod}
            onChange={(e) => setPayPeriod(e.target.value)}
            aria-label="Pay period"
            className="w-40"
          />
          <Select value={paymentType} onChange={(e) => setPaymentType(e.target.value)} className="w-44" aria-label="Payment type">
            <option value="">All payment types</option>
            {TYPES.map(([val, meta]) => (
              <option key={val} value={val}>
                {meta.label}
              </option>
            ))}
          </Select>
        </div>
        <Button
          variant="secondary"
          size="sm"
          icon={Download}
          disabled={!payments.data?.length}
          onClick={() => exportCsv('payroll-payments', payments.data)}
        >
          Export CSV
        </Button>
      </div>

      {payments.isPending ? (
        <div className="space-y-2 p-5">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : !payments.data?.length ? (
        <EmptyState icon={Receipt} title="No payments recorded yet" description="Pay an employee manually or enable monthly auto-payroll." className="py-12" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Receipt #</th>
                <th>Employee</th>
                <th>Period</th>
                <th>Type</th>
                <th>Method / Account</th>
                <th>Net Paid</th>
                <th>E-mail Receipt</th>
                <th>Date</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.data.map((p) => {
                const typeMeta = PAYMENT_TYPE_META[p.payment_type] || { label: p.payment_type, tone: 'slate' }
                return (
                  <tr key={p.id}>
                    <td className="font-mono text-xs font-semibold text-slate-900">
                      {p.receipt_number}
                      {Boolean(p.is_auto) && (
                        <Badge tone="violet" className="ml-1.5">
                          Auto
                        </Badge>
                      )}
                    </td>
                    <td>
                      <div className="flex items-center gap-2">
                        <Avatar name={p.employee_name} src={p.avatar_url} size="xs" />
                        <div>
                          <span className="block font-semibold text-slate-900">{p.employee_name}</span>
                          <span className="block text-xs text-slate-500">{p.employee_code}</span>
                        </div>
                      </div>
                    </td>
                    <td className="font-mono text-xs text-slate-700">{p.pay_period}</td>
                    <td>
                      <Badge tone={typeMeta.tone}>{typeMeta.label}</Badge>
                    </td>
                    <td>
                      <span className="block text-xs font-semibold text-slate-700">{PAYMENT_METHOD_META[p.payment_method] || p.payment_method}</span>
                      <span className="block font-mono text-xs text-slate-500">{p.account_number || '—'}</span>
                    </td>
                    <td className="font-bold text-emerald-700 tabular-nums">{formatMoney(p.net_amount, p.currency || currency)}</td>
                    <td>
                      {p.email_status ? (
                        <Badge tone={p.email_status === 'SENT' ? 'green' : p.email_status === 'FAILED' ? 'red' : 'amber'}>
                          {p.email_status}
                        </Badge>
                      ) : (
                        <span className="text-xs text-slate-400">Not sent</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-xs text-slate-500">{formatDateTime(p.paid_at)}</td>
                    <td className="text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button size="xs" variant="secondary" icon={Receipt} onClick={() => onViewReceipt(p)}>
                          Receipt
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          icon={Mail}
                          loading={resend.isPending && resend.variables === p.id}
                          onClick={() => resend.mutate(p.id)}
                          title="Send / Resend e-mail receipt"
                        >
                          Email
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function PayrollSettingsTab({ settings, stats }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState({
    autoPayEnabled: Boolean(settings.auto_pay_enabled),
    defaultPayDay: String(settings.default_pay_day || 1),
    currency: settings.currency || 'BDT',
    companyName: settings.company_name || 'Smart Workflow',
    sendReceiptEmail: Boolean(settings.send_receipt_email),
  })

  const save = useMutation({
    mutationFn: () =>
      payrollApi.updateSettings({
        ...form,
        defaultPayDay: Number(form.defaultPayDay),
      }),
    onSuccess: (res) => {
      toast.success(res.message)
      queryClient.invalidateQueries({ queryKey: ['payroll-overview'] })
    },
  })

  const runNow = useMutation({
    mutationFn: payrollApi.runAuto,
    onSuccess: (res) => {
      toast.success(res.message)
      queryClient.invalidateQueries({ queryKey: ['payroll-overview'] })
      queryClient.invalidateQueries({ queryKey: ['payroll-payments'] })
      queryClient.invalidateQueries({ queryKey: ['email-outbox'] })
    },
    onError: (e) => toast.error(e.message),
  })

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader
          icon={Settings2}
          title="Monthly Auto-Pay Schedule & Currency"
          description="Set the default day of the month when employee salaries are automatically credited to their accounts."
        />
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <FormError error={save.error} />
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <Toggle
              checked={form.autoPayEnabled}
              onChange={(autoPayEnabled) => setForm({ ...form, autoPayEnabled })}
              label="Enable monthly automatic salary payout"
              description="When ON, employees with Auto-Pay enabled automatically receive their monthly salary on their scheduled pay day and get an e-mail receipt."
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Default pay day of month (1–31)" hint="Clamped to month end (e.g. 28th in Feb)">
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={1}
                  max={31}
                  value={form.defaultPayDay}
                  onChange={(e) => setForm({ ...form, defaultPayDay: e.target.value })}
                />
              )}
            </Field>
            <Field label="Currency">
              {(id) => (
                <Select id={id} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Company name on receipts">
              {(id) => <Input id={id} value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} />}
            </Field>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <Toggle
              checked={form.sendReceiptEmail}
              onChange={(sendReceiptEmail) => setForm({ ...form, sendReceiptEmail })}
              label="Automatically e-mail payment receipts"
              description="Uses your configured SMTP / E-mail Settings to send an itemized payment receipt on every salary payout."
            />
          </div>

          <div className="flex justify-end">
            <Button type="submit" icon={Save} loading={save.isPending}>
              Save schedule settings
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader icon={CalendarClock} title="Run Auto-Payroll" description="Background worker checks every minute, or run due payments right now." />
        <div className="space-y-4 text-sm text-slate-600">
          <div className="rounded-xl bg-slate-50 p-4 space-y-2">
            <div className="flex justify-between">
              <span>Current period</span>
              <span className="font-mono font-semibold text-slate-900">{stats.currentPeriod}</span>
            </div>
            <div className="flex justify-between">
              <span>Enrolled employees</span>
              <span className="font-semibold text-slate-900">{stats.autoPayEmployeesCount}</span>
            </div>
            <div className="flex justify-between">
              <span>Due today / overdue</span>
              <span className="font-bold text-brand-700">{stats.dueAutoPayCount}</span>
            </div>
          </div>
          <Button variant="secondary" icon={Play} className="w-full" loading={runNow.isPending} onClick={() => runNow.mutate()}>
            Process due auto-payments now
          </Button>
          <p className="text-xs text-slate-500">
            Duplicate protection: employees already paid their monthly salary for {stats.currentPeriod} will never be paid twice in the same month.
          </p>
        </div>
      </Card>
    </div>
  )
}

function ConfigureEmployeeModal({ employee, currency, defaultPayDay, onClose }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState({
    monthlySalary: String(employee.monthly_salary || 0),
    payDay: employee.pay_day ? String(employee.pay_day) : '',
    autoPayEnabled: Boolean(employee.auto_pay_enabled),
    paymentMethod: employee.payment_method || 'BANK_TRANSFER',
    accountNumber: employee.account_number || '',
  })

  const mutation = useMutation({
    mutationFn: () =>
      payrollApi.updateEmployee(employee.employee_id, {
        monthlySalary: Number(form.monthlySalary || 0),
        payDay: form.payDay ? Number(form.payDay) : null,
        autoPayEnabled: form.autoPayEnabled,
        paymentMethod: form.paymentMethod,
        accountNumber: form.accountNumber.trim() || null,
      }),
    onSuccess: (res) => {
      toast.success(res.message)
      queryClient.invalidateQueries({ queryKey: ['payroll-overview'] })
      queryClient.invalidateQueries({ queryKey: ['employee'] })
      onClose()
    },
  })

  return (
    <Modal
      open
      onClose={onClose}
      title={`Salary Setup · ${employee.full_name}`}
      description={`${employee.employee_code} · ${employee.department_name || employee.job_position}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="emp-payroll-form" loading={mutation.isPending}>
            Save setup
          </Button>
        </>
      }
    >
      <form
        id="emp-payroll-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          mutation.mutate()
        }}
      >
        <FormError error={mutation.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`Monthly salary (${currency})`} required>
            {(id) => <Input id={id} type="number" min={0} step="0.01" value={form.monthlySalary} onChange={(e) => setForm({ ...form, monthlySalary: e.target.value })} />}
          </Field>
          <Field label="Custom pay day (1–31)" hint={`Leave blank to use global default (${ordinal(defaultPayDay)})`}>
            {(id) => <Input id={id} type="number" min={1} max={31} placeholder={`Default: ${defaultPayDay}`} value={form.payDay} onChange={(e) => setForm({ ...form, payDay: e.target.value })} />}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Payment method">
            {(id) => (
              <Select id={id} value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })}>
                {METHODS.map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Account / Wallet number">
            {(id) => (
              <div className="relative">
                <CreditCard className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
                <Input id={id} className="pl-9" placeholder="e.g. DBBL-1012-884321" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />
              </div>
            )}
          </Field>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <Toggle
            checked={form.autoPayEnabled}
            onChange={(autoPayEnabled) => setForm({ ...form, autoPayEnabled })}
            label="Enroll in automatic monthly salary"
            description="Credits salary automatically on the scheduled date and emails a receipt."
          />
        </div>
      </form>
    </Modal>
  )
}

function PayEmployeeModal({ employees, currency, initialEmployee, onClose }) {
  const queryClient = useQueryClient()
  const first = initialEmployee || employees[0]
  const [form, setForm] = useState({
    employeeId: first ? String(first.employee_id) : '',
    payPeriod: currentPayPeriod(),
    paymentType: 'MONTHLY_SALARY',
    baseAmount: first ? String(first.monthly_salary || 0) : '0',
    bonusAmount: '0',
    deductionAmount: '0',
    paymentMethod: first?.payment_method || 'BANK_TRANSFER',
    accountNumber: first?.account_number || '',
    notes: '',
    sendEmailReceipt: true,
  })

  const onEmployeeChange = (e) => {
    const empId = e.target.value
    const emp = employees.find((x) => String(x.employee_id) === empId)
    setForm((f) => ({
      ...f,
      employeeId: empId,
      baseAmount: f.paymentType === 'MONTHLY_SALARY' && emp ? String(emp.monthly_salary || 0) : f.baseAmount,
      paymentMethod: emp?.payment_method || f.paymentMethod,
      accountNumber: emp?.account_number || '',
    }))
  }

  const net = Number(form.baseAmount || 0) + Number(form.bonusAmount || 0) - Number(form.deductionAmount || 0)

  const mutation = useMutation({
    mutationFn: () =>
      payrollApi.createPayment({
        employeeId: Number(form.employeeId),
        payPeriod: form.payPeriod,
        paymentType: form.paymentType,
        baseAmount: Number(form.baseAmount || 0),
        bonusAmount: Number(form.bonusAmount || 0),
        deductionAmount: Number(form.deductionAmount || 0),
        paymentMethod: form.paymentMethod,
        accountNumber: form.accountNumber.trim() || null,
        notes: form.notes.trim() || null,
        sendEmailReceipt: form.sendEmailReceipt,
      }),
    onSuccess: (res) => {
      toast.success(res.message)
      queryClient.invalidateQueries({ queryKey: ['payroll-overview'] })
      queryClient.invalidateQueries({ queryKey: ['payroll-payments'] })
      queryClient.invalidateQueries({ queryKey: ['email-outbox'] })
      onClose()
    },
  })

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Record Salary / Payment"
      description="Credits the employee's account balance and optionally emails an itemized payment receipt."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="pay-employee-form" loading={mutation.isPending} disabled={!form.employeeId || net <= 0}>
            Pay {net > 0 ? formatMoney(net, currency) : ''}
          </Button>
        </>
      }
    >
      <form
        id="pay-employee-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          mutation.mutate()
        }}
      >
        <FormError error={mutation.error} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Employee" required className="sm:col-span-2">
            {(id) => (
              <Select id={id} value={form.employeeId} onChange={onEmployeeChange}>
                {employees.map((e) => (
                  <option key={e.employee_id} value={e.employee_id}>
                    {e.full_name} ({e.employee_code})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Pay period" required>
            {(id) => <Input id={id} type="month" value={form.payPeriod} onChange={(e) => setForm({ ...form, payPeriod: e.target.value })} />}
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Payment type">
            {(id) => (
              <Select id={id} value={form.paymentType} onChange={(e) => setForm({ ...form, paymentType: e.target.value })}>
                {TYPES.map(([val, meta]) => (
                  <option key={val} value={val}>
                    {meta.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Method">
            {(id) => (
              <Select id={id} value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })}>
                {METHODS.map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Account / Wallet">
            {(id) => <Input id={id} value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} placeholder="Account or mobile no." />}
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={`Base amount (${currency})`} required>
            {(id) => <Input id={id} type="number" min={0} step="0.01" value={form.baseAmount} onChange={(e) => setForm({ ...form, baseAmount: e.target.value })} />}
          </Field>
          <Field label={`Bonus (${currency})`}>
            {(id) => <Input id={id} type="number" min={0} step="0.01" value={form.bonusAmount} onChange={(e) => setForm({ ...form, bonusAmount: e.target.value })} />}
          </Field>
          <Field label={`Deduction (${currency})`}>
            {(id) => <Input id={id} type="number" min={0} step="0.01" value={form.deductionAmount} onChange={(e) => setForm({ ...form, deductionAmount: e.target.value })} />}
          </Field>
        </div>

        <div className="flex items-center justify-between rounded-xl bg-emerald-50 px-4 py-3 text-sm">
          <span className="font-semibold text-emerald-900">Net Payment Total</span>
          <span className="text-lg font-extrabold text-emerald-700 tabular-nums">{formatMoney(Math.max(0, net), currency)}</span>
        </div>

        <Field label="Notes (optional)">
          {(id) => <Textarea id={id} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="e.g. Monthly salary + performance bonus" />}
        </Field>

        <Toggle
          checked={form.sendEmailReceipt}
          onChange={(sendEmailReceipt) => setForm({ ...form, sendEmailReceipt })}
          label="Send payment receipt to employee's e-mail"
          description="Sends an itemized receipt through your configured SMTP server."
        />
      </form>
    </Modal>
  )
}
