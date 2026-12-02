import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Banknote, CalendarClock, CreditCard, Receipt, Wallet } from 'lucide-react'
import { payrollApi } from '../../lib/endpoints'
import { formatDateTime, formatMoney, ordinal, PAYMENT_METHOD_META, PAYMENT_TYPE_META } from '../../lib/format'
import { Badge, Button, Card, CardHeader, EmptyState, PageHeader, QueryView, Skeleton, StatCard } from '../../components/ui'
import ReceiptModal from './ReceiptModal'

export default function MySalaryPage() {
  const [viewing, setViewing] = useState(null)
  const query = useQuery({ queryKey: ['my-payroll'], queryFn: payrollApi.my })

  return (
    <div>
      <PageHeader title="My Salary & Receipts" description="Your monthly salary setup, credited account balance, and official payment receipts." />

      <QueryView
        query={query}
        loader={
          <div className="space-y-6">
            <Skeleton className="h-36" />
            <Skeleton className="h-64" />
          </div>
        }
      >
        {(data) => <MySalaryBody data={data} viewing={viewing} setViewing={setViewing} />}
      </QueryView>
    </div>
  )
}

function MySalaryBody({ data, viewing, setViewing }) {
  const { settings, profile, payments } = data
  const currency = settings.currency || 'BDT'

  return (
    <div className="space-y-6">
      <div className="overflow-hidden rounded-2xl bg-gradient-to-br from-brand-800 to-brand-950 p-6 text-white shadow-sm sm:p-8">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-wider text-brand-200 uppercase">Account Balance (Credited)</p>
            <p className="mt-1 text-3xl font-extrabold tabular-nums sm:text-4xl">{formatMoney(profile.account_balance, currency)}</p>
            <p className="mt-2 text-sm text-brand-100/80">
              {profile.full_name} · {profile.employee_code} · {profile.department_name || profile.job_position}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 rounded-2xl bg-white/10 p-4 ring-1 ring-white/15">
            <div>
              <p className="text-xs text-brand-100/70">Monthly Salary</p>
              <p className="text-lg font-bold tabular-nums">{formatMoney(profile.monthly_salary, currency)}</p>
            </div>
            <div>
              <p className="text-xs text-brand-100/70">Pay Schedule</p>
              <p className="text-lg font-bold">
                {ordinal(profile.effective_pay_day)} / mo
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label="Payment Method"
          value={PAYMENT_METHOD_META[profile.payment_method] || profile.payment_method}
          icon={CreditCard}
          tone="blue"
          hint={profile.account_number || 'No account number on file'}
        />
        <StatCard
          label="Auto-Deposit Status"
          value={profile.auto_pay_enabled && settings.globalAutoPayEnabled ? 'Active' : 'Manual'}
          icon={CalendarClock}
          tone={profile.auto_pay_enabled && settings.globalAutoPayEnabled ? 'green' : 'amber'}
          hint={`Scheduled on the ${ordinal(profile.effective_pay_day)} of each month`}
        />
        <StatCard
          label="Receipts Received"
          value={payments.length}
          icon={Wallet}
          tone="violet"
          hint={profile.last_paid_at ? `Last paid ${formatDateTime(profile.last_paid_at)}` : 'No payouts yet'}
        />
      </div>

      <Card padded={false} className="overflow-hidden">
        <div className="border-b border-slate-100 p-5">
          <CardHeader title="Payment Receipts" description="Click any receipt to view details or print a PDF copy." icon={Banknote} className="mb-0" />
        </div>
        {payments.length === 0 ? (
          <EmptyState icon={Receipt} title="No payment receipts yet" description="Your monthly salary and bonus receipts will appear here." className="py-12" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Receipt #</th>
                  <th>Period</th>
                  <th>Type</th>
                  <th>Method &amp; Account</th>
                  <th>Net Paid</th>
                  <th>Date</th>
                  <th className="text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => {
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
                      <td className="font-mono text-xs text-slate-700">{p.pay_period}</td>
                      <td>
                        <Badge tone={typeMeta.tone}>{typeMeta.label}</Badge>
                      </td>
                      <td>
                        <span className="block text-xs font-semibold text-slate-700">{PAYMENT_METHOD_META[p.payment_method] || p.payment_method}</span>
                        <span className="block font-mono text-xs text-slate-500">{p.account_number || '—'}</span>
                      </td>
                      <td className="font-bold text-emerald-700 tabular-nums">{formatMoney(p.net_amount, p.currency || currency)}</td>
                      <td className="whitespace-nowrap text-xs text-slate-500">{formatDateTime(p.paid_at)}</td>
                      <td className="text-right">
                        <Button size="xs" variant="secondary" icon={Receipt} onClick={() => setViewing(p)}>
                          View / Print
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {viewing && <ReceiptModal payment={viewing} companyName={settings.companyName} onClose={() => setViewing(null)} />}
    </div>
  )
}
