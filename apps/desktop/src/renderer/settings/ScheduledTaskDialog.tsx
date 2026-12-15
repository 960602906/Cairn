/**
 * 定时任务创建/编辑对话框（ADR-0053，界面改版）。
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import { formatTimeOfDay, parseTimeOfDay, presetFromCron } from '@cairn/core'
import type {
  AgentDefinitionRef,
  AgentSummary,
  ModelRef,
  PermissionMode,
  ProjectSummary,
  ScheduleSpec,
  ScheduledTask,
} from '@cairn/protocol'
import { enabledModelChoices, modelLabel } from '../model-labels.js'
import { useSessionStore } from '../store-context.js'
import {
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  SegmentedControl,
  Switch,
  cn,
} from '../ui/index.js'
import { inputClass, selectClass } from './Field.js'
import {
  buildSpecFromUi,
  describeCronForForm,
  formatCompactRunTime,
  presetOptions,
  translateScheduleError,
} from './schedule-format.js'

const PERMISSION_MODES: readonly PermissionMode[] = ['read-only', 'auto', 'full-access']

function pad(value: number) {
  return String(value).padStart(2, '0')
}

function toDateInput(ms: number): string {
  const date = new Date(ms)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function agentLabel(agentId: string, agents: readonly AgentSummary[], locale: string): string {
  const agent = agents.find((item) => item.agentId === agentId)
  if (!agent) return agentId
  return agent.name[locale.startsWith('zh') ? 'zh-CN' : 'en-US'] ?? agent.name['en-US'] ?? agentId
}

export function ScheduledTaskDialog({
  open,
  task,
  projects,
  onOpenChange,
}: {
  readonly open: boolean
  readonly task?: ScheduledTask
  readonly projects: readonly ProjectSummary[]
  readonly onOpenChange: (open: boolean) => void
}) {
  const { t, i18n } = useTranslation('settings')
  const createSchedule = useSessionStore((s) => s.createSchedule)
  const updateSchedule = useSessionStore((s) => s.updateSchedule)
  const previewSchedule = useSessionStore((s) => s.previewSchedule)
  const agents = useSessionStore((s) => s.agents)
  const providers = useSessionStore((s) => s.settings?.providers ?? [])

  const [title, setTitle] = useState(task?.title ?? '')
  const [projectPath, setProjectPath] = useState(task?.projectPath ?? projects[0]?.path ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    task?.permissionMode ?? 'read-only',
  )
  const [scheduleKind, setScheduleKind] = useState<'cron' | 'once'>(task?.spec.kind ?? 'cron')
  const initialPreset = useMemo(
    () =>
      task?.spec.kind === 'cron'
        ? presetFromCron(task.spec.expression)
        : { preset: 'daily' as const, time: { hour: 9, minute: 0 } },
    [task],
  )
  const [preset, setPreset] = useState(initialPreset.preset)
  const [timeOfDay, setTimeOfDay] = useState(
    initialPreset.time ? formatTimeOfDay(initialPreset.time) : '09:00',
  )
  const [intervalHours, setIntervalHours] = useState(initialPreset.intervalHours ?? 2)
  const [customExpression, setCustomExpression] = useState(
    task?.spec.kind === 'cron' ? task.spec.expression : '0 9 * * *',
  )
  const [onceDate, setOnceDate] = useState(
    task?.spec.kind === 'once' ? toDateInput(task.spec.at) : toDateInput(Date.now() + 86_400_000),
  )
  const [onceTime, setOnceTime] = useState(
    task?.spec.kind === 'once'
      ? formatTimeOfDay({
          hour: new Date(task.spec.at).getHours(),
          minute: new Date(task.spec.at).getMinutes(),
        })
      : '09:00',
  )
  const [enabled, setEnabled] = useState(task?.enabled ?? true)
  const [worktree, setWorktree] = useState(task?.worktree ?? false)
  const [confirmed, setConfirmed] = useState(task?.permissionMode === 'full-access')
  const [preview, setPreview] = useState<readonly number[] | undefined>()
  const [previewError, setPreviewError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [advancedOpen, setAdvancedOpen] = useState(
    task !== undefined && (task.agent !== undefined || task.model !== undefined),
  )
  const [agentRef, setAgentRef] = useState<AgentDefinitionRef | undefined>(task?.agent)
  const [modelRef, setModelRef] = useState<ModelRef | undefined>(task?.model)
  const [agentModelTouched, setAgentModelTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle(task?.title ?? '')
    setProjectPath(task?.projectPath ?? projects[0]?.path ?? '')
    setPrompt(task?.prompt ?? '')
    setPermissionMode(task?.permissionMode ?? 'read-only')
    setScheduleKind(task?.spec.kind ?? 'cron')
    const nextPreset =
      task?.spec.kind === 'cron'
        ? presetFromCron(task.spec.expression)
        : { preset: 'daily' as const, time: { hour: 9, minute: 0 } }
    setPreset(nextPreset.preset)
    setTimeOfDay(nextPreset.time ? formatTimeOfDay(nextPreset.time) : '09:00')
    setIntervalHours(nextPreset.intervalHours ?? 2)
    setCustomExpression(task?.spec.kind === 'cron' ? task.spec.expression : '0 9 * * *')
    setOnceDate(
      task?.spec.kind === 'once' ? toDateInput(task.spec.at) : toDateInput(Date.now() + 86_400_000),
    )
    setOnceTime(
      task?.spec.kind === 'once'
        ? formatTimeOfDay({
            hour: new Date(task.spec.at).getHours(),
            minute: new Date(task.spec.at).getMinutes(),
          })
        : '09:00',
    )
    setEnabled(task?.enabled ?? true)
    setWorktree(task?.worktree ?? false)
    setConfirmed(task?.permissionMode === 'full-access')
    setError(undefined)
    setAgentRef(task?.agent)
    setModelRef(task?.model)
    setAgentModelTouched(false)
    setAdvancedOpen(task !== undefined && (task.agent !== undefined || task.model !== undefined))
  }, [open, task, projects])

  const presetState = useMemo(() => {
    if (preset === 'hourly') return { preset, intervalHours }
    const time = parseTimeOfDay(timeOfDay)
    if (preset === 'custom') return { preset }
    return time ? { preset, time } : { preset, time: { hour: 9, minute: 0 } }
  }, [preset, timeOfDay, intervalHours])

  const spec = useMemo<ScheduleSpec | undefined>(
    () => buildSpecFromUi(scheduleKind, presetState, customExpression, onceDate, onceTime),
    [scheduleKind, presetState, customExpression, onceDate, onceTime],
  )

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
          setPreviewError(translateScheduleError(t, result.error.code))
        }
      })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, spec, previewSchedule, t])

  const previewLine =
    preview !== undefined && preview.length > 0
      ? preview
          .slice(0, 3)
          .map((time) => formatCompactRunTime(time, i18n.language))
          .join(' · ')
      : undefined

  const canSave =
    title.trim() !== '' &&
    projectPath !== '' &&
    prompt.trim() !== '' &&
    spec !== undefined &&
    !(spec.kind === 'once' && spec.at <= Date.now()) &&
    !saving &&
    (permissionMode !== 'full-access' || confirmed)

  const submit = async () => {
    if (!canSave || spec === undefined) return
    setSaving(true)
    setError(undefined)
    const resolveAgent = () => {
      if (task !== undefined && !agentModelTouched) {
        return task.agent === undefined ? {} : { agent: task.agent }
      }
      if (agentRef !== undefined) return { agent: agentRef }
      if (task !== undefined) return { agent: undefined }
      return {}
    }
    const resolveModel = () => {
      if (task !== undefined && !agentModelTouched) {
        return task.model === undefined ? {} : { model: task.model }
      }
      if (modelRef !== undefined) return { model: modelRef }
      if (task !== undefined) return { model: undefined }
      return {}
    }
    const input = {
      title: title.trim(),
      projectPath,
      prompt: prompt.trim(),
      spec,
      permissionMode,
      enabled,
      ...(worktree ? { worktree: true } : task?.worktree ? { worktree: false } : {}),
      ...resolveAgent(),
      ...resolveModel(),
    }
    const result =
      task === undefined
        ? await createSchedule(input)
        : await updateSchedule({ ...input, taskId: task.taskId })
    setSaving(false)
    if (!result.ok) {
      setError(translateScheduleError(t, result.error.code))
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

  const editMeta =
    task !== undefined
      ? t('scheduled.dialog.editMeta', {
          count: task.runCount,
          status:
            task.lastStatus !== undefined
              ? t(`scheduled.status.${task.lastStatus}`)
              : t('scheduled.neverRun'),
        })
      : undefined

  const modelChoices = useMemo(() => enabledModelChoices(providers), [providers])
  const publishedAgents = agents.filter((agent) => agent.status !== 'draft' && agent.version > 0)

  const advancedSummary =
    agentRef === undefined && modelRef === undefined
      ? t('scheduled.form.advancedDefault')
      : [
          agentRef
            ? agentLabel(agentRef.id, agents, i18n.language)
            : t('scheduled.form.agentDefault'),
          modelRef ? modelLabel(modelRef, providers) : t('scheduled.form.modelDefault'),
        ].join(' · ')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px] gap-0 p-0">
        <div className="flex items-start justify-between gap-4 border-b-hairline border-hair px-5 py-4">
          <div className="min-w-0">
            <DialogTitle className="text-ui font-semibold text-fg">
              {task === undefined
                ? t('scheduled.dialog.createTitle')
                : t('scheduled.dialog.editTitle')}
            </DialogTitle>
            <DialogDescription className="mt-1 text-note text-muted">
              {task === undefined
                ? t('scheduled.dialog.descriptionCreate')
                : t('scheduled.dialog.descriptionEdit')}
            </DialogDescription>
            {editMeta !== undefined && <p className="mt-1 text-note text-muted">{editMeta}</p>}
          </div>
          <label className="flex shrink-0 items-center gap-2 text-note text-fg2">
            {t('scheduled.form.enabled')}
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </label>
        </div>

        <div className="flex max-h-[min(70vh,640px)] flex-col gap-5 overflow-y-auto px-5 py-4">
          <section className="flex flex-col gap-3">
            <p className="text-micro font-medium uppercase tracking-wide text-muted">
              {t('scheduled.form.section.task')}
            </p>
            <div className="grid grid-cols-2 gap-3 max-[480px]:grid-cols-1">
              <div>
                <label htmlFor="schedule-title" className="mb-1 block text-note text-fg2">
                  {t('scheduled.form.title')}
                </label>
                <input
                  id="schedule-title"
                  className={inputClass}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={t('scheduled.form.titlePlaceholder')}
                  maxLength={200}
                />
              </div>
              <div>
                <label htmlFor="schedule-project" className="mb-1 block text-note text-fg2">
                  {t('scheduled.form.project')}
                </label>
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
              </div>
            </div>
            <div>
              <label htmlFor="schedule-prompt" className="mb-1 block text-note text-fg2">
                {t('scheduled.form.prompt')}
              </label>
              <textarea
                id="schedule-prompt"
                className={`${inputClass} h-24 resize-y py-2`}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={t('scheduled.form.promptPlaceholder')}
                maxLength={20_000}
              />
            </div>
          </section>

          <section className="flex flex-col gap-3 border-t-hairline border-hair pt-4">
            <p className="text-micro font-medium uppercase tracking-wide text-muted">
              {t('scheduled.form.section.schedule')}
            </p>
            <SegmentedControl
              value={scheduleKind}
              onChange={setScheduleKind}
              label={t('scheduled.form.schedule')}
              options={[
                { value: 'cron', label: t('scheduled.form.schedule.recurring') },
                { value: 'once', label: t('scheduled.form.schedule.once') },
              ]}
            />
            {scheduleKind === 'cron' ? (
              <>
                <div className="grid grid-cols-2 gap-3 max-[480px]:grid-cols-1">
                  <div>
                    <label htmlFor="schedule-preset" className="mb-1 block text-note text-fg2">
                      {t('scheduled.form.frequency')}
                    </label>
                    <select
                      id="schedule-preset"
                      className={selectClass}
                      value={preset}
                      onChange={(event) => setPreset(event.target.value as typeof preset)}
                    >
                      {presetOptions(t).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {preset !== 'custom' && preset !== 'hourly' && (
                    <div>
                      <label htmlFor="schedule-time" className="mb-1 block text-note text-fg2">
                        {t('scheduled.form.timeOfDay')}
                      </label>
                      <input
                        id="schedule-time"
                        className={cn(inputClass, 'tabular-nums')}
                        value={timeOfDay}
                        onChange={(event) => setTimeOfDay(event.target.value)}
                        placeholder="09:00"
                        spellCheck={false}
                      />
                    </div>
                  )}
                  {preset === 'hourly' && (
                    <div>
                      <label htmlFor="schedule-interval" className="mb-1 block text-note text-fg2">
                        {t('scheduled.form.intervalHours')}
                      </label>
                      <input
                        id="schedule-interval"
                        type="number"
                        min={1}
                        max={24}
                        className={inputClass}
                        value={intervalHours}
                        onChange={(event) => setIntervalHours(Number(event.target.value))}
                      />
                    </div>
                  )}
                </div>
                {preset === 'custom' && (
                  <div>
                    <label htmlFor="schedule-cron" className="mb-1 block text-note text-fg2">
                      {t('scheduled.form.cron')}
                    </label>
                    <input
                      id="schedule-cron"
                      className={cn(inputClass, 'font-mono')}
                      value={customExpression}
                      onChange={(event) => setCustomExpression(event.target.value)}
                      maxLength={200}
                      spellCheck={false}
                    />
                    <p className="mt-1 text-note text-muted">
                      {describeCronForForm(customExpression, i18n.language)}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <div className="grid grid-cols-2 gap-3 max-[480px]:grid-cols-1">
                <div>
                  <label htmlFor="schedule-once-date" className="mb-1 block text-note text-fg2">
                    {t('scheduled.form.onceDate')}
                  </label>
                  <input
                    id="schedule-once-date"
                    type="date"
                    className={inputClass}
                    value={onceDate}
                    onChange={(event) => setOnceDate(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="schedule-once-time" className="mb-1 block text-note text-fg2">
                    {t('scheduled.form.onceTime')}
                  </label>
                  <input
                    id="schedule-once-time"
                    className={cn(inputClass, 'tabular-nums')}
                    value={onceTime}
                    onChange={(event) => setOnceTime(event.target.value)}
                    placeholder="09:00"
                  />
                </div>
              </div>
            )}
            {previewLine !== undefined ? (
              <p className="text-note text-muted">
                <span className="text-fg2">{t('scheduled.form.previewLine')}</span> {previewLine}
              </p>
            ) : previewError !== undefined ? (
              <p className="text-note text-danger">{previewError}</p>
            ) : (
              <p className="text-note text-muted">{t('scheduled.form.previewEmpty')}</p>
            )}
            <p className="text-note text-muted">{t('scheduled.form.timezoneHint')}</p>
          </section>

          <section className="flex flex-col gap-3 border-t-hairline border-hair pt-4">
            <p className="text-micro font-medium uppercase tracking-wide text-muted">
              {t('scheduled.form.section.permission')}
            </p>
            <SegmentedControl
              value={permissionMode}
              onChange={(value) => {
                setPermissionMode(value)
                setConfirmed(false)
              }}
              label={t('scheduled.form.permission')}
              className="w-full [&>button]:flex-1"
              options={PERMISSION_MODES.map((mode) => ({
                value: mode,
                label:
                  mode === 'read-only' ? (
                    <span className="inline-flex items-center gap-1">
                      {t('scheduled.form.permission.readOnlyShort')}
                      <span className="rounded px-1 text-micro text-muted">
                        {t('scheduled.form.permission.recommended')}
                      </span>
                    </span>
                  ) : mode === 'auto' ? (
                    t('scheduled.form.permission.autoShort')
                  ) : (
                    t('scheduled.form.permission.fullAccessShort')
                  ),
              }))}
            />
            <p className="text-note text-muted">{permissionHint}</p>
            <div className="flex items-start justify-between gap-3 border-t-hairline border-hair pt-3">
              <div>
                <p className="text-note text-fg">{t('scheduled.form.worktree')}</p>
                <p className="text-micro text-muted">{t('scheduled.form.worktreeHint')}</p>
              </div>
              <Switch
                aria-label={t('scheduled.form.worktree')}
                checked={worktree}
                onCheckedChange={setWorktree}
              />
            </div>
            {permissionMode === 'full-access' && (
              <div className="border-t-hairline border-hair pt-3">
                <label className="flex items-start gap-2 text-note text-danger">
                  <Checkbox
                    className="mt-0.5"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  <span>{t('scheduled.form.permission.fullAccessConfirm')}</span>
                </label>
              </div>
            )}
          </section>

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger className="flex w-full items-center gap-1 text-left text-note text-fg2 hover:text-fg">
              <ChevronRight
                className={cn('size-3.5 transition-transform', advancedOpen && 'rotate-90')}
              />
              {t('scheduled.form.advanced')}
              <span className="text-muted"> · {advancedSummary}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 grid grid-cols-2 gap-3 max-[480px]:grid-cols-1">
              <div>
                <label htmlFor="schedule-agent" className="mb-1 block text-note text-fg2">
                  {t('scheduled.form.agent')}
                </label>
                <select
                  id="schedule-agent"
                  className={selectClass}
                  value={agentRef === undefined ? '' : `${agentRef.id}@${agentRef.version}`}
                  onChange={(event) => {
                    setAgentModelTouched(true)
                    const value = event.target.value
                    if (value === '') {
                      setAgentRef(undefined)
                      return
                    }
                    const [id, version] = value.split('@')
                    setAgentRef({ id: id!, version: Number(version) })
                  }}
                >
                  <option value="">{t('scheduled.form.agentDefault')}</option>
                  {publishedAgents.map((agent) => (
                    <option key={agent.agentId} value={`${agent.agentId}@${agent.version}`}>
                      {agentLabel(agent.agentId, agents, i18n.language)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="schedule-model" className="mb-1 block text-note text-fg2">
                  {t('scheduled.form.model')}
                </label>
                <select
                  id="schedule-model"
                  className={selectClass}
                  value={
                    modelRef === undefined ? '' : `${modelRef.providerId}\u0000${modelRef.modelId}`
                  }
                  onChange={(event) => {
                    setAgentModelTouched(true)
                    const value = event.target.value
                    if (value === '') {
                      setModelRef(undefined)
                      return
                    }
                    const [providerId, modelId] = value.split('\u0000')
                    setModelRef({ providerId: providerId!, modelId: modelId! })
                  }}
                >
                  <option value="">{t('scheduled.form.modelDefault')}</option>
                  {modelChoices.map((choice) => (
                    <option
                      key={`${choice.ref.providerId}/${choice.ref.modelId}`}
                      value={`${choice.ref.providerId}\u0000${choice.ref.modelId}`}
                    >
                      {choice.provider} · {choice.name}
                    </option>
                  ))}
                </select>
              </div>
            </CollapsibleContent>
          </Collapsible>

          {error !== undefined && (
            <p role="alert" className="text-note text-danger">
              {t('scheduled.form.saveFailed', { reason: error })}
            </p>
          )}
        </div>

        <DialogFooter className="border-t-hairline border-hair px-5 py-3">
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('scheduled.form.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSave}>
            {saving
              ? t('scheduled.form.saving')
              : task === undefined
                ? t('scheduled.form.create')
                : t('scheduled.form.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
