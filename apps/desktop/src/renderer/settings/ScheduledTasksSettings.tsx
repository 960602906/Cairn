/**
 * 设置页“定时任务”（ADR-0053）：列出任务、启停、立即运行、编辑与删除。
 *
 * - 只在 Cairn 运行时触发；关闭后不补跑，界面在说明里写清楚。
 * - 列表来自 `schedule.list`，主进程在任务或运行状态变化时推送 `schedule.changed`。
 * - 删除用统一确认弹窗；运行与启停失败就地显示错误码。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarClock } from 'lucide-react'
import type { ScheduledTask } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { Button, ConfirmDialog, Spinner, Switch } from '../ui/index.js'
import { SettingsCard, SettingsEmpty } from './Field.js'
import { ScheduledTaskDialog } from './ScheduledTaskDialog.js'
import { SettingsHeader } from './SettingsPage.js'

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

  const scheduleSummary = (task: ScheduledTask) =>
    task.spec.kind === 'cron'
      ? t('scheduled.cronSummary', { expression: task.spec.expression })
      : t('scheduled.onceSummary', { time: formatter.format(task.spec.at) })

  const statusLabel = (task: ScheduledTask): string | undefined => {
    if (task.lastStatus !== undefined) return t(`scheduled.status.${task.lastStatus}`)
    if (task.enabled && task.nextRunAt !== undefined) return t('scheduled.neverRun')
    return undefined
  }

  const runNow = async (task: ScheduledTask) => {
    setBusy(task.taskId)
    setActionError(undefined)
    const result = await runScheduleNow(task.taskId)
    setBusy(undefined)
    if (!result.ok) setActionError(result.error.code)
  }

  const toggle = async (task: ScheduledTask, enabled: boolean) => {
    setActionError(undefined)
    const result = await setScheduleEnabled(task.taskId, enabled)
    if (!result.ok) setActionError(result.error.code)
  }

  return (
    <>
      <SettingsHeader
        icon={<CalendarClock />}
        title={t('section.scheduled.title')}
        description={t('section.scheduled.description')}
      />
      <p className="text-note text-muted">{t('section.scheduled.hint')}</p>

      <div className="flex items-center justify-between gap-3">
        <p className="text-note text-muted">{t('scheduled.count', { count: schedule.length })}</p>
        <Button onClick={() => setEditing('new')}>{t('scheduled.new')}</Button>
      </div>

      {actionError !== undefined && (
        <div role="alert" className="rounded-card bg-danger-soft px-4 py-3 text-note text-fg">
          {t('scheduled.actionFailed', { reason: actionError })}
        </div>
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
          action={<Button onClick={() => setEditing('new')}>{t('scheduled.new')}</Button>}
        />
      )}

      {schedule.map((task) => (
        <SettingsCard key={task.taskId} className="gap-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-ui font-medium text-fg">{task.title}</p>
              <p className="mt-0.5 text-note text-muted">
                {projectName(task.projectPath)} · {scheduleSummary(task)}
              </p>
              <p className="mt-0.5 text-note text-muted">
                {[
                  task.nextRunAt === undefined
                    ? t('scheduled.notScheduled')
                    : t('scheduled.nextRun', { time: formatter.format(task.nextRunAt) }),
                  statusLabel(task),
                  t('scheduled.runCount', { count: task.runCount }),
                ]
                  .filter((part): part is string => part !== undefined)
                  .join(' · ')}
              </p>
            </div>
            <Switch
              checked={task.enabled}
              onCheckedChange={(enabled) => void toggle(task, enabled)}
              aria-label={t('scheduled.enabled')}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy === task.taskId}
              onClick={() => void runNow(task)}
            >
              {t('scheduled.runNow')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(task)}>
              {t('scheduled.edit')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(task)}>
              {t('scheduled.delete')}
            </Button>
          </div>
        </SettingsCard>
      ))}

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
          else setActionError(result.error.code)
        }}
      />
    </>
  )
}
