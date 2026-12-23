/**
 * 活动中心（M4-07，管理界面 §9；ADR-0032）。
 *
 * 数据只来自主进程的 `activity.list` 快照，并随 `activity.changed` 重新读取；界面不维护第二份
 * 审批或运行状态。待审批可以就地决定，需要看 diff 的审批通过“查看”回到对应会话。
 *
 * 版式按“需要关注的事”排序：待审批 → 运行中 → 后台任务 → 最近完成。后台命令历史默认只展示
 * 运行中与最近 24 小时内结束的几条，更早的折叠；最近完成同样默认展示前几条，避免长列表刷屏。
 */
import {
  Activity as ActivityIcon,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  CircleX,
  Clock3,
  FileDiff,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Terminal,
  TriangleAlert,
} from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useTicker } from './hooks/use-ticker.js'
import type {
  ActivityApproval,
  ActivityCompleted,
  ActivityRunning,
  AgentDefinitionRef,
  AgentSummary,
  BackgroundCommand,
} from '@cairn/protocol'
import { translateError, type TFunction } from '@cairn/i18n'
import { agentName } from './agents/model.js'
import { groupCommands, isCommandRunning, RECENT_COMPLETED_LIMIT } from './activity-data.js'
import { CommandOutput } from './activity-output.js'
import { useSessionStore } from './store-context.js'
import { useCommandOutput } from './use-command-output.js'
import { Badge, Button, cn, IconButton } from './ui/index.js'
import { TITLE_BAR_INSET } from './layout/WindowControls.js'
import { ApprovalDecisions } from '@cairn/protocol/runtime'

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
  return useTicker(60_000)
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

/** 每段一张列表卡：行与行之间用 0.5px 发丝分隔，避免每条一张大卡片的厚重感。 */
const CARD_CLASS =
  'overflow-hidden rounded-card border-hairline border-hair bg-raise shadow-raise [&>*+*]:border-t-hairline [&>*+*]:border-hair'

function RowIcon({
  className,
  children,
}: {
  readonly className: string
  readonly children: ReactNode
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-7 shrink-0 place-items-center rounded-item [&_svg]:size-4',
        className,
      )}
    >
      {children}
    </span>
  )
}

function Section({
  title,
  label,
  count,
  children,
}: {
  readonly title: string
  readonly label: string
  readonly count: number
  readonly children: ReactNode
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h3 className="flex items-baseline gap-1.5 text-note font-medium text-fg2">
          {title}
          <span className="tabular text-caption font-normal text-faint">{count}</span>
        </h3>
      </div>
      <div className={CARD_CLASS}>{children}</div>
    </section>
  )
}

function ExpandRow({
  expanded,
  label,
  onClick,
}: {
  readonly expanded: boolean
  readonly label: string
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className="flex w-full items-center justify-center gap-1.5 px-4 py-2 text-note text-muted outline-none hover:bg-hover hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent"
    >
      <ChevronDown
        aria-hidden
        className={cn(
          'size-3.5 transition-transform motion-reduce:transition-none',
          expanded && 'rotate-180',
        )}
      />
      {label}
    </button>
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
      className="flex flex-col gap-2 px-4 py-3"
    >
      <div className="flex items-start gap-2.5">
        <RowIcon className="bg-warn-soft text-warn">
          <ShieldAlert />
        </RowIcon>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="min-w-0 truncate text-ui font-medium text-fg">
              {approval.sessionTitle}
            </h4>
            <span className="text-note text-muted">
              {displayAgent(approval.agent, agents, t, i18n.language)}
            </span>
            <Badge tone="warn" className="font-mono">
              {approval.toolName}
            </Badge>
          </div>
          <p className="mt-1 line-clamp-2 text-note text-fg2">{approval.summary}</p>
          <TimeAgo
            timestamp={approval.requestedAt}
            kind="requested"
            className="mt-1 block text-note text-faint"
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-[38px]">
        <Button size="sm" variant="ghost" onClick={() => onOpen(approval.sessionId)}>
          {t('activity.view')}
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onDecide('deny', approval)}
            className="text-danger hover:bg-danger-soft hover:text-danger"
          >
            {t('activity.deny')}
          </Button>
          {approval.kind !== 'no_checkpoint' && approval.toolTrust !== 'third-party' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onDecide(ApprovalDecisions.ALLOW_SESSION, approval)}
            >
              {t('activity.allowSession')}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => onDecide(ApprovalDecisions.ALLOW_ONCE, approval)}
          >
            {t('activity.allowOnce')}
          </Button>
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
      className="flex items-start gap-2.5 px-4 py-3"
    >
      <RowIcon className="bg-accent-soft text-accent">
        <Play className="fill-current" />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 className="min-w-0 truncate text-ui font-medium text-fg">{running.sessionTitle}</h4>
          <span className="text-note text-muted">
            {displayAgent(running.agent, agents, t, i18n.language)}
          </span>
          <Badge tone="accent">{t(`inspector.state.${running.state}`)}</Badge>
        </div>
        {running.summary !== '' && (
          <p className="mt-1 line-clamp-2 text-note text-fg2">{running.summary}</p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-note text-faint">
          {running.step !== undefined && <span className="font-mono">{running.step}</span>}
          <TimeAgo timestamp={running.updatedAt} kind="updated" />
        </div>
      </div>
      <Button size="sm" variant="ghost" onClick={() => onOpen(running.sessionId)}>
        {t('activity.view')}
      </Button>
    </article>
  )
}

type CompletedTone = 'ok' | 'danger' | 'warn' | 'neutral'

function completedTone(status: ActivityCompleted['status']): CompletedTone {
  if (status === 'completed') return 'ok'
  if (status === 'failed') return 'danger'
  if (status === 'limit_reached') return 'warn'
  return 'neutral'
}

const TONE_CLASS: Record<CompletedTone, string> = {
  ok: 'bg-ok-soft text-ok',
  danger: 'bg-danger-soft text-danger',
  warn: 'bg-warn-soft text-warn',
  neutral: 'bg-sunk text-muted',
}

function CompletedIcon({ status }: { readonly status: ActivityCompleted['status'] }) {
  if (status === 'failed') return <CircleX />
  if (status === 'aborted') return <CircleSlash />
  if (status === 'limit_reached') return <TriangleAlert />
  return <CheckCircle2 />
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
  const tone = completedTone(completed.status)
  return (
    <article
      aria-label={t('activity.completedItem', { session: completed.sessionTitle })}
      className="flex items-start gap-2.5 px-4 py-3"
    >
      <RowIcon className={TONE_CLASS[tone]}>
        <CompletedIcon status={completed.status} />
      </RowIcon>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 className="min-w-0 truncate text-ui font-medium text-fg">{completed.sessionTitle}</h4>
          <span className="text-note text-muted">
            {displayAgent(completed.agent, agents, t, i18n.language)}
          </span>
          <Badge tone={tone}>{t(`inspector.turn.${completed.status}`)}</Badge>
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
      <div className="flex shrink-0 items-center gap-1">
        {completed.changeSetId !== undefined && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onOpen(completed.sessionId, completed.changeSetId)}
          >
            <FileDiff aria-hidden />
            {t('activity.viewChanges')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => onOpen(completed.sessionId)}>
          {t('activity.view')}
        </Button>
      </div>
    </article>
  )
}

type CommandTone = 'accent' | 'warn' | 'danger' | 'neutral'

function commandTone(status: BackgroundCommand['status']): CommandTone {
  if (status === 'running') return 'accent'
  if (status === 'stopping') return 'warn'
  if (status === 'failed' || status === 'timed_out') return 'danger'
  return 'neutral'
}

function CommandRow({ command }: { readonly command: BackgroundCommand }) {
  const { t } = useTranslation('session')
  const stopCommand = useSessionStore((state) => state.stopCommand)
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = isCommandRunning(command)
  const output = useCommandOutput(command.commandId, expanded, running)

  const stop = async () => {
    setBusy(true)
    await stopCommand(command.commandId)
    setBusy(false)
  }

  return (
    <article
      aria-label={t('activity.commandItem', { command: command.command })}
      className="flex flex-col gap-2 px-4 py-3"
    >
      <div className="flex items-start gap-2.5">
        <RowIcon className={running ? 'bg-accent-soft text-accent' : 'bg-sunk text-fg2'}>
          <Terminal />
        </RowIcon>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <code
              className="min-w-0 flex-1 truncate font-mono text-code text-fg"
              title={command.command}
            >
              {command.command}
            </code>
            <Badge tone={commandTone(command.status)}>
              {t(`activity.commandStatus.${command.status}`)}
            </Badge>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-note text-faint">
            <span className="max-w-full truncate font-mono text-caption" title={command.cwd}>
              {command.cwd}
            </span>
            <TimeAgo
              timestamp={running ? command.startedAt : (command.endedAt ?? command.startedAt)}
              kind={running ? 'started' : 'completed'}
            />
            {command.exitCode !== undefined && command.exitCode !== null && (
              <span>{t('activity.exitCode', { code: command.exitCode })}</span>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-[38px]">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t('activity.hideOutput') : t('activity.showOutput')}
        </Button>
        {running && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void stop()}
            className="text-danger hover:bg-danger-soft hover:text-danger"
          >
            <Square aria-hidden className="fill-current" />
            {t('activity.stopCommand')}
          </Button>
        )}
      </div>
      {expanded && <CommandOutput output={output} />}
    </article>
  )
}

/** 活动内容本体；整页与右侧工作台共用，`compact` 只调整留白与标题层级。 */
export function ActivityContent({
  onOpenSession,
  compact = false,
}: {
  readonly onOpenSession: (sessionId: string, changeSetId?: string) => void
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
  const agents = useSessionStore((state) => state.agents) ?? []
  const [busy, setBusy] = useState<string | undefined>()
  const [showOlderCommands, setShowOlderCommands] = useState(false)
  const [showOlderCompleted, setShowOlderCompleted] = useState(false)

  useEffect(() => {
    void refreshActivity({ showLoading: true })
    void refreshCommands()
  }, [refreshActivity, refreshCommands])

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
  const now = useMinuteNow()
  const commandGroups = useMemo(() => groupCommands(commands, now), [commands, now])
  const shownCommands = showOlderCommands
    ? [...commandGroups.running, ...commandGroups.finished]
    : [...commandGroups.running, ...commandGroups.recentFinished]
  const olderCommands = commandGroups.finished.length - commandGroups.recentFinished.length
  const shownCompleted = showOlderCompleted ? completed : completed.slice(0, RECENT_COMPLETED_LIMIT)
  const olderCompleted = Math.max(0, completed.length - RECENT_COMPLETED_LIMIT)
  const empty =
    activity !== undefined &&
    approvals.length + running.length + completed.length + commands.length === 0

  return (
    <NowContext.Provider value={now}>
      <div
        className={cn(
          'flex flex-col',
          compact ? 'gap-3 px-3 py-3' : 'mx-auto w-full max-w-[920px] gap-5 px-7 py-6',
        )}
      >
        <header className="flex items-start gap-3">
          <span
            aria-hidden
            className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-paper bg-accent-soft text-accent shadow-hair [&_svg]:size-5"
          >
            <ActivityIcon />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              className={cn('tracking-[-0.01em] text-fg', compact ? 'text-heading' : 'text-page')}
            >
              {t('activity.title')}
            </h2>
            <p className={cn('text-muted', compact ? 'mt-0.5 text-caption' : 'mt-1 text-note')}>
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
            className="flex flex-col items-start gap-2 rounded-card bg-raise p-4 text-ui shadow-raise"
          >
            <p className="text-danger">{translateError(i18n, error)}</p>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void refreshActivity({ showLoading: true })}
            >
              <RefreshCw aria-hidden />
              {t('activity.retry')}
            </Button>
          </div>
        ) : activity === undefined ? (
          <p role="status" className="text-ui text-muted">
            {t('activity.loading')}
          </p>
        ) : empty ? (
          <div className="flex flex-col items-center gap-2 rounded-card bg-raise px-6 py-10 text-center shadow-raise">
            <span
              aria-hidden
              className="mb-1 grid size-11 place-items-center rounded-dialog bg-sunk text-muted shadow-hair [&_svg]:size-5"
            >
              <Clock3 />
            </span>
            <p className="text-ui font-medium text-fg">{t('activity.empty')}</p>
            <p className="max-w-[46ch] text-note text-muted">{t('activity.emptyHint')}</p>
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

            {commands.length > 0 && (
              <Section
                title={t('activity.commandsSection')}
                label={t('activity.commandsSection')}
                count={commands.length}
              >
                {shownCommands.map((command) => (
                  <CommandRow key={command.commandId} command={command} />
                ))}
                {olderCommands > 0 && (
                  <ExpandRow
                    expanded={showOlderCommands}
                    label={
                      showOlderCommands
                        ? t('activity.hideEarlierCommands')
                        : t('activity.showEarlierCommands', { count: olderCommands })
                    }
                    onClick={() => setShowOlderCommands((value) => !value)}
                  />
                )}
              </Section>
            )}

            {completed.length > 0 && (
              <Section
                title={t('activity.completedSection')}
                label={t('activity.completedSection')}
                count={completed.length}
              >
                {shownCompleted.map((item) => (
                  <CompletedRow
                    key={`${item.sessionId}:${item.runId}:${item.turnId ?? ''}:${item.completedAt}`}
                    completed={item}
                    agents={agents}
                    onOpen={onOpenSession}
                  />
                ))}
                {olderCompleted > 0 && (
                  <ExpandRow
                    expanded={showOlderCompleted}
                    label={
                      showOlderCompleted
                        ? t('activity.hideEarlierCompleted')
                        : t('activity.showEarlierCompleted', { count: olderCompleted })
                    }
                    onClick={() => setShowOlderCompleted((value) => !value)}
                  />
                )}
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
}: {
  readonly leading?: ReactNode
  readonly onOpenSession: (sessionId: string, changeSetId?: string) => void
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
        <ActivityContent onOpenSession={onOpenSession} />
      </div>
    </>
  )
}
