/**
 * 设置页“定时任务”（ADR-0053）：列表为克制表格，操作与启停保留。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarClock } from 'lucide-react'
import type { ScheduledTask } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { Button, ConfirmDialog, Spinner, Switch, cn } from '../ui/index.js'
import { SettingsEmpty } from './Field.js'
import { ScheduledTaskDialog } from './ScheduledTaskDialog.js'
import { SettingsHeader } from './SettingsPage.js'
import {
  formatCompactRunTime,
  humanScheduleSummary,
  translateScheduleError,
} from './schedule-format.js'

function statusClass(status: string | undefined, enabled: boolean): string {
  if (!enabled) return 'text-muted'
  if (status === 'running') return 'text-accent'
  if (status === 'skipped') return 'text-warn'
  if (status === 'failed' || status === 'error' || status === 'aborted') return 'text-danger'
  return 'text-muted'
}

export function ScheduledTasksSettings() {
  const { t, i18n } = useTranslation('settings')
  const schedule = useSessionStore((s) => s.schedule)
  const loaded = useSessionStore((s) => s.scheduleLoaded)
  const projects = useSessionStore((s) => s.projects)
  const refreshSchedule = useSessionStore((s) => s.refreshSchedule)
  const runScheduleNow = useSessionStore((s) => s.runScheduleNow)
  const setScheduleEnabled = useSessionStore((s) => s.setScheduleEnabled)
  const removeSchedule = useSessionStore((s) => s.removeSchedule)

  const [editing, setEditing] = useState<ScheduledTask | 'new' | undefined>()
  const [deleting, setDeleting] = useState<ScheduledTask | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [actionError, setActionError] = useState<string | undefined>()
  const [actionNotice, setActionNotice] = useState<string | undefined>()

  useEffect(() => {
    void refreshSchedule()
  }, [refreshSchedule])

  const formatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language],
  )

  const projectName = (path: string) =>
    projects.find((project) => project.path === path)?.name ?? path

  const onceLabel = (ms: number) => formatter.format(ms)

  const statusLabel = (task: ScheduledTask): string => {
    if (!task.enabled) return t('scheduled.status.disabled')
    if (task.lastStatus === 'running') return t('scheduled.status.running')
    if (task.lastStatus === 'skipped') return t('scheduled.status.skipped')
    if (task.lastStatus !== undefined) return t(`scheduled.status.${task.lastStatus}`)
    if (task.nextRunAt !== undefined) return t('scheduled.neverRun')
    return t('scheduled.notScheduled')
  }

  const nextRunLabel = (task: ScheduledTask): string => {
    if (!task.enabled) return '—'
    if (task.nextRunAt === undefined) return '—'
    return formatCompactRunTime(task.nextRunAt, i18n.language)
  }

  const runNow = async (task: ScheduledTask) => {
    setBusy(task.taskId)
    setActionError(undefined)
    setActionNotice(undefined)
    const result = await runScheduleNow(task.taskId)
    setBusy(undefined)
    if (!result.ok) {
      setActionError(translateScheduleError(t, result.error.code))
    } else if (result.result.sessionId === undefined) {
      setActionNotice(t('scheduled.runSkipped'))
    }
  }

  const toggle = async (task: ScheduledTask, enabled: boolean) => {
    setActionError(undefined)
    setActionNotice(undefined)
    const result = await setScheduleEnabled(task.taskId, enabled)
    if (!result.ok) setActionError(translateScheduleError(t, result.error.code))
  }

  return (
    <>
      <SettingsHeader
        icon={<CalendarClock />}
        title={t('section.scheduled.title')}
        description={t('section.scheduled.description')}
      />

      <div className="flex items-center justify-between gap-3">
        <p className="text-note text-muted">{t('scheduled.count', { count: schedule.length })}</p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          {t('scheduled.new')}
        </Button>
      </div>

      {actionError !== undefined && (
        <p role="alert" className="text-note text-danger">
          {t('scheduled.actionFailed', { reason: actionError })}
        </p>
      )}
      {actionNotice !== undefined && (
        <p role="status" className="text-note text-warn">
          {actionNotice}
        </p>
      )}

      {!loaded && (
        <div className="flex items-center justify-center py-10 text-muted">
          <Spinner className="size-4" />
        </div>
      )}

      {loaded && schedule.length === 0 && (
        <SettingsEmpty
          icon={<CalendarClock />}
          title={t('scheduled.empty.title')}
          description={t('scheduled.empty.description')}
          action={
            <Button variant="primary" onClick={() => setEditing('new')}>
              {t('scheduled.new')}
            </Button>
          }
        />
      )}

      {loaded && schedule.length > 0 && (
        <div className="overflow-hidden rounded-card border-hairline border-hair bg-raise shadow-raise">
          {schedule.map((task, index) => {
            const scheduleText =
              task.spec.kind === 'once'
                ? humanScheduleSummary(task, t, i18n.language, onceLabel(task.spec.at))
                : humanScheduleSummary(task, t, i18n.language)
            const recentDetail = task.recentRuns?.[0]?.detail
            const recentDetailLabel =
              recentDetail === 'missed' ? t('scheduled.runMissed') : recentDetail
            return (
              <div
                key={task.taskId}
                className={cn(
                  'grid items-center gap-x-4 gap-y-2 px-4 py-3 text-note max-[900px]:grid-cols-1',
                  'grid-cols-[minmax(0,1.4fr)_minmax(0,0.9fr)_minmax(0,0.7fr)_auto_auto]',
                  index > 0 && 'border-t-hairline border-hair',
                  !task.enabled && 'opacity-60',
                )}
              >
                <div className="min-w-0">
                  <p className="text-ui font-medium text-fg">{task.title}</p>
                  <p className="mt-0.5 truncate text-note text-muted">
                    {projectName(task.projectPath)} · {scheduleText}
                  </p>
                </div>
                <p className="text-note text-fg2 max-[900px]:hidden">{nextRunLabel(task)}</p>
                <p className={cn('text-note', statusClass(task.lastStatus, task.enabled))}>
                  {task.lastStatus === 'running' && (
                    <span className="mr-1 inline-block size-1.5 rounded-full bg-current align-middle" />
                  )}
                  {statusLabel(task)}
                  {recentDetailLabel !== undefined &&
                    recentDetailLabel !== '' &&
                    (task.lastStatus === 'failed' ||
                      task.lastStatus === 'error' ||
                      task.lastStatus === 'aborted' ||
                      task.lastStatus === 'skipped') && (
                      <span
                        className="mt-0.5 block truncate text-note text-muted"
                        title={recentDetailLabel}
                      >
                        {recentDetailLabel}
                      </span>
                    )}
                </p>
                <Switch
                  checked={task.enabled}
                  onCheckedChange={(enabled) => void toggle(task, enabled)}
                  aria-label={t('scheduled.enabled')}
                />
                <div className="flex flex-wrap items-center justify-end gap-1 max-[900px]:col-span-full">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === task.taskId || task.lastStatus === 'running'}
                    onClick={() => void runNow(task)}
                  >
                    {t('scheduled.runNow')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(task)}>
                    {t('scheduled.edit')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted"
                    onClick={() => setDeleting(task)}
                  >
                    {t('scheduled.delete')}
                  </Button>
                </div>
                <p className="hidden text-note text-muted max-[900px]:block">
                  {t('scheduled.nextRunInline', { time: nextRunLabel(task) })}
                </p>
              </div>
            )
          })}
        </div>
      )}

      <ScheduledTaskDialog
        key={editing === 'new' ? 'new' : (editing?.taskId ?? 'closed')}
        open={editing !== undefined}
        {...(editing !== undefined && editing !== 'new' ? { task: editing } : {})}
        projects={projects}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined)
        }}
      />

      <ConfirmDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined)
        }}
        tone="danger"
        title={
          deleting === undefined
            ? t('scheduled.delete')
            : t('scheduled.deleteConfirm.title', { title: deleting.title })
        }
        description={t('scheduled.deleteConfirm.description')}
        cancelLabel={t('scheduled.form.cancel')}
        confirmLabel={t('scheduled.deleteConfirm.confirm')}
        confirmVariant="danger"
        onConfirm={async () => {
          if (deleting === undefined) return
          const result = await removeSchedule(deleting.taskId)
          if (result.ok) setDeleting(undefined)
          else setActionError(translateScheduleError(t, result.error.code))
        }}
      />
    </>
  )
}
