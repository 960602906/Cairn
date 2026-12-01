/**
 * 定时任务创建/编辑对话框（ADR-0053）。
 *
 * - 计划支持 5 段 Cron 与一次性时间；改动时请求主进程预览未来三次。
 * - 权限模式默认只读；完全访问需要勾选确认，避免无人值守运行悄悄获得写入能力。
 * - 保存走 `schedule.create` / `schedule.update`，失败就地显示错误码。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PermissionMode, ProjectSummary, ScheduleSpec, ScheduledTask } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  SegmentedControl,
  Switch,
} from '../ui/index.js'
import { Field, inputClass, selectClass } from './Field.js'

function toLocalInput(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}

function fromLocalInput(value: string): number | undefined {
  if (value === '') return undefined
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : undefined
}

const PERMISSION_MODES: readonly PermissionMode[] = ['read-only', 'auto', 'full-access']

export function ScheduledTaskDialog({
  open,
  task,
  projects,
  onOpenChange,
}: {
  readonly open: boolean
  /** 省略表示新建。 */
  readonly task?: ScheduledTask
  readonly projects: readonly ProjectSummary[]
  readonly onOpenChange: (open: boolean) => void
}) {
  const { t, i18n } = useTranslation('settings')
  const createSchedule = useSessionStore((s) => s.createSchedule)
  const updateSchedule = useSessionStore((s) => s.updateSchedule)
  const previewSchedule = useSessionStore((s) => s.previewSchedule)

  const [title, setTitle] = useState(task?.title ?? '')
  const [projectPath, setProjectPath] = useState(task?.projectPath ?? projects[0]?.path ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    task?.permissionMode ?? 'read-only',
  )
  const [kind, setKind] = useState<'cron' | 'once'>(task?.spec.kind ?? 'cron')
  const [expression, setExpression] = useState(
    task?.spec.kind === 'cron' ? task.spec.expression : '0 9 * * *',
  )
  const [onceAt, setOnceAt] = useState(
    task?.spec.kind === 'once' ? task.spec.at : Date.now() + 60 * 60 * 1000,
  )
  const [enabled, setEnabled] = useState(task?.enabled ?? true)
  const [confirmed, setConfirmed] = useState(false)
  const [preview, setPreview] = useState<readonly number[] | undefined>()
  const [previewError, setPreviewError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>()

  // 每次打开（或切换到另一个任务）都重新读取初值。
  useEffect(() => {
    if (!open) return
    setTitle(task?.title ?? '')
    setProjectPath(task?.projectPath ?? projects[0]?.path ?? '')
    setPrompt(task?.prompt ?? '')
    setPermissionMode(task?.permissionMode ?? 'read-only')
    setKind(task?.spec.kind ?? 'cron')
    setExpression(task?.spec.kind === 'cron' ? task.spec.expression : '0 9 * * *')
    setOnceAt(task?.spec.kind === 'once' ? task.spec.at : Date.now() + 60 * 60 * 1000)
    setEnabled(task?.enabled ?? true)
    setConfirmed(false)
    setError(undefined)
  }, [open, task, projects])

  const spec = useMemo<ScheduleSpec | undefined>(() => {
    if (kind === 'cron') {
      const trimmed = expression.trim()
      return trimmed === '' ? undefined : { kind: 'cron', expression: trimmed }
    }
    return onceAt > Date.now() ? { kind: 'once', at: onceAt } : undefined
  }, [kind, expression, onceAt])

  useEffect(() => {
    if (!open) return
    if (spec === undefined) {
      setPreview(undefined)
      setPreviewError(undefined)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void previewSchedule(spec).then((result) => {
        if (cancelled) return
        if (result.ok) {
          setPreview(result.result.runs)
          setPreviewError(undefined)
        } else {
          setPreview(undefined)
          setPreviewError(result.error.code)
        }
      })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, spec, previewSchedule])

  const formatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language],
  )

  const canSave =
    title.trim() !== '' &&
    projectPath !== '' &&
    prompt.trim() !== '' &&
    spec !== undefined &&
    !saving &&
    (permissionMode !== 'full-access' || confirmed)

  const submit = async () => {
    if (!canSave || spec === undefined) return
    setSaving(true)
    setError(undefined)
    const input = {
      title: title.trim(),
      projectPath,
      prompt: prompt.trim(),
      spec,
      permissionMode,
      enabled,
    }
    const result =
      task === undefined
        ? await createSchedule(input)
        : await updateSchedule({ ...input, taskId: task.taskId })
    setSaving(false)
    if (!result.ok) {
      setError(result.error.code)
      return
    }
    onOpenChange(false)
  }

  const permissionHint =
    permissionMode === 'read-only'
      ? t('scheduled.form.permission.readOnlyHint')
      : permissionMode === 'auto'
        ? t('scheduled.form.permission.autoHint')
        : t('scheduled.form.permission.fullAccessHint')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogTitle>
          {task === undefined ? t('scheduled.dialog.createTitle') : t('scheduled.dialog.editTitle')}
        </DialogTitle>
        <DialogDescription>{t('scheduled.dialog.description')}</DialogDescription>

        <div className="flex flex-col gap-4 pt-2">
          <Field label={t('scheduled.form.title')} labelFor="schedule-title">
            <input
              id="schedule-title"
              className={inputClass}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('scheduled.form.titlePlaceholder')}
              maxLength={200}
            />
          </Field>

          <Field
            label={t('scheduled.form.project')}
            labelFor="schedule-project"
            hint={t('scheduled.form.projectHint')}
          >
            <select
              id="schedule-project"
              className={selectClass}
              value={projectPath}
              onChange={(event) => setProjectPath(event.target.value)}
            >
              {projects.map((project) => (
                <option key={project.projectId} value={project.path}>
                  {project.name}
                </option>
              ))}
            </select>
          </Field>

          <Field label={t('scheduled.form.prompt')} labelFor="schedule-prompt">
            <textarea
              id="schedule-prompt"
              className={`${inputClass} h-28 resize-y py-2`}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={t('scheduled.form.promptPlaceholder')}
              maxLength={20_000}
            />
          </Field>

          <Field
            label={t('scheduled.form.permission')}
            labelFor="schedule-permission"
            hint={permissionHint}
          >
            <select
              id="schedule-permission"
              className={selectClass}
              value={permissionMode}
              onChange={(event) => {
                setPermissionMode(event.target.value as PermissionMode)
                setConfirmed(false)
              }}
            >
              {PERMISSION_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(`scheduled.form.permission.${mode}`)}
                </option>
              ))}
            </select>
          </Field>

          {permissionMode === 'full-access' && (
            <label className="flex items-start gap-2 rounded-item bg-danger-soft px-3 py-2 text-note text-fg">
              <Checkbox
                className="mt-0.5"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>{t('scheduled.form.permission.fullAccessConfirm')}</span>
            </label>
          )}

          <Field label={t('scheduled.form.schedule')}>
            <SegmentedControl
              value={kind}
              onChange={setKind}
              label={t('scheduled.form.schedule')}
              options={[
                { value: 'cron', label: t('scheduled.form.schedule.cron') },
                { value: 'once', label: t('scheduled.form.schedule.once') },
              ]}
            />
          </Field>

          {kind === 'cron' ? (
            <Field
              label={t('scheduled.form.cron')}
              labelFor="schedule-cron"
              hint={t('scheduled.form.cronHint')}
            >
              <input
                id="schedule-cron"
                className={`${inputClass} font-mono`}
                value={expression}
                onChange={(event) => setExpression(event.target.value)}
                maxLength={200}
                spellCheck={false}
              />
            </Field>
          ) : (
            <Field
              label={t('scheduled.form.once')}
              labelFor="schedule-once"
              hint={t('scheduled.form.onceHint')}
            >
              <input
                id="schedule-once"
                type="datetime-local"
                className={inputClass}
                value={toLocalInput(onceAt)}
                onChange={(event) => {
                  const next = fromLocalInput(event.target.value)
                  if (next !== undefined) setOnceAt(next)
                }}
              />
            </Field>
          )}

          <div className="rounded-item bg-sunk/60 px-3 py-2">
            <p className="text-note font-medium text-fg2">{t('scheduled.form.preview')}</p>
            {previewError !== undefined ? (
              <p className="mt-1 text-note text-danger">
                {t('scheduled.form.previewFailed', { reason: previewError })}
              </p>
            ) : preview === undefined || preview.length === 0 ? (
              <p className="mt-1 text-note text-muted">{t('scheduled.form.previewEmpty')}</p>
            ) : (
              <ul className="mt-1 flex flex-col gap-0.5 text-note text-muted">
                {preview.map((time) => (
                  <li key={time}>{formatter.format(time)}</li>
                ))}
              </ul>
            )}
          </div>

          <label className="flex items-center justify-between gap-4">
            <span className="text-ui text-fg">{t('scheduled.form.enabled')}</span>
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </label>

          {error !== undefined && (
            <p role="alert" className="text-note text-danger">
              {t('scheduled.form.saveFailed', { reason: error })}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('scheduled.form.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={!canSave}>
            {saving ? t('scheduled.form.saving') : t('scheduled.form.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
