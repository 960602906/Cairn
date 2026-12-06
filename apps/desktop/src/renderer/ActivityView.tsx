/**
 * 活动中心（M4-07，管理界面 §9；ADR-0032）。
 *
 * 数据只来自主进程的 `activity.list` 快照，并随 `activity.changed` 重新读取；界面不维护第二份
 * 审批或运行状态。待审批可以就地决定，需要看 diff 的审批通过“查看”回到对应会话。
 */
import {
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileDiff,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ActivityApproval,
  ActivityCompleted,
  ActivityRunning,
  AgentDefinitionRef,
  AgentSummary,
  AutoFixJob,
  BackgroundCommand,
  PullRequestWatch,
} from '@cairn/protocol'
import { translateError, type TFunction } from '@cairn/i18n'
import { agentName } from './agents/model.js'
import { useSessionStore } from './store-context.js'
import { useCommandOutput } from './use-command-output.js'
import {
  groupAutoFixJobsForActivity,
  watchTitle,
  type AutoFixWatchGroup,
} from './auto-fix-background.js'
import { cn, IconButton } from './ui/index.js'
import { TITLE_BAR_INSET } from './layout/WindowControls.js'

function displayAgent(
  agent: AgentDefinitionRef,
  agents: readonly AgentSummary[],
  t: TFunction,
  language: string,
): string {
  const summary = agents.find((item) => item.agentId === agent.id)
  if (summary) return agentName(summary, language)
  return agent.id === 'builtin.coder' ? t('composer.agent.default') : agent.id
}

function absoluteTime(timestamp: number, language: string): string {
  return new Date(timestamp).toLocaleString(language, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** 一周内用相对时间，更早的回落到月日时分；悬停时仍能看到精确时间。 */
function relativeTime(timestamp: number, language: string, now: number, justNow: string): string {
  const seconds = Math.floor((now - timestamp) / 1000)
  if (seconds < 60) return justNow
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  if (seconds < 3_600) return relative.format(-Math.floor(seconds / 60), 'minute')
  if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3_600), 'hour')
  if (seconds < 604_800) return relative.format(-Math.floor(seconds / 86_400), 'day')
  return absoluteTime(timestamp, language)
}

const NowContext = createContext(0)

/** 整页共用一个每分钟更新的“现在”，避免每一行各起一个计时器。 */
function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

type TimeKind = 'requested' | 'updated' | 'completed' | 'started'

function TimeAgo({
  timestamp,
  kind,
  className,
}: {
  readonly timestamp: number
  readonly kind: TimeKind
  readonly className?: string | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const now = useContext(NowContext)
  return (
    <time
      dateTime={new Date(timestamp).toISOString()}
      title={absoluteTime(timestamp, i18n.language)}
      className={className}
    >
      {t(`activity.${kind}At`, {
        time: relativeTime(timestamp, i18n.language, now, t('activity.justNow')),
      })}
    </time>
  )
}

function Section({
  title,
  count,
  label,
  action,
  children,
}: {
  readonly title: string
  readonly count: number
  readonly label: string
  readonly action?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-heading text-fg">
          {title}
          <span className="tabular rounded-full bg-sunk px-1.5 py-0.5 text-note font-normal text-muted">
            {count}
          </span>
        </h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function ApprovalRow({
  approval,
  agents,
  busy,
  onDecide,
  onOpen,
}: {
  readonly approval: ActivityApproval
  readonly agents: readonly AgentSummary[]
  readonly busy: boolean
  readonly onDecide: (
    decision: 'allow_once' | 'allow_session' | 'deny',
    approval: ActivityApproval,
  ) => void
  readonly onOpen: (sessionId: string) => void
}) {
  const { t, i18n } = useTranslation('session')
  return (
    <article
      aria-label={t('activity.approvalItem', {
        session: approval.sessionTitle,
        tool: approval.toolName,
      })}
      className="flex flex-col gap-2 rounded-card bg-raise p-3 shadow-1"
    >
      <div className="flex items-start gap-2">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h4 className="min-w-0 truncate text-ui font-medium text-fg">
              {approval.sessionTitle}
            </h4>
            <span className="text-note text-muted">
              {displayAgent(approval.agent, agents, t, i18n.language)}
            </span>
            <span className="text-note text-muted">·</span>
            <span className="font-mono text-note text-muted">{approval.toolName}</span>
          </div>
          <p className="mt-1 line-clamp-2 text-note text-fg2">{approval.summary}</p>
          <TimeAgo
            timestamp={approval.requestedAt}
            kind="requested"
            className="mt-1 block text-note text-faint"
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
        <button
          type="button"
          onClick={() => onOpen(approval.sessionId)}
          className="flex h-7 items-center rounded-item px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          {t('activity.view')}
        </button>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide('allow_once', approval)}
            className="flex h-7 items-center rounded-item bg-ink px-2 text-note font-medium text-ink-fg outline-none hover:opacity-85 focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-45"
          >
            {t('activity.allowOnce')}
          </button>
          {approval.kind !== 'no_checkpoint' && approval.toolTrust !== 'third-party' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide('allow_session', approval)}
              className="flex h-7 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-45"
            >
              {t('activity.allowSession')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide('deny', approval)}
            className="flex h-7 items-center rounded-item px-2 text-note text-danger outline-none hover:bg-danger-soft focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-45"
          >
            {t('activity.deny')}
          </button>
        </div>
      </div>
    </article>
  )
}

function RunningRow({
  running,
  agents,
  onOpen,
}: {
  readonly running: ActivityRunning
  readonly agents: readonly AgentSummary[]
  readonly onOpen: (sessionId: string) => void
}) {
  const { t, i18n } = useTranslation('session')
  return (
    <article
      aria-label={t('activity.runningItem', { session: running.sessionTitle })}
      className="flex items-start gap-2 rounded-card bg-raise p-3 shadow-1"
    >
      <Play aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h4 className="min-w-0 truncate text-ui font-medium text-fg">{running.sessionTitle}</h4>
          <span className="text-note text-muted">
            {displayAgent(running.agent, agents, t, i18n.language)}
          </span>
          <span className="rounded-[5px] bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent">
            {t(`inspector.state.${running.state}`)}
          </span>
        </div>
        {running.summary !== '' && (
          <p className="mt-1 line-clamp-2 text-note text-fg2">{running.summary}</p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-note text-faint">
          {running.step !== undefined && <span>{running.step}</span>}
          <TimeAgo timestamp={running.updatedAt} kind="updated" />
        </div>
      </div>
      <button
        type="button"
        onClick={() => onOpen(running.sessionId)}
        className="flex h-7 shrink-0 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
      >
        {t('activity.view')}
      </button>
    </article>
  )
}

function CompletedRow({
  completed,
  agents,
  onOpen,
}: {
  readonly completed: ActivityCompleted
  readonly agents: readonly AgentSummary[]
  readonly onOpen: (sessionId: string, changeSetId?: string) => void
}) {
  const { t, i18n } = useTranslation('session')
  return (
    <article
      aria-label={t('activity.completedItem', { session: completed.sessionTitle })}
      className="flex items-start gap-2 rounded-card bg-raise p-3 shadow-1"
    >
      <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h4 className="min-w-0 truncate text-ui font-medium text-fg">{completed.sessionTitle}</h4>
          <span className="text-note text-muted">
            {displayAgent(completed.agent, agents, t, i18n.language)}
          </span>
          <span
            className={cn(
              'rounded-[5px] px-1.5 py-0.5 text-[11px]',
              completed.status === 'completed'
                ? 'bg-ok-soft text-ok'
                : completed.status === 'failed' || completed.status === 'aborted'
                  ? 'bg-danger-soft text-danger'
                  : 'bg-warn-soft text-warn',
            )}
          >
            {t(`inspector.turn.${completed.status}`)}
          </span>
        </div>
        {completed.summary !== '' && (
          <p className="mt-1 line-clamp-2 text-note text-fg2">{completed.summary}</p>
        )}
        <TimeAgo
          timestamp={completed.completedAt}
          kind="completed"
          className="mt-1 block text-note text-faint"
        />
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {completed.changeSetId !== undefined && (
          <button
            type="button"
            onClick={() => onOpen(completed.sessionId, completed.changeSetId)}
            className="flex h-7 shrink-0 items-center gap-1 rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
          >
            <FileDiff aria-hidden className="size-3.5" />
            {t('activity.viewChanges')}
          </button>
        )}
        <button
          type="button"
          onClick={() => onOpen(completed.sessionId)}
          className="flex h-7 shrink-0 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          {t('activity.view')}
        </button>
      </div>
    </article>
  )
}

function autoFixTone(status: AutoFixJob['status']): string {
  if (status === 'passed') return 'bg-ok-soft text-ok'
  if (status === 'gave_up' || status === 'failed') return 'bg-danger-soft text-danger'
  if (status === 'cancelled') return 'bg-sunk text-fg2'
  if (status === 'queued') return 'bg-sunk2 text-muted'
  return 'bg-accent-soft text-accent'
}

function autoFixAriaLabel(watch: PullRequestWatch, label: string, t: TFunction): string {
  return watch.prNumber !== undefined
    ? t('activity.autoFixItem', { repo: watch.repo, number: watch.prNumber })
    : t('activity.autoFixBranch', { target: label })
}

function AutoFixAttemptBody({
  job,
  watch,
}: {
  readonly job: AutoFixJob
  readonly watch: PullRequestWatch
}) {
  const { t } = useTranslation('session')
  return (
    <>
      <p className="mt-1 truncate text-note text-fg2">
        {t('activity.autoFixTrigger', {
          trigger: t(`autofix.trigger.${job.trigger}`, { ns: 'settings' }),
        })}
        {' · '}
        {t('activity.autoFixAttempt', { attempt: job.attempt, max: watch.maxAttempts })}
      </p>
      {job.detail !== undefined && job.detail !== '' && (
        <p className="mt-1 truncate text-note text-muted">{job.detail}</p>
      )}
      <TimeAgo
        timestamp={job.updatedAt}
        kind="updated"
        className="mt-1 block text-note text-faint"
      />
    </>
  )
}

function AutoFixGroupCard({
  group,
  onOpen,
  onRetry,
  onStop,
  busy,
}: {
  readonly group: AutoFixWatchGroup & { readonly watch: PullRequestWatch }
  readonly onOpen: (input: {
    readonly sessionId: string
    readonly jobId: string
    readonly projectPath: string
  }) => void
  readonly onRetry: () => void
  readonly onStop: () => void
  readonly busy: boolean
}) {
  const { t } = useTranslation('session')
  const watch = group.watch
  const latest = group.latest
  const [expanded, setExpanded] = useState(group.jobs.length > 1)
  const canRetry = !watch.enabled || latest.status === 'gave_up' || latest.status === 'failed'
  const label = watchTitle(watch, group.watchId)
  const max = watch.maxAttempts
  const latestSessionId = latest.sessionId
  const openJob = (job: AutoFixJob) => {
    const sessionId = job.sessionId
    if (sessionId === undefined) return
    onOpen({ sessionId, jobId: job.jobId, projectPath: watch.projectPath })
  }
  return (
    <article
      aria-label={autoFixAriaLabel(watch, label, t)}
      className="flex flex-col gap-2 rounded-card bg-raise p-3 shadow-1"
    >
      <div className="flex items-start gap-2">
        <Wrench aria-hidden className="mt-0.5 size-4 shrink-0 text-fg2" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h4 className="min-w-0 truncate text-ui font-medium text-fg">{label}</h4>
            <span
              className={cn('rounded-[5px] px-1.5 py-0.5 text-[11px]', autoFixTone(latest.status))}
            >
              {t(`autofix.job.status.${latest.status}`, { ns: 'settings' })}
            </span>
          </div>
          {group.jobs.length === 1 ? (
            <AutoFixAttemptBody job={latest} watch={watch} />
          ) : (
            <p className="mt-1 truncate text-note text-fg2">
              {t('background.autoFixLatest', {
                status: t(`autofix.job.status.${latest.status}`, { ns: 'settings' }),
                attempt: latest.attempt,
                max,
              })}
            </p>
          )}
        </div>
        {latestSessionId !== undefined && (
          <button
            type="button"
            onClick={() => openJob(latest)}
            className="flex h-7 shrink-0 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
          >
            {t('activity.view')}
          </button>
        )}
        {canRetry && (
          <button
            type="button"
            disabled={busy}
            onClick={onRetry}
            className="flex h-7 shrink-0 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
          >
            {t('activity.retryWatch')}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={onStop}
          className="flex h-7 shrink-0 items-center rounded-item px-2 text-note text-muted outline-none hover:bg-hover hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
        >
          {t('activity.stopWatch')}
        </button>
        {group.jobs.length > 1 && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={
              expanded ? t('background.collapseAttempts') : t('background.expandAttempts')
            }
            onClick={() => setExpanded((value) => !value)}
            className="mt-0.5 shrink-0 rounded-item p-0.5 text-faint outline-none hover:bg-hover hover:text-muted focus-visible:ring-1 focus-visible:ring-accent"
          >
            <ChevronDown
              aria-hidden
              className={cn(
                'size-4 transition-transform motion-reduce:transition-none',
                expanded && 'rotate-180',
              )}
            />
          </button>
        )}
      </div>
      {expanded && group.jobs.length > 1 && (
        <ul className="flex flex-col gap-2 border-t-[0.5px] border-hair pt-2">
          {group.jobs.map((job) => {
            const sessionId = job.sessionId
            const attemptLabel = t('background.attempt', { attempt: job.attempt, max })
            const jobStatus = t(`autofix.job.status.${job.status}`, { ns: 'settings' })
            return (
              <li
                key={job.jobId}
                className="flex flex-col gap-1 rounded-item bg-sunk px-2.5 py-2 sm:flex-row sm:items-start sm:gap-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-note font-medium text-fg2">
                    {attemptLabel} · {jobStatus}
                  </p>
                  {job.detail !== undefined && job.detail !== '' && (
                    <p className="mt-0.5 truncate text-note text-muted">{job.detail}</p>
                  )}
                  <TimeAgo
                    timestamp={job.updatedAt}
                    kind="updated"
                    className="mt-0.5 block text-note text-faint"
                  />
                </div>
                {sessionId !== undefined && (
                  <button
                    type="button"
                    onClick={() => openJob(job)}
                    className="flex h-7 shrink-0 items-center self-start rounded-item bg-paper px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
                  >
                    {t('activity.view')}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </article>
  )
}

/** 还没有修复任务的监视：只显示正在监视哪个 PR，并可以停止。 */
function IdleWatchRow({
  watch,
  onStop,
  busy,
}: {
  readonly watch: PullRequestWatch
  readonly onStop: () => void
  readonly busy: boolean
}) {
  const { t } = useTranslation('session')
  const label = watchTitle(watch, watch.watchId)
  return (
    <article
      aria-label={autoFixAriaLabel(watch, label, t)}
      className="flex items-start gap-2 rounded-card bg-raise p-3 shadow-1"
    >
      <Wrench aria-hidden className="mt-0.5 size-4 shrink-0 text-fg2" />
      <div className="min-w-0 flex-1">
        <h4 className="min-w-0 truncate text-ui font-medium text-fg">{label}</h4>
        <p className="mt-1 text-note text-fg2">{t('activity.noneAutoFix')}</p>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={onStop}
        className="flex h-7 shrink-0 items-center rounded-item px-2 text-note text-muted outline-none hover:bg-hover hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
      >
        {t('activity.stopWatch')}
      </button>
    </article>
  )
}

function CommandRow({ command }: { readonly command: BackgroundCommand }) {
  const { t } = useTranslation('session')
  const stopCommand = useSessionStore((state) => state.stopCommand)
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = command.status === 'running' || command.status === 'stopping'
  const output = useCommandOutput(command.commandId, expanded, running)

  const stop = async () => {
    setBusy(true)
    await stopCommand(command.commandId)
    setBusy(false)
  }

  return (
    <article
      aria-label={t('activity.commandItem', { command: command.command })}
      className="flex flex-col gap-2 rounded-card bg-raise p-3 shadow-1"
    >
      <div className="flex items-start gap-2">
        <Terminal aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <code className="min-w-0 break-all text-ui text-fg">{command.command}</code>
            <span
              className={cn(
                'rounded-[5px] px-1.5 py-0.5 text-[11px]',
                running ? 'bg-accent-soft text-accent' : 'bg-sunk text-fg2',
              )}
            >
              {t(`activity.commandStatus.${command.status}`)}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-note text-faint">
            <span className="break-all font-mono">{command.cwd}</span>
            <TimeAgo timestamp={command.startedAt} kind="started" />
            {command.exitCode !== undefined && command.exitCode !== null && (
              <span>{t('activity.exitCode', { code: command.exitCode })}</span>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="flex h-7 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          {expanded ? t('activity.hideOutput') : t('activity.showOutput')}
        </button>
        {running && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void stop()}
            className="flex h-7 items-center gap-1 rounded-item bg-sunk px-2 text-note text-danger outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-45"
          >
            <Square aria-hidden className="size-3" />
            {t('activity.stopCommand')}
          </button>
        )}
      </div>
      {expanded && (
        <pre className="max-h-64 overflow-auto rounded-item bg-sunk p-2 font-mono text-[11px] text-fg2">
          {output === undefined
            ? t('activity.outputLoading')
            : output.chunks.length === 0
              ? t('activity.outputEmpty')
              : output.chunks.map((chunk, index) => (
                  <span
                    key={index}
                    className={chunk.stream === 'stderr' ? 'text-danger' : undefined}
                  >
                    {chunk.text}
                  </span>
                ))}
          {output !== undefined && output.omittedChars > 0 && (
            <span className="text-faint">
              {'\n'}
              {t('activity.outputOmitted', { chars: output.omittedChars })}
            </span>
          )}
        </pre>
      )}
    </article>
  )
}

/** 活动内容本体；整页与右侧工作台共用，`compact` 只调整留白与标题层级。 */
export function ActivityContent({
  onOpenSession,
  onOpenAutoFix,
  compact = false,
}: {
  readonly onOpenSession: (sessionId: string, changeSetId?: string) => void
  readonly onOpenAutoFix?:
    | ((input: {
        readonly sessionId: string
        readonly jobId: string
        readonly projectPath: string
      }) => void)
    | undefined
  readonly compact?: boolean
}) {
  const { t, i18n } = useTranslation('session')
  const activity = useSessionStore((state) => state.activity)
  const loading = useSessionStore((state) => state.activityLoading)
  const error = useSessionStore((state) => state.activityError)
  const refreshActivity = useSessionStore((state) => state.refreshActivity)
  const commands = useSessionStore((state) => state.commands)
  const refreshCommands = useSessionStore((state) => state.refreshCommands)
  const resolveActivity = useSessionStore((state) => state.resolveActivity)
  const autofix = useSessionStore((state) => state.autofix)
  const refreshAutofix = useSessionStore((state) => state.refreshAutofix)
  const agents = useSessionStore((state) => state.agents) ?? []
  const [busy, setBusy] = useState<string | undefined>()
  const [stoppingWatch, setStoppingWatch] = useState<string | undefined>()

  useEffect(() => {
    void refreshActivity({ showLoading: true })
    void refreshCommands()
    void refreshAutofix()
  }, [refreshActivity, refreshCommands, refreshAutofix])

  const decide = async (
    decision: 'allow_once' | 'allow_session' | 'deny',
    approval: ActivityApproval,
  ) => {
    if (busy !== undefined) return
    setBusy(approval.approvalId)
    await resolveActivity(approval.approvalId, decision)
    setBusy(undefined)
  }

  const approvals = activity?.approvals ?? []
  const running = activity?.running ?? []
  const completed = activity?.completed ?? []
  const removeAutoFixWatch = useSessionStore((state) => state.removeAutoFixWatch)
  const setAutoFixPaused = useSessionStore((state) => state.setAutoFixPaused)
  const updateAutoFixWatch = useSessionStore((state) => state.updateAutoFixWatch)
  const [pausingAutoFix, setPausingAutoFix] = useState(false)
  const watches = autofix?.watches ?? []
  const autoFixGroups = useMemo(
    () =>
      groupAutoFixJobsForActivity(autofix?.jobs ?? [], watches).filter(
        (group): group is AutoFixWatchGroup & { readonly watch: PullRequestWatch } =>
          group.watch !== undefined,
      ),
    [autofix?.jobs, watches],
  )
  const busyWatchIds = new Set(autoFixGroups.map((group) => group.watchId))
  const idleWatches = watches.filter((watch) => !busyWatchIds.has(watch.watchId))
  const showAutoFix = watches.length > 0 || autoFixGroups.length > 0
  const stopWatch = async (watch: PullRequestWatch) => {
    if (stoppingWatch !== undefined) return
    setStoppingWatch(watch.watchId)
    await removeAutoFixWatch(watch.watchId)
    setStoppingWatch(undefined)
  }
  const retryWatch = async (watch: PullRequestWatch) => {
    if (stoppingWatch !== undefined) return
    setStoppingWatch(watch.watchId)
    await updateAutoFixWatch({ watchId: watch.watchId, enabled: true })
    setStoppingWatch(undefined)
  }
  const togglePauseAutoFix = async () => {
    if (pausingAutoFix) return
    setPausingAutoFix(true)
    await setAutoFixPaused(autofix?.paused !== true)
    setPausingAutoFix(false)
  }
  const empty =
    activity !== undefined &&
    approvals.length + running.length + completed.length + commands.length + watches.length === 0
  const now = useMinuteNow()
  return (
    <NowContext.Provider value={now}>
      <div
        className={cn(
          'flex flex-col',
          compact ? 'gap-3 px-3 py-3' : 'mx-auto w-full max-w-[920px] gap-5 px-7 py-6',
        )}
      >
        <header className={compact ? 'flex items-start gap-2' : 'flex items-start gap-3'}>
          <div className="min-w-0 flex-1">
            <h2 className={cn('font-semibold text-fg', compact ? 'text-ui' : 'text-page')}>
              {t('activity.title')}
            </h2>
            <p className={cn('text-note text-muted', compact ? 'mt-0.5' : 'mt-1')}>
              {t('activity.summary', {
                approvals: activity?.counts.approvals ?? 0,
                running: activity?.counts.running ?? 0,
                completed: completed.length,
              })}
            </p>
          </div>
          <IconButton
            label={t('activity.refresh')}
            size="icon-sm"
            disabled={loading}
            onClick={() => void refreshActivity({ showLoading: true })}
          >
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </IconButton>
        </header>
        <p className="sr-only" aria-live="polite">
          {activity === undefined
            ? ''
            : t('activity.announce', {
                approvals: activity.counts.approvals,
                running: activity.counts.running,
              })}
        </p>

        {error ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-2 rounded-card bg-raise p-4 text-ui shadow-1"
          >
            <p className="text-danger">{translateError(i18n, error)}</p>
            <button
              type="button"
              onClick={() => void refreshActivity({ showLoading: true })}
              className="flex h-7 items-center gap-1.5 rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
            >
              <RefreshCw aria-hidden className="size-3.5" />
              {t('activity.retry')}
            </button>
          </div>
        ) : activity === undefined ? (
          <p role="status" className="text-ui text-muted">
            {t('activity.loading')}
          </p>
        ) : empty ? (
          <div className="flex flex-col items-center gap-2 rounded-card bg-raise p-8 text-center shadow-1">
            <Clock3 aria-hidden className="size-6 text-faint" />
            <p className="text-ui font-medium text-fg2">{t('activity.empty')}</p>
            <p className="text-note text-muted">{t('activity.emptyHint')}</p>
          </div>
        ) : (
          <>
            {approvals.length > 0 && (
              <Section
                title={t('activity.approvals')}
                label={t('activity.approvals')}
                count={approvals.length}
              >
                {approvals.map((approval) => (
                  <ApprovalRow
                    key={approval.approvalId}
                    approval={approval}
                    agents={agents}
                    busy={busy === approval.approvalId}
                    onDecide={(decision, item) => void decide(decision, item)}
                    onOpen={onOpenSession}
                  />
                ))}
              </Section>
            )}

            {running.length > 0 && (
              <Section
                title={t('activity.runningSection')}
                label={t('activity.runningSection')}
                count={running.length}
              >
                {running.map((item) => (
                  <RunningRow
                    key={`${item.sessionId}:${item.runId}`}
                    running={item}
                    agents={agents}
                    onOpen={onOpenSession}
                  />
                ))}
              </Section>
            )}

            {showAutoFix && (
              <Section
                title={t('activity.autoFixSection')}
                label={t('activity.autoFixSection')}
                count={watches.length}
                action={
                  <button
                    type="button"
                    disabled={pausingAutoFix}
                    onClick={() => void togglePauseAutoFix()}
                    className="flex h-7 shrink-0 items-center rounded-item bg-sunk px-2 text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                  >
                    {autofix?.paused === true
                      ? t('activity.resumeAutoFix')
                      : t('activity.pauseAutoFix')}
                  </button>
                }
              >
                {autofix?.paused === true && (
                  <p className="text-note text-muted">
                    {t('autofix.watch.paused', { ns: 'settings' })}
                  </p>
                )}
                {autoFixGroups.map((group) => (
                  <AutoFixGroupCard
                    key={group.watchId}
                    group={group}
                    onOpen={onOpenAutoFix ?? (({ sessionId }) => onOpenSession(sessionId))}
                    onRetry={() => void retryWatch(group.watch)}
                    onStop={() => void stopWatch(group.watch)}
                    busy={stoppingWatch === group.watchId}
                  />
                ))}
                {idleWatches.map((watch) => (
                  <IdleWatchRow
                    key={watch.watchId}
                    watch={watch}
                    onStop={() => void stopWatch(watch)}
                    busy={stoppingWatch === watch.watchId}
                  />
                ))}
              </Section>
            )}

            {commands.length > 0 && (
              <Section
                title={t('activity.commandsSection')}
                label={t('activity.commandsSection')}
                count={commands.length}
              >
                {commands.map((command) => (
                  <CommandRow key={command.commandId} command={command} />
                ))}
              </Section>
            )}

            {completed.length > 0 && (
              <Section
                title={t('activity.completedSection')}
                label={t('activity.completedSection')}
                count={completed.length}
              >
                {completed.map((item) => (
                  <CompletedRow
                    key={`${item.sessionId}:${item.runId}:${item.turnId ?? ''}:${item.completedAt}`}
                    completed={item}
                    agents={agents}
                    onOpen={onOpenSession}
                  />
                ))}
              </Section>
            )}
          </>
        )}
      </div>
    </NowContext.Provider>
  )
}

export function ActivityView({
  leading,
  onOpenSession,
  onOpenAutoFix,
}: {
  readonly leading?: ReactNode
  readonly onOpenSession: (sessionId: string, changeSetId?: string) => void
  readonly onOpenAutoFix?: (input: {
    readonly sessionId: string
    readonly jobId: string
    readonly projectPath: string
  }) => void
}) {
  return (
    <>
      <div
        className="drag flex h-12 shrink-0 items-center gap-1.5 bg-paper pl-3"
        style={TITLE_BAR_INSET}
      >
        {leading}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ActivityContent
          onOpenSession={onOpenSession}
          {...(onOpenAutoFix === undefined ? {} : { onOpenAutoFix })}
        />
      </div>
    </>
  )
}
