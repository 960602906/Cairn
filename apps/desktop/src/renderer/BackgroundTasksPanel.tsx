/**
 * 后台任务面板（右侧工作台）：当前会话里在后台进行或刚刚结束的工作。
 *
 * 数据分别来自 `view.delegations`（委派出去的子 Agent）、`autofix.jobs`（自动修复）和
 * `commands`（`start_command` 启动的后台命令）。运行中的在上面按启动时间排列，结束的按
 * 结束时间倒序；命令可以就地展开输出并停止。会话切换或关闭标签不影响任务本身。
 */
import {
  Activity,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DelegationView, SessionView } from '@cairn/core'
import type { AutoFixJob, BackgroundCommand, PullRequestWatch } from '@cairn/protocol'
import type { TFunction } from '@cairn/i18n'
import { groupAutoFixJobs, watchTitle, type AutoFixWatchGroup } from './auto-fix-background.js'
import { agentName } from './agents/model.js'
import { lastSegment } from './paths.js'
import type { SessionPanelContext } from './SessionPanels.js'
import { useSessionStore } from './store-context.js'
import { useCommandOutput } from './use-command-output.js'
import { cn, IconButton, PanelEmpty, PanelSectionTitle } from './ui/index.js'

const EMPTY_COMMANDS: readonly BackgroundCommand[] = []
const EMPTY_JOBS: readonly AutoFixJob[] = []
const EMPTY_WATCHES: readonly PullRequestWatch[] = []

type BackgroundTaskKind = 'delegation' | 'autofix' | 'command'

export interface BackgroundTask {
  readonly key: string
  readonly kind: BackgroundTaskKind
  readonly running: boolean
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
  /** 已经结束的任务耗时；运行中的任务按当前时间计算。 */
  readonly durationMs: number | undefined
  readonly delegation: DelegationView | undefined
  readonly job: AutoFixJob | undefined
  readonly watch: PullRequestWatch | undefined
  readonly command: BackgroundCommand | undefined
}

/** 任务标题：子 Agent 用任务描述，自动修复用仓库与 PR 号，命令用命令行。 */
export function backgroundTaskTitle(task: BackgroundTask): string {
  if (task.delegation !== undefined) return task.delegation.task
  if (task.job !== undefined) {
    if (task.watch === undefined) return task.job.watchId
    return task.watch.prNumber !== undefined
      ? `${task.watch.repo}#${task.watch.prNumber}`
      : `${task.watch.repo}:${task.watch.branch ?? ''}`
  }
  return task.command?.command ?? ''
}

const commandRunning = (status: BackgroundCommand['status']) =>
  status === 'running' || status === 'stopping'

/** 当前会话的后台任务，分成进行中与已结束两组。 */
export function useBackgroundTasks(
  view: SessionView | undefined,
  sessionId: string,
): {
  readonly running: readonly BackgroundTask[]
  readonly finished: readonly BackgroundTask[]
  readonly autoFixRunning: readonly AutoFixWatchGroup[]
  readonly autoFixFinished: readonly AutoFixWatchGroup[]
} {
  const commands = useSessionStore((state) => state.commands ?? EMPTY_COMMANDS)
  const jobs = useSessionStore((state) => state.autofix?.jobs ?? EMPTY_JOBS)
  const watches = useSessionStore((state) => state.autofix?.watches ?? EMPTY_WATCHES)
  return useMemo(() => {
    const autoFixGroups = groupAutoFixJobs(jobs, watches, {
      sessionId,
      projectPath: view?.info?.projectPath,
    })
    const items: BackgroundTask[] = []
    for (const delegation of view?.delegations ?? []) {
      items.push({
        key: `delegation:${delegation.childRunId}`,
        kind: 'delegation',
        running: delegation.completed === undefined,
        startedAt: delegation.createdAt,
        endedAt: undefined,
        // 子运行的完成事件不带结束时间，只有运行中能按当前时间算耗时。
        durationMs: undefined,
        delegation,
        job: undefined,
        watch: undefined,
        command: undefined,
      })
    }
    for (const command of commands) {
      if (command.sessionId !== sessionId) continue
      const running = commandRunning(command.status)
      items.push({
        key: `command:${command.commandId}`,
        kind: 'command',
        running,
        startedAt: command.startedAt,
        endedAt: command.endedAt,
        durationMs:
          command.endedAt === undefined
            ? undefined
            : Math.max(0, command.endedAt - command.startedAt),
        delegation: undefined,
        job: undefined,
        watch: undefined,
        command,
      })
    }
    const byStart = (a: BackgroundTask, b: BackgroundTask) =>
      (a.startedAt ?? 0) - (b.startedAt ?? 0)
    const byEnd = (a: BackgroundTask, b: BackgroundTask) =>
      (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0)
    return {
      running: items.filter((item) => item.running).sort(byStart),
      finished: items.filter((item) => !item.running).sort(byEnd),
      autoFixRunning: autoFixGroups.running,
      autoFixFinished: autoFixGroups.finished,
    }
  }, [commands, jobs, sessionId, view, watches])
}

/** 运行中的任务每秒刷新一次耗时；没有运行中的任务时不建定时器。 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function formatElapsed(ms: number, t: TFunction): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return t('background.duration.seconds', { seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return t('background.duration.minutes', { minutes, seconds: seconds % 60 })
  }
  return t('background.duration.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

function TaskDuration({ task, now }: { readonly task: BackgroundTask; readonly now: number }) {
  const { t } = useTranslation('session')
  const ms =
    task.durationMs ??
    (task.running && task.startedAt !== undefined ? now - task.startedAt : undefined)
  if (ms === undefined) return null
  return <span className="tabular shrink-0 text-note text-faint">{formatElapsed(ms, t)}</span>
}

function useTaskText(task: BackgroundTask): {
  readonly icon: ReactNode
  readonly title: string
  readonly meta: string
  readonly tone: string
  readonly ariaLabel: string
} {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((state) => state.agents) ?? []
  if (task.delegation !== undefined) {
    const delegation = task.delegation
    const agent = agents.find((item) => item.agentId === delegation.agent.id)
    const name = agent
      ? agentName(agent, i18n.language)
      : delegation.agent.id === 'builtin.coder'
        ? t('composer.agent.default')
        : delegation.agent.id
    const status = delegation.completed?.status ?? 'running'
    return {
      icon: <GitBranch aria-hidden className="size-3.5" />,
      title: backgroundTaskTitle(task),
      meta: `${name} · ${t(`delegation.status.${status}`)}`,
      tone: task.running ? 'text-accent' : 'text-muted',
      ariaLabel: t('background.delegationItem', { task: delegation.task }),
    }
  }
  if (task.job !== undefined) {
    const job = task.job
    const attempt =
      task.watch === undefined
        ? ''
        : ` · ${t('background.attempt', { attempt: job.attempt, max: task.watch.maxAttempts })}`
    return {
      icon: <Wrench aria-hidden className="size-3.5" />,
      title: backgroundTaskTitle(task),
      meta: `${t(`autofix.job.status.${job.status}`, { ns: 'settings' })}${attempt}`,
      tone: task.running ? 'text-accent' : 'text-muted',
      ariaLabel:
        task.watch === undefined
          ? t('background.autoFixFallback', { id: job.watchId })
          : task.watch.prNumber !== undefined
            ? t('background.autoFixItem', { repo: task.watch.repo, number: task.watch.prNumber })
            : t('background.autoFixFallback', { id: backgroundTaskTitle(task) }),
    }
  }
  const command = task.command!
  return {
    icon: <Terminal aria-hidden className="size-3.5" />,
    title: backgroundTaskTitle(task),
    meta: `${t(`activity.commandStatus.${command.status}`)} · ${lastSegment(command.cwd)}`,
    tone: task.running ? 'text-accent' : 'text-muted',
    ariaLabel: t('activity.commandItem', { command: command.command }),
  }
}

function TaskHeader({ task, now }: { readonly task: BackgroundTask; readonly now: number }) {
  const { icon, title, meta, tone } = useTaskText(task)
  return (
    <>
      <span className={cn('mt-0.5 shrink-0', task.running ? 'text-accent' : 'text-muted')}>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-note font-medium text-fg2">{title}</span>
          <TaskDuration task={task} now={now} />
        </span>
        <span className={cn('mt-0.5 flex min-w-0 items-center gap-1 text-note', tone)}>
          <span className="truncate">{meta}</span>
        </span>
      </span>
    </>
  )
}

function CommandTaskRow({ task, now }: { readonly task: BackgroundTask; readonly now: number }) {
  const { t } = useTranslation('session')
  const command = task.command!
  const stopCommand = useSessionStore((state) => state.stopCommand)
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = commandRunning(command.status)
  const output = useCommandOutput(command.commandId, expanded, running)

  const ariaLabel = t('activity.commandItem', { command: command.command })
  const toggleLabel = expanded ? t('activity.hideOutput') : t('activity.showOutput')
  return (
    <article aria-label={ariaLabel} className="flex flex-col rounded-item py-1">
      <div className="flex items-start gap-2 rounded-item px-2 py-1.5 hover:bg-hover">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={toggleLabel}
          onClick={() => setExpanded((value) => !value)}
          title={toggleLabel}
          className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <TaskHeader task={task} now={now} />
          <ChevronRight
            aria-hidden
            className={cn(
              'mt-1 size-3.5 shrink-0 text-faint transition-transform motion-reduce:transition-none',
              expanded && 'rotate-90',
            )}
          />
        </button>
        {running && (
          <IconButton
            label={t('activity.stopCommand')}
            size="icon-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void stopCommand(command.commandId).finally(() => setBusy(false))
            }}
          >
            <Square />
          </IconButton>
        )}
      </div>
      {expanded && (
        <pre className="mx-2 mb-1 max-h-56 overflow-auto rounded-item bg-sunk p-2 font-mono text-[11px] text-fg2">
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

function AutoFixGroupRow({
  group,
  now,
  onOpenAutoFix,
}: {
  readonly group: AutoFixWatchGroup
  readonly now: number
  readonly onOpenAutoFix: (target: { readonly sessionId: string; readonly jobId: string }) => void
}) {
  const { t } = useTranslation('session')
  const [expanded, setExpanded] = useState(group.jobs.length > 1)
  const title = watchTitle(group.watch, group.watchId)
  const max = group.watch?.maxAttempts ?? group.latest.attempt
  const statusLabel = t(`autofix.job.status.${group.latest.status}`, { ns: 'settings' })
  const meta = t('background.autoFixLatest', {
    status: statusLabel,
    attempt: group.latest.attempt,
    max,
  })
  const durationTask: BackgroundTask = {
    key: `autofix-group:${group.watchId}`,
    kind: 'autofix',
    running: group.running,
    startedAt: group.startedAt,
    endedAt: group.endedAt,
    durationMs: group.durationMs,
    delegation: undefined,
    job: group.latest,
    watch: group.watch,
    command: undefined,
  }
  const openLatest = () => {
    const sessionId = group.latest.sessionId
    if (sessionId === undefined) return
    onOpenAutoFix({ sessionId, jobId: group.latest.jobId })
  }
  const ariaLabel =
    group.watch?.prNumber !== undefined
      ? t('background.autoFixItem', { repo: group.watch.repo, number: group.watch.prNumber })
      : t('background.autoFixFallback', { id: title })
  return (
    <article aria-label={ariaLabel} className="rounded-item">
      <div className="flex items-start gap-2 rounded-item px-2 py-1.5 hover:bg-hover">
        <button
          type="button"
          onClick={openLatest}
          className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <Wrench aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-note font-medium text-fg2">
                {title}
              </span>
              <TaskDuration task={durationTask} now={now} />
            </span>
            <span className="mt-0.5 block truncate text-note text-muted">{meta}</span>
          </span>
          <ChevronRight aria-hidden className="mt-1 size-3.5 shrink-0 text-faint" />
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
                'size-3.5 transition-transform motion-reduce:transition-none',
                expanded && 'rotate-180',
              )}
            />
          </button>
        )}
      </div>
      {expanded && group.jobs.length > 1 && (
        <ul className="mb-1 flex flex-col gap-px pl-7 pr-2">
          {group.jobs.map((job) => {
            const sessionId = job.sessionId
            const attemptLabel = t('background.attempt', { attempt: job.attempt, max })
            const jobStatus = t(`autofix.job.status.${job.status}`, { ns: 'settings' })
            return (
              <li key={job.jobId}>
                <button
                  type="button"
                  disabled={sessionId === undefined}
                  onClick={() => {
                    if (sessionId === undefined) return
                    onOpenAutoFix({ sessionId, jobId: job.jobId })
                  }}
                  className="flex w-full items-center gap-2 rounded-item px-2 py-1 text-left text-note text-fg2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {attemptLabel} · {jobStatus}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </article>
  )
}

function TaskRow({
  task,
  now,
  onOpenRun,
}: {
  readonly task: BackgroundTask
  readonly now: number
  /** 子 Agent 任务点开时查看它的运行详情。 */
  readonly onOpenRun?: ((runId: string) => void) | undefined
}) {
  const { ariaLabel } = useTaskText(task)
  if (task.kind === 'command') return <CommandTaskRow task={task} now={now} />
  const runId = task.delegation?.childRunId
  const open = onOpenRun !== undefined && runId !== undefined ? () => onOpenRun(runId) : undefined
  const content = (
    <>
      <TaskHeader task={task} now={now} />
      {open !== undefined && (
        <ChevronRight aria-hidden className="mt-1 size-3.5 shrink-0 text-faint" />
      )}
    </>
  )
  return (
    <article aria-label={ariaLabel} className="rounded-item">
      {open === undefined ? (
        <div className="flex items-start gap-2 rounded-item px-2 py-1.5 hover:bg-hover">
          {content}
        </div>
      ) : (
        <button
          type="button"
          onClick={open}
          className="flex w-full items-start gap-2 rounded-item px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
        >
          {content}
        </button>
      )}
    </article>
  )
}

function Group({
  title,
  count,
  children,
}: {
  readonly title: string
  readonly count: number
  readonly children: ReactNode
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-0.5 px-2 pt-3">
      <PanelSectionTitle title={title} count={count} className="px-2 pb-1" />
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  )
}

export function BackgroundTasksPanel({ sessionId, view, onOpenPanel }: SessionPanelContext) {
  const { t } = useTranslation('session')
  const { running, finished, autoFixRunning, autoFixFinished } = useBackgroundTasks(view, sessionId)
  const refreshCommands = useSessionStore((state) => state.refreshCommands)
  const refreshAutofix = useSessionStore((state) => state.refreshAutofix)
  const now = useNow(running.length > 0 || autoFixRunning.length > 0)
  const openAutoFix = (target: { readonly sessionId: string; readonly jobId: string }) =>
    onOpenPanel('autofix', { autoFixSessionId: target.sessionId, autoFixJobId: target.jobId })

  useEffect(() => {
    void refreshCommands()
    void refreshAutofix()
  }, [refreshAutofix, refreshCommands])

  const totalRunning = running.length + autoFixRunning.length
  const totalFinished = finished.length + autoFixFinished.length
  if (totalRunning === 0 && totalFinished === 0) {
    return (
      <PanelEmpty icon={<Activity />} hint={t('background.emptyHint')}>
        {t('background.empty')}
      </PanelEmpty>
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto pb-3">
      {totalRunning > 0 && (
        <Group title={t('background.running')} count={totalRunning}>
          {autoFixRunning.map((group) => (
            <li key={`autofix:${group.watchId}`}>
              <AutoFixGroupRow group={group} now={now} onOpenAutoFix={openAutoFix} />
            </li>
          ))}
          {running.map((task) => (
            <li key={task.key}>
              <TaskRow
                task={task}
                now={now}
                onOpenRun={(runId) => onOpenPanel('delegation', { runId })}
              />
            </li>
          ))}
        </Group>
      )}
      {totalFinished > 0 && (
        <Group title={t('background.finished')} count={totalFinished}>
          {autoFixFinished.map((group) => (
            <li key={`autofix:${group.watchId}`}>
              <AutoFixGroupRow group={group} now={now} onOpenAutoFix={openAutoFix} />
            </li>
          ))}
          {finished.map((task) => (
            <li key={task.key}>
              <TaskRow
                task={task}
                now={now}
                onOpenRun={(runId) => onOpenPanel('delegation', { runId })}
              />
            </li>
          ))}
        </Group>
      )}
    </div>
  )
}
