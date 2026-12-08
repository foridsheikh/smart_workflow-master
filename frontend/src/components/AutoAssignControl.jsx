import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertTriangle, PauseCircle, Timer, XCircle } from 'lucide-react'
import { tasksApi } from '../lib/endpoints'
import { parseServerDate, formatDateTime } from '../lib/format'
import { Button, Field, Input, Modal, cn } from './ui'

/** Calculates remaining mm:ss from a target date. */
function useRemainingTime(targetDate, onExpire) {
  const [timeLeft, setTimeLeft] = useState(() => {
    const d = parseServerDate(targetDate)
    return d ? Math.max(0, Math.floor((d.getTime() - Date.now()) / 1000)) : 0
  })
  const onExpireRef = useRef(onExpire)

  useEffect(() => {
    onExpireRef.current = onExpire
  }, [onExpire])

  useEffect(() => {
    const d = parseServerDate(targetDate)
    if (!d) return

    // Fire onExpire once per target time, then stop ticking: the value stays 0 after expiry.
    let timer = null
    const tick = () => {
      const diff = Math.max(0, Math.floor((d.getTime() - Date.now()) / 1000))
      setTimeLeft(diff)
      if (diff === 0) {
        clearInterval(timer)
        onExpireRef.current?.()
        return false
      }
      return true
    }

    if (tick()) timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [targetDate])

  const minutes = Math.floor(timeLeft / 60)
  const seconds = timeLeft % 60
  const isExpired = timeLeft <= 0

  let formatted = ''
  if (minutes > 60) {
    const hours = Math.floor(minutes / 60)
    const remainingMins = minutes % 60
    formatted = `${hours}h ${remainingMins}m`
  } else if (minutes > 0) {
    formatted = `${minutes}m ${seconds.toString().padStart(2, '0')}s`
  } else {
    formatted = `${seconds}s`
  }

  return { timeLeft, minutes, seconds, isExpired, formatted }
}

/** Small badge for task cards/board when auto-assign is active or paused. */
export function AutoAssignBadge({ autoAssignAt, autoAssignAttempts = 0, autoAssignPaused = false }) {
  const { isExpired, formatted } = useRemainingTime(autoAssignAt)

  if (autoAssignPaused) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 shadow-2xs"
        title="Auto-assignment paused after max retries; manual assignment required"
      >
        <PauseCircle className="size-3" />
        Paused · Manual needed
      </span>
    )
  }

  if (!autoAssignAt) return null

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border shadow-2xs transition',
        isExpired
          ? 'bg-amber-100 text-amber-800 border-amber-300 animate-pulse'
          : 'bg-indigo-50 text-indigo-700 border-indigo-200'
      )}
      title={`Auto-assignment scheduled for ${formatDateTime(autoAssignAt)}`}
    >
      <Timer className="size-3" />
      {isExpired
        ? 'Waiting for n8n check…'
        : `Auto-assign in ${formatted}${autoAssignAttempts > 0 ? ` (Retry ${autoAssignAttempts}/2)` : ''}`}
    </span>
  )
}

/** Prominent banner shown on TaskDetailPage and AllocationPage. */
export function AutoAssignBanner({ task, onUpdated }) {
  const queryClient = useQueryClient()
  const [modalOpen, setModalOpen] = useState(false)

  const refreshAll = () => {
    ;['tasks', 'task', 'dashboard', 'recommendations', 'task-history'].forEach((k) =>
      queryClient.invalidateQueries({ queryKey: [k] })
    )
    onUpdated?.()
  }

  const { isExpired, formatted } = useRemainingTime(task.auto_assign_at, () => {
    // At 0 the read itself triggers the backend fallback, so refresh right away,
    // then once more in case n8n's exact-time run landed a moment later.
    refreshAll()
    setTimeout(refreshAll, 2000)
  })

  // n8n polls every 2 minutes, so keep refreshing while the task is overdue.
  // Each refresh also lets the backend fallback assign it if n8n missed it.
  const waiting = isExpired && task.status === 'PENDING' && !task.assigned_employee_id && !task.auto_assign_paused
  useEffect(() => {
    if (!waiting) return undefined
    const id = setInterval(refreshAll, 15000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting])

  const cancelMutation = useMutation({
    mutationFn: () => tasksApi.cancelAutoAssign(task.id),
    onSuccess: () => {
      toast.success(task.auto_assign_paused ? 'Paused auto-assignment cleared' : 'Auto-assignment timer cancelled')
      refreshAll()
    },
    onError: (e) => toast.error(e.message)
  })

  if (task.status !== 'PENDING' || task.assigned_employee_id) {
    return null
  }

  const attempts = Number(task.auto_assign_attempts || 0)
  const paused = Boolean(task.auto_assign_paused)

  if (paused) {
    return (
      <>
        <div className="relative overflow-hidden rounded-xl border border-amber-300 bg-gradient-to-r from-amber-50 via-white to-orange-50 p-4 shadow-xs">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500 text-white shadow-xs">
                <AlertTriangle className="size-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold tracking-wide text-amber-800 uppercase">Auto-Assignment Paused</span>
                  <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                    Manual action required
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-700">
                  {task.auto_assign_last_reason ||
                    'Auto-assignment paused after 2 backfires because no eligible candidate was available.'}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button size="sm" to={`/app/tasks/${task.id}/allocate`}>
                Assign manually
              </Button>
              <Button size="sm" variant="secondary" icon={Timer} onClick={() => setModalOpen(true)}>
                Retry timer
              </Button>
              <Button
                size="sm"
                variant="danger-ghost"
                icon={XCircle}
                onClick={() => cancelMutation.mutate()}
                loading={cancelMutation.isPending}
              >
                Clear
              </Button>
            </div>
          </div>
        </div>

        {modalOpen && (
          <ScheduleAutoAssignModal
            taskId={task.id}
            open={modalOpen}
            onClose={() => setModalOpen(false)}
            onScheduled={refreshAll}
          />
        )}
      </>
    )
  }

  if (!task.auto_assign_at) {
    return null
  }

  return (
    <>
      <div className="relative overflow-hidden rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50 via-white to-blue-50 p-4 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
              <Timer className="size-5 animate-spin-slow" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold tracking-wide uppercase text-indigo-700">Scheduled Auto-Assignment (n8n)</span>
                <span className="inline-flex items-center rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-800">
                  {isExpired ? 'Due — waiting for n8n poke…' : `Remaining: ${formatted}`}
                </span>
                {attempts > 0 && (
                  <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                    Backfire {attempts}/2 {attempts === 2 ? '· Final check next' : ''}
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-slate-700">
                At <strong>{formatDateTime(task.auto_assign_at)}</strong>, n8n&apos;s periodic check will evaluate candidates. If no ideal match is free, it defers 5m (max 2 backfires) before final assignment or manual pause.
              </p>
              {task.auto_assign_last_reason && (
                <p className="mt-1 text-xs font-medium text-amber-700">
                  Last check: {task.auto_assign_last_reason}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setModalOpen(true)}
              disabled={cancelMutation.isPending}
            >
              Change timer
            </Button>
            <Button
              size="sm"
              variant="danger-ghost"
              icon={XCircle}
              onClick={() => cancelMutation.mutate()}
              loading={cancelMutation.isPending}
            >
              Cancel
            </Button>
          </div>
        </div>
      </div>

      {modalOpen && (
        <ScheduleAutoAssignModal
          taskId={task.id}
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          onScheduled={refreshAll}
        />
      )}
    </>
  )
}

/** Modal to schedule or change auto-assignment timer. */
export function ScheduleAutoAssignModal({ taskId, open, onClose, onScheduled }) {
  const [delay, setDelay] = useState('2')
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: (mins) => tasksApi.scheduleAutoAssign(taskId, Number(mins)),
    onSuccess: (res) => {
      toast.success(res.message || 'Auto-assignment timer set')
      ;['tasks', 'task', 'dashboard', 'recommendations', 'task-history'].forEach((k) =>
        queryClient.invalidateQueries({ queryKey: [k] })
      )
      onScheduled?.()
      onClose()
    },
    onError: (e) => toast.error(e.message)
  })

  const submit = (e) => {
    e.preventDefault()
    if (!delay || Number(delay) <= 0) {
      toast.error('Please enter a valid time in minutes (minimum 1)')
      return
    }
    mutation.mutate(delay)
  }

  if (!open) return null

  return (
    <Modal
      open
      onClose={onClose}
      title="Set Auto-assign Timer"
      description="Choose how many minutes from now n8n should evaluate candidates (with up to 2 backfire retries)."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Timer} onClick={submit} loading={mutation.isPending}>
            Start Auto-Assign Timer
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Quick Presets</label>
          <div className="mt-2 flex flex-wrap gap-2">
            {[
              { label: '2 min', val: '2' },
              { label: '5 min', val: '5' },
              { label: '10 min', val: '10' },
              { label: '15 min', val: '15' },
              { label: '30 min', val: '30' },
              { label: '1 hour', val: '60' },
            ].map((p) => (
              <button
                key={p.val}
                type="button"
                onClick={() => setDelay(p.val)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-semibold transition',
                  delay === p.val
                    ? 'bg-brand-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <Field label="Delay in minutes">
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min="1"
              max="10080"
              value={delay}
              onChange={(e) => setDelay(e.target.value)}
              placeholder="e.g. 2"
              className="text-base"
              autoFocus
            />
            <span className="text-sm font-medium text-slate-500">minutes</span>
          </div>
        </Field>

        <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600 border border-slate-200">
          After <strong>{delay || 0} minute(s)</strong>, the n8n scheduler checks candidate scores (40% skill, 25% workload, 20% availability, 15% deadline). If nobody ideal is free, it defers <strong>5 minutes</strong> (up to 2 backfires); on the 3rd check it assigns the best eligible person or pauses for manual handling.
        </div>
      </form>
    </Modal>
  )
}
