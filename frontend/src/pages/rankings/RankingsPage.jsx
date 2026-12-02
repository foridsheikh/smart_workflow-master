import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Award, CheckCircle2, Clock, Crown, Download, Medal, Plus, Sparkles, Trash2, Trophy } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { departmentsApi, employeesApi, projectsApi, rankingsApi } from '../../lib/endpoints'
import { exportCsv } from '../../lib/csv'
import { hours, ordinal, timeAgo } from '../../lib/format'
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  FormError,
  IconButton,
  Input,
  Modal,
  PageHeader,
  ProgressBar,
  QueryView,
  Select,
  Skeleton,
  Tabs,
  Textarea,
  cn,
  useConfirm,
} from '../../components/ui'

const PERIOD_TABS = [
  { value: 'daily', label: 'Today (Daily)' },
  { value: 'weekly', label: 'Last 7 days' },
  { value: 'monthly', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
]

const MEDAL_STYLE = {
  1: {
    ring: 'ring-2 ring-amber-400/70 bg-gradient-to-b from-amber-50/90 via-white to-white',
    badge: 'bg-amber-400 text-amber-950',
    icon: Crown,
    label: '1st Place',
  },
  2: {
    ring: 'ring-1 ring-slate-300 bg-gradient-to-b from-slate-50 via-white to-white',
    badge: 'bg-slate-200 text-slate-800',
    icon: Medal,
    label: '2nd Place',
  },
  3: {
    ring: 'ring-1 ring-orange-300/80 bg-gradient-to-b from-orange-50/70 via-white to-white',
    badge: 'bg-orange-200 text-orange-950',
    icon: Award,
    label: '3rd Place',
  },
}

const SOURCE_META = {
  TASK_COMPLETION: { label: 'Task Completed', tone: 'green' },
  CLIENT_WORK: { label: 'Client Work', tone: 'brand' },
  BONUS: { label: 'Bonus', tone: 'violet' },
  ADJUSTMENT: { label: 'Adjustment', tone: 'amber' },
}

export default function RankingsPage() {
  const { isAdmin } = useAuth()
  const [period, setPeriod] = useState('weekly')
  const [departmentId, setDepartmentId] = useState('')
  const [awarding, setAwarding] = useState(false)

  const departments = useQuery({ queryKey: ['departments'], queryFn: departmentsApi.list })
  const leaderboard = useQuery({
    queryKey: ['rankings', period, departmentId],
    queryFn: () => rankingsApi.leaderboard({ period, departmentId: departmentId || undefined }),
  })

  return (
    <div>
      <PageHeader
        title="Employee Rankings"
        description="Automatic 1st, 2nd, 3rd leaderboard driven by client work points, completed tasks, on-time delivery, and logged hours."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              icon={Download}
              disabled={!leaderboard.data?.rankings?.length}
              onClick={() => exportCsv(`rankings-${period}`, leaderboard.data?.rankings)}
            >
              Export CSV
            </Button>
            {isAdmin && (
              <Button icon={Plus} onClick={() => setAwarding(true)}>
                Award client points
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs tabs={PERIOD_TABS} value={period} onChange={setPeriod} />
        <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className="sm:w-56" aria-label="Department">
          <option value="">All departments</option>
          {departments.data?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </Select>
      </div>

      <QueryView
        query={leaderboard}
        loader={
          <div className="space-y-6">
            <div className="grid gap-4 md:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-52" />
              ))}
            </div>
            <Skeleton className="h-72" />
          </div>
        }
      >
        {(data) => <LeaderboardBody data={data} isAdmin={isAdmin} />}
      </QueryView>

      {isAdmin && <AwardPointsModal open={awarding} onClose={() => setAwarding(false)} />}
    </div>
  )
}

function LeaderboardBody({ data, isAdmin }) {
  const queryClient = useQueryClient()
  const [confirm, confirmDialog] = useConfirm()
  const { podium, rankings, myRank, recentAwards, formula } = data

  const deleteAward = useMutation({
    mutationFn: (id) => rankingsApi.deletePoints(id),
    onSuccess: () => {
      toast.success('Point entry removed')
      queryClient.invalidateQueries({ queryKey: ['rankings'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard'] })
    },
    onError: (e) => toast.error(e.message),
  })

  const onDeleteAward = async (item) => {
    const ok = await confirm({
      title: 'Remove point entry?',
      message: `Remove ${item.points} points from ${item.employee_name}? Rankings will recalculate immediately.`,
      confirmLabel: 'Remove',
      tone: 'danger',
    })
    if (ok) deleteAward.mutate(item.id)
  }

  // Display 2nd, 1st, 3rd on wide screens for classic podium feel when 3 exist
  const podiumOrdered = podium.length === 3 ? [podium[1], podium[0], podium[2]] : podium

  return (
    <div className="space-y-6">
      {confirmDialog}

      {myRank && (
        <div className="flex flex-col gap-4 rounded-2xl bg-gradient-to-r from-brand-800 to-brand-950 p-5 text-white shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-white/15 text-2xl font-extrabold ring-1 ring-white/20">
              #{myRank.rank}
            </div>
            <div>
              <p className="text-xs font-semibold tracking-wider text-brand-200 uppercase">Your Current Position</p>
              <p className="text-lg font-bold">
                {ordinal(myRank.rank)} place · {myRank.total_score} score pts
              </p>
              <p className="text-xs text-brand-100/80">
                {myRank.total_points} client/task pts · {myRank.completed_tasks} completed · {hours(myRank.hours_logged)} logged
              </p>
            </div>
          </div>
          <Badge tone="green" className="self-start sm:self-center">
            Auto-ranked live
          </Badge>
        </div>
      )}

      {/* Scoring Formula Banner */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 shadow-sm">
        <span className="flex items-center gap-1.5 font-semibold text-slate-800">
          <Sparkles className="size-4 text-brand-600" /> Auto-Rank Formula:
        </span>
        <span>Client &amp; Task Points ({formula.taskAndClientPoints})</span>
        <span>+ Logged Hours (×{formula.hoursLoggedMultiplier} pts/hr)</span>
        <span>+ On-Time Completion (+{formula.onTimeBonusPerTask} pts/task)</span>
      </div>

      {/* Top 3 Podium */}
      {rankings.length === 0 ? (
        <Card>
          <EmptyState icon={Trophy} title="No employees to rank" description="No active employees matched this filter." />
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3 md:items-end">
            {podiumOrdered.map((r) => {
              const meta = MEDAL_STYLE[r.rank] || MEDAL_STYLE[3]
              const MedalIcon = meta.icon
              const isFirst = r.rank === 1
              return (
                <Card key={r.employee_id} className={cn('relative overflow-hidden transition', meta.ring, isFirst && 'md:-translate-y-2 md:shadow-md')}>
                  <div className="flex items-center justify-between">
                    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold', meta.badge)}>
                      <MedalIcon className="size-3.5" /> {meta.label}
                    </span>
                    <span className="text-2xl font-extrabold text-slate-900 tabular-nums">
                      {r.total_score} <span className="text-xs font-medium text-slate-500">pts</span>
                    </span>
                  </div>
                  <div className="mt-4 flex items-center gap-3">
                    <Avatar name={r.full_name} src={r.avatar_url} size={isFirst ? 'lg' : 'md'} />
                    <div className="min-w-0 flex-1">
                      {isAdmin ? (
                        <Link to={`/app/employees/${r.employee_id}`} className="block truncate font-bold text-slate-900 hover:text-brand-700">
                          {r.full_name}
                        </Link>
                      ) : (
                        <p className="truncate font-bold text-slate-900">{r.full_name}</p>
                      )}
                      <p className="truncate text-xs text-slate-500">
                        {r.job_position} · {r.department_name || 'No dept'}
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-slate-50/90 p-2.5 text-center">
                    <div>
                      <p className="text-sm font-bold text-brand-700 tabular-nums">{r.total_points}</p>
                      <p className="text-[11px] text-slate-500">Work pts</p>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900 tabular-nums">{r.completed_tasks}</p>
                      <p className="text-[11px] text-slate-500">Done</p>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900 tabular-nums">{hours(r.hours_logged)}</p>
                      <p className="text-[11px] text-slate-500">Logged</p>
                    </div>
                  </div>
                </Card>
              )
            })}
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            {/* Full Leaderboard Table */}
            <Card padded={false} className="overflow-hidden xl:col-span-2">
              <div className="border-b border-slate-100 px-5 py-4">
                <CardHeader title="Full Standings" description={`${rankings.length} active employees ranked automatically`} icon={Trophy} className="mb-0" />
              </div>
              <div className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>Employee</th>
                      <th>Client / Task Pts</th>
                      <th>Tasks Done</th>
                      <th>On-Time</th>
                      <th>Hours</th>
                      <th className="text-right">Total Score</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rankings.map((r) => {
                      const medal = MEDAL_STYLE[r.rank]
                      return (
                        <tr key={r.employee_id} className={cn(r.rank <= 3 && 'bg-amber-50/20')}>
                          <td className="w-20">
                            {medal ? (
                              <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold', medal.badge)}>
                                #{r.rank}
                              </span>
                            ) : (
                              <span className="font-mono text-sm font-semibold text-slate-500">#{r.rank}</span>
                            )}
                          </td>
                          <td>
                            <div className="flex items-center gap-2.5">
                              <Avatar name={r.full_name} src={r.avatar_url} size="xs" />
                              <div className="min-w-0">
                                {isAdmin ? (
                                  <Link to={`/app/employees/${r.employee_id}`} className="block truncate font-semibold text-slate-900 hover:text-brand-700">
                                    {r.full_name}
                                  </Link>
                                ) : (
                                  <span className="block truncate font-semibold text-slate-900">{r.full_name}</span>
                                )}
                                <span className="block truncate text-xs text-slate-500">{r.department_name || r.job_position}</span>
                              </div>
                            </div>
                          </td>
                          <td className="tabular-nums">
                            <span className="font-semibold text-brand-700">{r.total_points}</span>
                            {r.client_points > 0 && (
                              <span className="ml-1 text-xs text-slate-400">({r.client_points} client)</span>
                            )}
                          </td>
                          <td className="tabular-nums">{r.completed_tasks}</td>
                          <td className="w-32">
                            {r.completed_tasks > 0 ? (
                              <ProgressBar value={r.on_time_rate} tone={r.on_time_rate >= 80 ? 'green' : 'amber'} showLabel />
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                          <td className="tabular-nums">{hours(r.hours_logged)}</td>
                          <td className="text-right font-bold text-slate-900 tabular-nums">{r.total_score}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Recent Points Activity */}
            <Card>
              <CardHeader title="Recent Point Awards" description="Client feedback & completed tasks" icon={CheckCircle2} />
              {recentAwards.length === 0 ? (
                <EmptyState icon={Award} title="No points in this window" description="Complete tasks or award client points to populate." className="py-8" />
              ) : (
                <ul className="space-y-3">
                  {recentAwards.map((a) => {
                    const meta = SOURCE_META[a.source] || SOURCE_META.CLIENT_WORK
                    return (
                      <li key={a.id} className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/60 p-3">
                        <Avatar name={a.employee_name} src={a.avatar_url} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate text-sm font-semibold text-slate-900">{a.employee_name}</p>
                            <span className={cn('shrink-0 text-sm font-bold tabular-nums', a.points >= 0 ? 'text-brand-700' : 'text-red-600')}>
                              {a.points > 0 ? `+${a.points}` : a.points} pts
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-600">{a.reason}</p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <Badge tone={meta.tone}>{meta.label}</Badge>
                            {a.client_name && <Badge tone="slate">{a.client_name}</Badge>}
                            <span className="flex items-center gap-1 text-[11px] text-slate-400">
                              <Clock className="size-3" /> {timeAgo(a.awarded_at)}
                            </span>
                          </div>
                        </div>
                        {isAdmin && a.source !== 'TASK_COMPLETION' && (
                          <IconButton icon={Trash2} variant="danger" label="Delete entry" onClick={() => onDeleteAward(a)} className="size-7 shrink-0" />
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  )
}

function AwardPointsModal({ open, onClose }) {
  if (!open) return null
  return <AwardPointsForm onClose={onClose} />
}

function AwardPointsForm({ onClose }) {
  const queryClient = useQueryClient()
  const employees = useQuery({ queryKey: ['employees', { status: 'ACTIVE', role: 'EMPLOYEE' }], queryFn: () => employeesApi.list({ status: 'ACTIVE', role: 'EMPLOYEE' }) })
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => projectsApi.list() })

  const [form, setForm] = useState({
    employeeId: '',
    projectId: '',
    clientName: '',
    points: '25',
    source: 'CLIENT_WORK',
    reason: '',
  })

  const mutation = useMutation({
    mutationFn: () =>
      rankingsApi.awardPoints({
        employeeId: Number(form.employeeId),
        projectId: form.projectId ? Number(form.projectId) : null,
        clientName: form.clientName.trim() || null,
        points: Number(form.points),
        source: form.source,
        reason: form.reason.trim(),
      }),
    onSuccess: () => {
      toast.success('Points awarded and rankings updated')
      queryClient.invalidateQueries({ queryKey: ['rankings'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard'] })
      queryClient.invalidateQueries({ queryKey: ['employees'] })
      onClose()
    },
  })

  const onProjectChange = (e) => {
    const projectId = e.target.value
    const proj = projects.data?.find((p) => String(p.id) === projectId)
    setForm((f) => ({
      ...f,
      projectId,
      clientName: proj?.client_name || f.clientName,
    }))
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Award Client / Performance Points"
      description="Recognize client deliverables, 5-star client feedback, or extra effort."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="award-points-form"
            loading={mutation.isPending}
            disabled={!form.employeeId || !form.points || form.reason.trim().length < 2}
          >
            Award points
          </Button>
        </>
      }
    >
      <form
        id="award-points-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          mutation.mutate()
        }}
      >
        <FormError error={mutation.error} />
        <Field label="Employee" required>
          {(id) => (
            <Select id={id} value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
              <option value="">Select employee…</option>
              {employees.data?.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name} ({e.employee_code})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Project (optional)">
            {(id) => (
              <Select id={id} value={form.projectId} onChange={onProjectChange}>
                <option value="">None</option>
                {projects.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.client_name ? ` (${p.client_name})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Client name (optional)">
            {(id) => <Input id={id} value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} placeholder="e.g. Apex Solutions" />}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Points" required hint="Positive or negative adjustment">
            {(id) => <Input id={id} type="number" value={form.points} onChange={(e) => setForm({ ...form, points: e.target.value })} />}
          </Field>
          <Field label="Category">
            {(id) => (
              <Select id={id} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
                <option value="CLIENT_WORK">Client Work</option>
                <option value="BONUS">Performance Bonus</option>
                <option value="ADJUSTMENT">Manual Adjustment</option>
              </Select>
            )}
          </Field>
        </div>
        <Field label="Reason" required>
          {(id) => <Textarea id={id} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Client approved milestone delivery with 5/5 rating" />}
        </Field>
      </form>
    </Modal>
  )
}
