/**
 * 消息流（M0-15c）：已完成的消息、进行中的消息与执行活动组。
 *
 * 纯归组逻辑、用户消息、助手消息/活动组与目标卡片分别拆在 `./message-stream/`；
 * 这里保留总装编排，并向外部及测试保持原有导出接口不变。
 */
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  goalUsage,
  planProgressSteps,
  plansForMessageStream,
  rootRun,
  type GoalView,
  type LiveMessageView,
  type MessageView,
  type PipelineView,
  type PlanView,
  type RestoreView,
  type RetryView,
  type ReviewLoopView,
  type SessionView,
  type TeamChangeView,
} from '@cairn/core'
import { translateError, type I18nInstance, type TFunction } from '@cairn/i18n'
import { isAgentDraftRef, type AgentSummary, type ErrorInfo } from '@cairn/protocol'
import { RestoreMarks, restoresByMessage } from './Checkpoints.js'
import { PipelineCard } from './PipelineCard.js'
import { AutoFixHandoffTurnCards, type AutoFixSidebarSelection } from './AutoFixHandoffCard.js'
import { type AutoFixHandoffTarget, type SessionAutoFixHandoff } from './auto-fix-handoff.js'
import {
  approvalsAwaitingForStream,
  liveMessagesForStream,
  showMainSessionStreamChrome,
  streamAutoFixHandoffs,
} from './message-stream/delegation-stream.js'
import { PlanSummaryCard } from './PlanCard.js'
import { ReviewLoopCard } from './ReviewLoopCard.js'
import { RunningIndicator } from './RunningIndicator.js'
import { outcomePresentation, runningActivityKey, TONE_SOFT } from './status-presentation.js'
import type { StructuredPayload } from './StructuredReviewResult.js'
import { useSessionStore } from './store-context.js'
import { Button, CairnMark, cn } from './ui/index.js'
import { localized } from './agents/model.js'
import {
  AgentBadgeHeader,
  AgentSwitchDivider,
  AssistantContent,
  AssistantTurnTail,
  CompactionMark,
  LiveMessage,
  OmissionNote,
  StreamMarks,
  TeamSwitchDivider,
  TurnActivityGroup,
} from './message-stream/AssistantMessageItem.js'
import { GoalContinuationRow, GoalEndedCard } from './message-stream/GoalCards.js'
import {
  afterLast,
  byTurn,
  continues,
  groupHasActiveTools,
  groupMessages,
  isLastOfRunTurn,
  isRootStreamLive,
  isStreamMessage,
  liveAssistantParts,
  markBetween,
  NO_FOOTERS,
  NO_MESSAGES,
  NONE,
  noopPlan,
  normalizeAssistantThinkTags,
  propsEqualExceptLive,
  resolveAgentDisplay,
  sameViewExceptLive,
  scopeItemsByRun,
  turnFooters,
  turnFootersFor,
  turnItems,
  type RenderItem,
  type TurnActivityStep,
  type TurnFooter,
} from './message-stream/model.js'
import { UserMessage } from './message-stream/UserMessageItem.js'

export {
  groupMessages,
  propsEqualExceptLive,
  sameViewExceptLive,
  turnFooters,
  type RenderItem,
  type TurnActivityStep,
  type TurnFooter,
}

const NO_RESTORES: ReadonlyMap<string, readonly RestoreView[]> = new Map()
const NO_LIVE: readonly LiveMessageView[] = []
const NO_RUNS: SessionView['runs'] = {}
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()
const EMPTY_AGENTS: readonly AgentSummary[] = []

/** 父组件每次渲染都传入新的回调时，换成引用稳定的包装（调用最新的回调），不打断子组件的 memo。 */
function useStableCallback<A extends unknown[], R>(
  fn: ((...args: A) => R) | undefined,
): ((...args: A) => R) | undefined {
  const ref = useRef(fn)
  useLayoutEffect(() => {
    ref.current = fn
  })
  const defined = fn !== undefined
  return useMemo(() => (defined ? (...args: A) => ref.current!(...args) : undefined), [defined])
}

/** 本次会话挂载时不播动画；之后新出现的消息才淡入。 */
function useEnteringIds(
  messages: readonly MessageView[],
  live: readonly LiveMessageView[],
): ReadonlySet<string> {
  const initial = useRef<ReadonlySet<string> | null>(null)
  if (initial.current === null) {
    const seed = new Set<string>()
    for (const message of messages) seed.add(message.messageId)
    for (const message of live) seed.add(message.messageId)
    initial.current = seed
  }
  return useMemo(() => {
    const base = initial.current!
    let entering: Set<string> | undefined
    for (const message of messages) {
      if (!base.has(message.messageId)) {
        entering ??= new Set()
        entering.add(message.messageId)
      }
    }
    for (const message of live) {
      if (!base.has(message.messageId)) {
        entering ??= new Set()
        entering.add(message.messageId)
      }
    }
    return entering ?? EMPTY_STRING_SET
  }, [messages, live])
}

function Message({
  message,
  view,
  footer,
  plans,
  reviewLoops,
  pipelines,
  autoFixHandoffs,
  projectPath,
  autoFixSidebar,
  continued,
  restores,
  compacted,
  omitted,
  entering,
  onOpenPlan,
  onOpenAutoFix,
  onOpenChanges,
  resolvePaths,
  onOpenFile,
  onOpenStructuredDetail,
  onOpenRun,
  canEdit,
  readOnly,
  turnNumber,
  turnCount,
  toolsFollow = false,
}: {
  readonly message: MessageView
  readonly view: SessionView
  readonly toolsFollow?: boolean
  readonly canEdit: boolean
  readonly readOnly: boolean
  readonly turnNumber: number | undefined
  readonly turnCount: number
  readonly footer: TurnFooter | undefined
  readonly plans: readonly PlanView[]
  readonly reviewLoops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly autoFixHandoffs: readonly SessionAutoFixHandoff[]
  readonly projectPath: string | undefined
  readonly autoFixSidebar: AutoFixSidebarSelection | undefined
  readonly restores: readonly RestoreView[] | undefined
  readonly continued: boolean
  readonly compacted: boolean
  readonly omitted: boolean
  readonly entering: boolean
  readonly onOpenPlan: (planId: string) => void
  readonly onOpenAutoFix: (target: AutoFixHandoffTarget) => void
  readonly onOpenChanges?: ((changeSetId?: string) => void) | undefined
  readonly resolvePaths?:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((s) => s.agents) ?? EMPTY_AGENTS
  const run = view.runs[message.runId]
  const isRootRun = run === undefined || run.parentRunId === undefined
  const { summary: agentSummary, displayName: agentDisplayName } = resolveAgentDisplay(
    run,
    agents,
    i18n.language,
    t,
  )
  const showAgentBadge = !continued && agentDisplayName !== undefined

  if (message.role === 'user') {
    return (
      <li
        tabIndex={-1}
        className={cn(
          'flex scroll-mt-4 flex-col items-end rounded-item outline-none focus:outline-none focus-visible:outline-none',
          entering && 'animate-message-in',
        )}
        data-turn={message.turnId}
      >
        <StreamMarks compacted={compacted} omitted={omitted} summary={view.compaction?.summary} />
        <strong className="sr-only">{t('message.user')}</strong>
        {message.origin === 'goal' ? (
          <GoalContinuationRow message={message} view={view} />
        ) : message.origin === 'plan' ? null : (
          <UserMessage
            message={message}
            view={view}
            canEdit={canEdit}
            turnNumber={turnNumber}
            turnCount={turnCount}
            onOpenFile={onOpenFile}
          />
        )}
        {restores && (
          <div className="self-stretch">
            <RestoreMarks view={view} restores={restores} />
          </div>
        )}
        {plans.map((plan) => (
          <PlanSummaryCard
            key={plan.planId}
            plan={plan}
            progressSteps={planProgressSteps(view, plan)}
            onOpen={onOpenPlan}
          />
        ))}
        {reviewLoops.map((loop) => (
          <ReviewLoopCard
            key={loop.reviewId}
            loop={loop}
            onOpenDetail={onOpenStructuredDetail}
            onOpenRun={onOpenRun}
          />
        ))}
        {pipelines.map((pipeline) => (
          <PipelineCard
            key={pipeline.pipelineId}
            pipeline={pipeline}
            onOpenDetail={onOpenStructuredDetail}
            onOpenRun={onOpenRun}
          />
        ))}
        <AutoFixHandoffTurnCards
          handoffs={autoFixHandoffs}
          projectPath={projectPath}
          sidebarSelection={autoFixSidebar}
          onOpen={onOpenAutoFix}
        />
      </li>
    )
  }

  return (
    <li className={cn(continued ? '-mt-3.5 text-fg' : 'text-fg', entering && 'animate-message-in')}>
      <StreamMarks compacted={compacted} omitted={omitted} summary={view.compaction?.summary} />
      <strong className="sr-only">{t('message.assistant')}</strong>
      {showAgentBadge && agentDisplayName !== undefined && (
        <AgentBadgeHeader summary={agentSummary} displayName={agentDisplayName} />
      )}
      <AssistantContent
        parts={message.content}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
        onOpenStructuredDetail={onOpenStructuredDetail}
      />
      <AssistantTurnTail
        view={view}
        messageId={message.messageId}
        turnId={message.turnId}
        incomplete={Boolean(message.incomplete && !toolsFollow)}
        isRootRun={isRootRun}
        footer={footer}
        plans={plans}
        reviewLoops={reviewLoops}
        pipelines={pipelines}
        autoFixHandoffs={autoFixHandoffs}
        projectPath={projectPath}
        autoFixSidebar={autoFixSidebar}
        restores={restores}
        turnNumber={turnNumber}
        turnCount={turnCount}
        onOpenPlan={onOpenPlan}
        onOpenAutoFix={onOpenAutoFix}
        onOpenChanges={onOpenChanges}
        onOpenFile={onOpenFile}
        onOpenStructuredDetail={onOpenStructuredDetail}
        onOpenRun={onOpenRun}
        readOnly={readOnly}
      />
    </li>
  )
}

/** 已完成的消息：流式增量（只改 `view.live`）不触发重渲染。 */
const MemoMessage = memo(Message, propsEqualExceptLive)

function ActivityGroupItem({
  steps,
  view,
  messageId,
  runId,
  turnId,
  incomplete,
  isRunning,
  awaiting,
  footer,
  plans,
  reviewLoops,
  pipelines,
  autoFixHandoffs,
  projectPath,
  autoFixSidebar,
  continued,
  restores,
  compacted,
  omitted,
  entering,
  turnNumber,
  turnCount,
  onOpenPlan,
  onOpenAutoFix,
  onOpenChanges,
  resolvePaths,
  onOpenFile,
  onOpenStructuredDetail,
  onOpenRun,
  compactDelegation,
  activeDelegationRunId,
  liveReasoning,
  thinkingPlaceholder = false,
  readOnly,
}: {
  readonly steps: readonly TurnActivityStep[]
  readonly view: SessionView
  readonly messageId: string
  readonly runId: string
  readonly turnId: string | undefined
  readonly incomplete: boolean
  readonly isRunning: boolean
  readonly awaiting: ReadonlySet<string>
  readonly liveReasoning?: string | undefined
  readonly thinkingPlaceholder?: boolean
  readonly footer: TurnFooter | undefined
  readonly plans: readonly PlanView[]
  readonly reviewLoops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly autoFixHandoffs: readonly SessionAutoFixHandoff[]
  readonly projectPath: string | undefined
  readonly autoFixSidebar: AutoFixSidebarSelection | undefined
  readonly continued: boolean
  readonly restores: readonly RestoreView[] | undefined
  readonly compacted: boolean
  readonly omitted: boolean
  readonly entering: boolean
  readonly turnNumber: number | undefined
  readonly turnCount: number
  readonly onOpenPlan: (planId: string) => void
  readonly onOpenAutoFix: (target: AutoFixHandoffTarget) => void
  readonly onOpenChanges?: ((changeSetId?: string) => void) | undefined
  readonly resolvePaths?:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
  readonly compactDelegation?: boolean | undefined
  readonly activeDelegationRunId?: string | undefined
  readonly readOnly: boolean
}) {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((s) => s.agents) ?? EMPTY_AGENTS
  const run = view.runs[runId]
  const isRootRun = run === undefined || run.parentRunId === undefined
  const { summary: agentSummary, displayName: agentDisplayName } = resolveAgentDisplay(
    run,
    agents,
    i18n.language,
    t,
  )
  const showAgentBadge = !continued && agentDisplayName !== undefined
  return (
    <li className={cn(continued ? '-mt-3.5 text-fg' : 'text-fg', entering && 'animate-message-in')}>
      <StreamMarks compacted={compacted} omitted={omitted} summary={view.compaction?.summary} />
      <strong className="sr-only">{t('message.assistant')}</strong>
      {showAgentBadge && agentDisplayName !== undefined && (
        <AgentBadgeHeader summary={agentSummary} displayName={agentDisplayName} />
      )}
      <TurnActivityGroup
        steps={steps}
        view={view}
        isRunning={isRunning}
        awaiting={awaiting}
        liveReasoning={liveReasoning}
        thinkingPlaceholder={thinkingPlaceholder}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
        onOpenRun={onOpenRun}
        compactDelegation={compactDelegation}
        activeDelegationRunId={activeDelegationRunId}
        autoFixHandoffs={autoFixHandoffs}
        projectPath={projectPath}
        autoFixSidebar={autoFixSidebar}
        onOpenAutoFix={onOpenAutoFix}
      />
      <AssistantTurnTail
        view={view}
        messageId={messageId}
        turnId={turnId}
        incomplete={incomplete}
        isRootRun={isRootRun}
        footer={footer}
        plans={plans}
        reviewLoops={reviewLoops}
        pipelines={pipelines}
        autoFixHandoffs={NONE}
        projectPath={projectPath}
        autoFixSidebar={autoFixSidebar}
        restores={restores}
        turnNumber={turnNumber}
        turnCount={turnCount}
        onOpenPlan={onOpenPlan}
        onOpenAutoFix={onOpenAutoFix}
        onOpenChanges={onOpenChanges}
        onOpenFile={onOpenFile}
        onOpenStructuredDetail={onOpenStructuredDetail}
        onOpenRun={onOpenRun}
        readOnly={readOnly}
      />
    </li>
  )
}

/** 活动组与轮次尾注：流式正文增量（只改 `view.live`）不触发重渲染。 */
const MemoActivityGroupItem = memo(ActivityGroupItem, propsEqualExceptLive)

function EmptyStream({
  title,
  hint,
}: {
  readonly title?: string | undefined
  readonly hint?: string | undefined
}) {
  const { t } = useTranslation('session')
  return (
    <div className="flex flex-col items-center gap-2.5 px-6 pt-16 pb-8 text-center">
      <CairnMark size={44} className="text-faint" />
      <p className="text-ui font-medium text-fg2">{title ?? t('chat.empty.title')}</p>
      <p className="max-w-[340px] text-note text-muted">{hint ?? t('chat.empty.hint')}</p>
    </div>
  )
}

function RetryNotice({
  retry,
  t,
  i18n,
}: {
  readonly retry: RetryView
  readonly t: TFunction
  readonly i18n: I18nInstance
}): ReactNode {
  const deadline = retry.at + retry.delayMs
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (deadline <= Date.now()) return undefined
    const timer = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= deadline) clearInterval(timer)
    }, 250)
    return () => clearInterval(timer)
  }, [deadline])
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  return t('turn.retrying', {
    reason: translateError(i18n, retry.error),
    seconds,
    attempt: retry.attempt,
    maxRetries: retry.maxRetries,
  })
}

function crashMessage(crash: ErrorInfo, t: TFunction, i18n: I18nInstance): string {
  const cause = crash.params?.['cause']
  if (
    cause === 'credentials.missing' ||
    cause === 'credentials.decrypt_failed' ||
    cause === 'credentials.unavailable'
  ) {
    return t('turn.failed', { reason: translateError(i18n, { code: cause }) })
  }
  return t('crashed.message')
}

function turnOutcome(view: SessionView, t: TFunction, i18n: I18nInstance): ReactNode {
  if (view.crash) return crashMessage(view.crash, t, i18n)
  const turn = rootRun(view)?.turn
  if (turn?.status === 'aborted') {
    if (turn.abortReason === 'shutdown') return t('turn.interrupted')
    const hasIncomplete = view.messages.some(
      (message) =>
        message.role === 'assistant' &&
        message.turnId === turn.turnId &&
        message.incomplete === true,
    )
    if (hasIncomplete) return undefined
    return t('turn.aborted')
  }
  if (turn?.status === 'running' && turn.retry) {
    return <RetryNotice retry={turn.retry} t={t} i18n={i18n} />
  }
  if (turn?.status !== 'failed') return undefined
  const limit = turn.limitReached
  if (limit?.limit === 'maxStepsPerTurn') return t('turn.limit_reached', { maxSteps: limit.value })
  if (limit?.limit === 'maxTurnDurationMs') {
    return t('turn.limit.maxTurnDurationMs', { minutes: Math.round(limit.value / 60_000) })
  }
  if (limit) return t(`turn.limit.${limit.limit}`, { value: limit.value })
  return t('turn.failed', { reason: translateError(i18n, turn.error ?? { code: 'unknown' }) })
}

const noopAutoFix = () => undefined

export function MessageStream({
  view,
  onOpenPlan,
  onOpenAutoFix,
  onOpenChanges,
  sessionId,
  onContinue,
  onOpenFile,
  onOpenRun,
  onOpenGoal,
  onOpenStructuredDetail,
  autoFixSidebar,
  delegationSidebarRunId,
  scopedRunId,
  readOnly = false,
  emptyTitle,
  emptyHint,
}: {
  readonly view: SessionView | undefined
  readonly onOpenPlan?: ((planId: string) => void) | undefined
  readonly onOpenAutoFix?: ((target: AutoFixHandoffTarget) => void) | undefined
  readonly onOpenChanges?: ((changeSetId?: string) => void) | undefined
  readonly onOpenGoal?: (() => void) | undefined
  /** 点主对话里的 `delegate` 行时，在右侧打开对应子运行。 */
  readonly onOpenRun?: ((runId: string) => void) | undefined
  /** 右侧子 Agent 面板当前查看的运行；用于高亮卡片上的展开按钮。 */
  readonly delegationSidebarRunId?: string | undefined
  /** 只渲染这一条子运行的消息（右侧子 Agent 面板）。 */
  readonly scopedRunId?: string | undefined
  readonly sessionId?: string | undefined
  readonly onContinue?: ((prompt: string) => void) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly autoFixSidebar?: AutoFixSidebarSelection | undefined
  /** 只读查看（自动修复侧栏）：隐藏编辑、删除、重新生成、撤销与继续。 */
  readonly readOnly?: boolean | undefined
  /** 空会话时的标题与说明；不传时使用主对话的空状态文案。 */
  readonly emptyTitle?: string | undefined
  readonly emptyHint?: string | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const openPlan = useStableCallback(onOpenPlan) ?? noopPlan
  const openAutoFix = useStableCallback(onOpenAutoFix) ?? noopAutoFix
  const openChanges = useStableCallback(onOpenChanges)
  const openFile = useStableCallback(onOpenFile)
  const openGoal = useStableCallback(onOpenGoal)
  const openStructuredDetail = useStableCallback(onOpenStructuredDetail)
  const openRun = useStableCallback(onOpenRun)
  const compactDelegation = scopedRunId === undefined
  const showSessionChrome = showMainSessionStreamChrome(scopedRunId)
  const projects = useSessionStore((s) => s.projects)
  const pathsExist = useSessionStore((s) => s.pathsExist)
  const approvals = useSessionStore((s) => {
    const id = sessionId ?? s.activeSessionId
    return id === undefined ? undefined : s.approvals?.[id]
  })
  const awaitingApprovalSet = useMemo(
    () => approvalsAwaitingForStream(approvals, view, scopedRunId),
    [approvals, view, scopedRunId],
  )
  const viewMessages = view?.messages
  const viewRuns = view?.runs
  const viewRunOrder = view?.runOrder
  const messages = useMemo<readonly MessageView[]>(
    () =>
      viewMessages
        ?.filter((message) => isStreamMessage(message, viewRuns, scopedRunId))
        .map(normalizeAssistantThinkTags) ?? NO_MESSAGES,
    [viewMessages, viewRuns, scopedRunId],
  )
  const groupedItems = useMemo(() => groupMessages(messages), [messages])
  const rootMessages = useMemo(
    () =>
      scopedRunId === undefined
        ? messages.filter((message) => {
            const run = viewRuns?.[message.runId]
            return run === undefined || run.parentRunId === undefined
          })
        : messages,
    [messages, viewRuns, scopedRunId],
  )
  const turns = useMemo(() => {
    const numbers = new Map<string, number>()
    for (const message of rootMessages) {
      if (message.turnId !== undefined && !numbers.has(message.turnId)) {
        numbers.set(message.turnId, numbers.size + 1)
      }
    }
    return numbers
  }, [rootMessages])
  const turnStarts = useMemo(() => {
    const seen = new Set<string>()
    const starts = new Set<string>()
    for (const message of rootMessages) {
      if (message.role !== 'user' || message.turnId === undefined) continue
      if (seen.has(message.turnId)) continue
      seen.add(message.turnId)
      starts.add(message.messageId)
    }
    return starts
  }, [rootMessages])
  const viewLive = view?.live
  const live = useMemo(() => {
    if (viewLive === undefined || Object.keys(viewLive).length === 0) return NO_LIVE
    const sorted = Object.values(viewLive).sort((a, b) => a.startedAt - b.startedAt)
    return liveMessagesForStream(sorted, scopedRunId)
  }, [viewLive, scopedRunId])
  const enteringIds = useEnteringIds(messages, live)
  const awaiting = useSessionStore(
    (s) => view !== undefined && s.awaitingTurn[view.sessionId] === true,
  )
  const outcome = showSessionChrome && view ? turnOutcome(view, t, i18n) : undefined
  const outcomeStyle = showSessionChrome && view ? outcomePresentation(view) : undefined
  const runningKey =
    showSessionChrome && view !== undefined && outcome === undefined
      ? runningActivityKey(view, awaiting)
      : undefined
  const sendPrompt = useSessionStore((s) => s.sendPrompt)
  const agents = useSessionStore((s) => s.agents) ?? EMPTY_AGENTS
  const canContinue =
    !readOnly && view !== undefined && rootRun(view)?.turn?.limitReached !== undefined
  const hasLive = live.length > 0
  const footers = useMemo(
    () => (view ? turnFootersFor(messages, viewRuns ?? NO_RUNS, hasLive) : NO_FOOTERS),
    [view !== undefined, messages, viewRuns, hasLive],
  )
  const switchedRuns = useMemo(() => {
    if (!showSessionChrome || !view || view.runOrder.length <= 1)
      return new Map<string, { name: string; version: number | undefined }>()
    const map = new Map<string, { name: string; version: number | undefined }>()
    for (let i = 1; i < view.runOrder.length; i++) {
      const runId = view.runOrder[i]
      if (runId === undefined) continue
      const run = view.runs[runId]
      if (!run || run.parentRunId !== undefined) continue
      const firstMsg = view.messages.find((m) => m.runId === runId)
      if (firstMsg) {
        const { displayName } = resolveAgentDisplay(run, agents, i18n.language, t)
        map.set(firstMsg.messageId, {
          name: displayName ?? run.agent.id,
          version: isAgentDraftRef(run.agent) ? undefined : run.agent.version,
        })
      }
    }
    return map
  }, [showSessionChrome, viewRunOrder, viewRuns, viewMessages, agents, i18n.language, t])
  const liveSwitch = useMemo(() => {
    if (!showSessionChrome || !view || view.runOrder.length <= 1 || live.length === 0) {
      return undefined
    }
    const firstLive = live.find((entry) => isRootStreamLive(entry, view.runs))
    if (firstLive === undefined) return undefined
    const runIdx = view.runOrder.indexOf(firstLive.runId)
    if (runIdx > 0 && !messages.some((m) => m.runId === firstLive.runId)) {
      const run = view.runs[firstLive.runId]
      if (run !== undefined && run.parentRunId === undefined) {
        const { displayName } = resolveAgentDisplay(run, agents, i18n.language, t)
        return {
          name: displayName ?? run.agent.id,
          version: isAgentDraftRef(run.agent) ? undefined : run.agent.version,
        }
      }
    }
    return undefined
  }, [showSessionChrome, view, live, messages, agents, i18n.language, t])
  const teamDividers = useMemo(() => {
    const byMessage = new Map<string, TeamChangeView>()
    if (!showSessionChrome) {
      return { byMessage, live: undefined as TeamChangeView | undefined }
    }
    const changes = view?.teamChanges
    const first = messages[0]
    if (changes === undefined || changes.length === 0 || first === undefined) {
      return { byMessage, live: undefined as TeamChangeView | undefined }
    }
    let cursor = 0
    while (cursor < changes.length && changes[cursor]!.seq <= first.seq) cursor += 1
    for (let index = 1; index < messages.length; index++) {
      const from = messages[index - 1]!.seq
      const to = messages[index]!.seq
      let latest: TeamChangeView | undefined
      while (cursor < changes.length && changes[cursor]!.seq <= to) {
        const change = changes[cursor]!
        if (change.seq > from) latest = change
        cursor += 1
      }
      if (latest?.team !== undefined) byMessage.set(messages[index]!.messageId, latest)
    }
    let latest: TeamChangeView | undefined
    while (cursor < changes.length) {
      latest = changes[cursor]
      cursor += 1
    }
    const lastSeq = messages.at(-1)!.seq
    const liveChange =
      latest !== undefined && latest.seq > lastSeq && latest.team !== undefined ? latest : undefined
    return { byMessage, live: liveChange }
  }, [showSessionChrome, view?.teamChanges, messages])
  const liveTeamChange = teamDividers.live
  const viewRestores = view?.restores
  const restores = useMemo(
    () => (view ? restoresByMessage(view) : NO_RESTORES),
    [viewRestores, viewMessages],
  )
  const viewPlans = useMemo(() => {
    const scoped = scopeItemsByRun(view?.plans, scopedRunId)
    return scopedRunId === undefined ? plansForMessageStream(scoped) : scoped
  }, [view?.plans, scopedRunId])
  const viewLoops = useMemo(
    () => scopeItemsByRun(view?.reviewLoops, scopedRunId),
    [view?.reviewLoops, scopedRunId],
  )
  const viewPipelines = useMemo(
    () => scopeItemsByRun(view?.pipelineRuns, scopedRunId),
    [view?.pipelineRuns, scopedRunId],
  )
  const plansByTurn = useMemo(() => byTurn(viewPlans), [viewPlans])
  const loopsByTurn = useMemo(() => byTurn(viewLoops), [viewLoops])
  const pipelinesByTurn = useMemo(() => byTurn(viewPipelines), [viewPipelines])
  const autofix = useSessionStore((state) => state.autofix)
  const projectPath = view?.info?.projectPath
  const viewHandoffs = useMemo(
    () => streamAutoFixHandoffs(view, autofix, scopedRunId),
    [view, autofix, scopedRunId],
  )
  const handoffsByTurn = useMemo(() => byTurn(viewHandoffs), [viewHandoffs])
  const messageTurnIds = useMemo(
    () => new Set(messages.map((message) => message.turnId)),
    [messages],
  )
  const anchored = useMemo(
    () =>
      new Set(
        (viewPlans ?? [])
          .filter((plan) => plan.turnId !== undefined && messageTurnIds.has(plan.turnId))
          .map((plan) => plan.planId),
      ),
    [viewPlans, messageTurnIds],
  )
  const anchoredLoops = useMemo(
    () =>
      new Set(
        (viewLoops ?? [])
          .filter((loop) => loop.turnId !== undefined && messageTurnIds.has(loop.turnId))
          .map((loop) => loop.reviewId),
      ),
    [viewLoops, messageTurnIds],
  )
  const anchoredPipelines = useMemo(
    () =>
      new Set(
        (viewPipelines ?? [])
          .filter(
            (pipeline) => pipeline.turnId !== undefined && messageTurnIds.has(pipeline.turnId),
          )
          .map((pipeline) => pipeline.pipelineId),
      ),
    [viewPipelines, messageTurnIds],
  )
  const anchoredHandoffs = useMemo(
    () =>
      new Set(
        viewHandoffs
          .filter((handoff) => messageTurnIds.has(handoff.turnId))
          .map((handoff) => handoff.key),
      ),
    [viewHandoffs, messageTurnIds],
  )
  const endedGoalsByTurn = useMemo(() => {
    const map = new Map<string, GoalView[]>()
    for (const goalId of view?.goalOrder ?? []) {
      const goal = view?.goals[goalId]
      if (goal?.status !== 'ended' || goal.endedTurnId === undefined) continue
      const list = map.get(goal.endedTurnId) ?? []
      list.push(goal)
      map.set(goal.endedTurnId, list)
    }
    return map
  }, [view?.goalOrder, view?.goals])
  const projectId =
    view?.info?.projectPath === undefined
      ? undefined
      : projects?.find((project) => project.path === view.info?.projectPath)?.projectId
  const resolvePaths = useMemo(() => {
    if (projectId === undefined || typeof pathsExist !== 'function') return undefined
    return (paths: readonly string[]) => pathsExist(projectId, paths)
  }, [pathsExist, projectId])
  if (!view) {
    return (
      <>
        <EmptyStream title={emptyTitle} hint={emptyHint} />
        <ol aria-label={t('chat.messages')} className="flex flex-col gap-7" />
      </>
    )
  }
  const rootTurnId = rootRun(view)?.turn?.turnId
  const tail = groupedItems.at(-1)
  const tailIsLive =
    runningKey !== undefined && tail?.kind === 'activity_group' && tail.turnId === rootTurnId
  const rootLive = live.filter((entry) => isRootStreamLive(entry, view.runs))
  const primaryLive = rootLive[0]
  const liveParts = primaryLive === undefined ? undefined : liveAssistantParts(primaryLive)
  const tailMatchesLive =
    primaryLive !== undefined &&
    tail?.kind === 'activity_group' &&
    tail.turnId === primaryLive.turnId &&
    tail.messages.at(-1)?.runId === primaryLive.runId
  const liveThinkingFolded = liveParts !== undefined && liveParts.answerText === ''
  const extendTailWithThinking =
    runningKey === 'run.thinking' &&
    primaryLive === undefined &&
    tail?.kind === 'activity_group' &&
    tail.turnId === rootTurnId
  const syntheticThinking =
    runningKey === 'run.thinking' &&
    primaryLive === undefined &&
    rootTurnId !== undefined &&
    !extendTailWithThinking
  const showDetachedThinkingGroup =
    syntheticThinking || (liveThinkingFolded && !tailMatchesLive && !extendTailWithThinking)
  const thinkingCoveredByActivity =
    runningKey === 'run.thinking' &&
    (showDetachedThinkingGroup || tailMatchesLive || extendTailWithThinking)

  return (
    <>
      {messages.length === 0 && live.length === 0 && runningKey === undefined && (
        <EmptyStream title={emptyTitle} hint={emptyHint} />
      )}
      <ol aria-label={t('chat.messages')} className="flex flex-col gap-7">
        {groupedItems.map((item) => {
          if (item.kind === 'message') {
            const message = item.message
            const previous = messages[item.index - 1]?.seq ?? 0
            const toolsFollow = item.toolsFollow === true
            const lastOfTurn = !toolsFollow && isLastOfRunTurn(messages, item.index)
            const teamChange = teamDividers.byMessage.get(message.messageId)
            const switchInfo =
              teamChange === undefined ? switchedRuns.get(message.messageId) : undefined
            return (
              <Fragment key={message.messageId}>
                {showSessionChrome && teamChange?.team !== undefined && (
                  <li className="list-none">
                    <TeamSwitchDivider
                      name={localized(teamChange.team.name, i18n.language, teamChange.team.teamId)}
                      version={teamChange.team.version}
                    />
                  </li>
                )}
                {showSessionChrome && switchInfo && (
                  <li className="list-none">
                    <AgentSwitchDivider name={switchInfo.name} version={switchInfo.version} />
                  </li>
                )}
                <MemoMessage
                  message={message}
                  view={view}
                  footer={toolsFollow ? undefined : footers.get(message.messageId)}
                  plans={turnItems(plansByTurn, lastOfTurn, message.turnId)}
                  reviewLoops={turnItems(loopsByTurn, lastOfTurn, message.turnId)}
                  pipelines={turnItems(pipelinesByTurn, lastOfTurn, message.turnId)}
                  autoFixHandoffs={
                    showSessionChrome ? turnItems(handoffsByTurn, lastOfTurn, message.turnId) : NONE
                  }
                  projectPath={projectPath}
                  autoFixSidebar={autoFixSidebar}
                  continued={continues(messages[item.index - 1], message)}
                  restores={toolsFollow ? undefined : restores.get(message.messageId)}
                  compacted={
                    showSessionChrome && markBetween(previous, message.seq, view.compaction)
                  }
                  omitted={
                    showSessionChrome && markBetween(previous, message.seq, view.toolOutputOmitted)
                  }
                  entering={enteringIds.has(message.messageId)}
                  onOpenPlan={openPlan}
                  onOpenAutoFix={openAutoFix}
                  onOpenChanges={openChanges}
                  resolvePaths={resolvePaths}
                  onOpenFile={openFile}
                  onOpenStructuredDetail={openStructuredDetail}
                  canEdit={
                    !readOnly && message.role === 'user' && turnStarts.has(message.messageId)
                  }
                  readOnly={readOnly}
                  turnNumber={message.turnId === undefined ? undefined : turns.get(message.turnId)}
                  turnCount={turns.size}
                  toolsFollow={toolsFollow}
                />
                {scopedRunId === undefined &&
                  lastOfTurn &&
                  message.turnId !== undefined &&
                  (endedGoalsByTurn.get(message.turnId) ?? NONE).map((goal) => (
                    <li key={`goal-${goal.goalId}`} className="list-none">
                      <GoalEndedCard goal={goal} usage={goalUsage(view, goal)} onOpen={openGoal} />
                    </li>
                  ))}
              </Fragment>
            )
          }

          const group = item.messages
          const firstMsg = group[0]!
          const lastMsg = group[group.length - 1]!
          const firstIndex = item.indices[0]!
          const lastIndex = item.indices[item.indices.length - 1]!
          const previous = messages[firstIndex - 1]?.seq ?? 0
          const lastOfTurn = isLastOfRunTurn(messages, lastIndex)
          const teamChange = teamDividers.byMessage.get(firstMsg.messageId)
          const switchInfo =
            item.afterProse || teamChange !== undefined
              ? undefined
              : switchedRuns.get(firstMsg.messageId)
          const continued = item.afterProse || continues(messages[firstIndex - 1], firstMsg)
          const entering = group.some((m) => enteringIds.has(m.messageId))
          const isTailGroup = item === tail
          const overlay =
            isTailGroup && (tailMatchesLive || extendTailWithThinking) ? liveParts : undefined
          const groupLiveReasoning = overlay?.reasoningText
          const groupThinkingPlaceholder =
            (overlay !== undefined && overlay.answerText === '' && overlay.reasoningText === '') ||
            (isTailGroup && extendTailWithThinking)
          const isRunning =
            groupHasActiveTools(view, item) ||
            (isTailGroup && tailIsLive) ||
            overlay !== undefined ||
            (isTailGroup && extendTailWithThinking)
          const compacted =
            showSessionChrome &&
            !item.afterProse &&
            markBetween(previous, firstMsg.seq, view.compaction)
          const omitted =
            showSessionChrome &&
            !item.afterProse &&
            markBetween(previous, firstMsg.seq, view.toolOutputOmitted)

          return (
            <Fragment key={item.key}>
              {showSessionChrome && teamChange?.team !== undefined && !item.afterProse && (
                <li className="list-none">
                  <TeamSwitchDivider
                    name={localized(teamChange.team.name, i18n.language, teamChange.team.teamId)}
                    version={teamChange.team.version}
                  />
                </li>
              )}
              {showSessionChrome && switchInfo && (
                <li className="list-none">
                  <AgentSwitchDivider name={switchInfo.name} version={switchInfo.version} />
                </li>
              )}
              <MemoActivityGroupItem
                steps={item.steps}
                view={view}
                messageId={lastMsg.messageId}
                runId={firstMsg.runId}
                turnId={lastMsg.turnId}
                incomplete={Boolean(lastMsg.incomplete)}
                isRunning={isRunning}
                awaiting={awaitingApprovalSet}
                liveReasoning={groupLiveReasoning}
                thinkingPlaceholder={groupThinkingPlaceholder}
                footer={footers.get(lastMsg.messageId)}
                plans={turnItems(plansByTurn, lastOfTurn, lastMsg.turnId)}
                reviewLoops={turnItems(loopsByTurn, lastOfTurn, lastMsg.turnId)}
                pipelines={turnItems(pipelinesByTurn, lastOfTurn, lastMsg.turnId)}
                autoFixHandoffs={
                  showSessionChrome ? turnItems(handoffsByTurn, lastOfTurn, lastMsg.turnId) : NONE
                }
                projectPath={projectPath}
                autoFixSidebar={autoFixSidebar}
                continued={continued}
                restores={restores.get(lastMsg.messageId)}
                compacted={compacted}
                omitted={omitted}
                entering={entering}
                turnNumber={lastMsg.turnId === undefined ? undefined : turns.get(lastMsg.turnId)}
                turnCount={turns.size}
                onOpenPlan={openPlan}
                onOpenAutoFix={openAutoFix}
                onOpenChanges={openChanges}
                resolvePaths={resolvePaths}
                onOpenFile={openFile}
                onOpenStructuredDetail={openStructuredDetail}
                onOpenRun={openRun}
                compactDelegation={compactDelegation}
                activeDelegationRunId={delegationSidebarRunId}
                readOnly={readOnly}
              />
              {scopedRunId === undefined &&
                lastOfTurn &&
                lastMsg.turnId !== undefined &&
                (endedGoalsByTurn.get(lastMsg.turnId) ?? NONE).map((goal) => (
                  <li key={`goal-${goal.goalId}`} className="list-none">
                    <GoalEndedCard goal={goal} usage={goalUsage(view, goal)} onOpen={openGoal} />
                  </li>
                ))}
            </Fragment>
          )
        })}
        {viewPlans
          .filter((plan) => !anchored.has(plan.planId))
          .map((plan) => (
            <li key={plan.planId} className="list-none">
              <PlanSummaryCard
                plan={plan}
                progressSteps={planProgressSteps(view, plan)}
                onOpen={openPlan}
              />
            </li>
          ))}
        {viewLoops
          .filter((loop) => !anchoredLoops.has(loop.reviewId))
          .map((loop) => (
            <li key={loop.reviewId} className="list-none">
              <ReviewLoopCard loop={loop} onOpenDetail={openStructuredDetail} onOpenRun={openRun} />
            </li>
          ))}
        {viewPipelines
          .filter((pipeline) => !anchoredPipelines.has(pipeline.pipelineId))
          .map((pipeline) => (
            <li key={pipeline.pipelineId} className="list-none">
              <PipelineCard
                pipeline={pipeline}
                onOpenDetail={openStructuredDetail}
                onOpenRun={openRun}
              />
            </li>
          ))}
        {showSessionChrome &&
          viewHandoffs
            .filter((handoff) => !anchoredHandoffs.has(handoff.key))
            .map((handoff) => (
              <li key={handoff.key} className="list-none">
                <AutoFixHandoffTurnCards
                  handoffs={[handoff]}
                  projectPath={projectPath}
                  sidebarSelection={autoFixSidebar}
                  onOpen={openAutoFix}
                />
              </li>
            ))}
        {showSessionChrome &&
          view?.compaction &&
          afterLast(messages.at(-1)?.seq ?? 0, view.compaction) && (
            <li className="list-none">
              <CompactionMark summary={view.compaction.summary} />
            </li>
          )}
        {showSessionChrome &&
          view?.toolOutputOmitted &&
          afterLast(messages.at(-1)?.seq ?? 0, view.toolOutputOmitted) && (
            <li className="list-none">
              <OmissionNote />
            </li>
          )}
        {showSessionChrome && liveTeamChange?.team !== undefined && (
          <li className="list-none">
            <TeamSwitchDivider
              name={localized(liveTeamChange.team.name, i18n.language, liveTeamChange.team.teamId)}
              version={liveTeamChange.team.version}
            />
          </li>
        )}
        {showSessionChrome && liveTeamChange === undefined && liveSwitch && (
          <li className="list-none">
            <AgentSwitchDivider name={liveSwitch.name} version={liveSwitch.version} />
          </li>
        )}
        {showSessionChrome &&
          showDetachedThinkingGroup &&
          (() => {
            const detachedLive = primaryLive
            const detachedRun =
              detachedLive === undefined ? undefined : view.runs[detachedLive.runId]
            const detachedContinued =
              detachedLive === undefined ? false : continues(messages.at(-1), detachedLive)
            const { summary: detachedAgentSummary, displayName: detachedAgentName } =
              detachedRun === undefined
                ? { summary: undefined, displayName: undefined }
                : resolveAgentDisplay(detachedRun, agents, i18n.language, t)
            return (
              <li className="list-none text-fg">
                {!detachedContinued && detachedAgentName !== undefined && (
                  <AgentBadgeHeader
                    summary={detachedAgentSummary}
                    displayName={detachedAgentName}
                  />
                )}
                <TurnActivityGroup
                  key={detachedLive?.messageId ?? `thinking:${rootTurnId ?? 'live'}`}
                  steps={[]}
                  view={view}
                  isRunning
                  awaiting={awaitingApprovalSet}
                  liveReasoning={liveParts?.reasoningText}
                  thinkingPlaceholder={liveParts === undefined || liveParts.reasoningText === ''}
                  resolvePaths={resolvePaths}
                  onOpenFile={openFile}
                  onOpenRun={openRun}
                  compactDelegation={compactDelegation}
                  activeDelegationRunId={delegationSidebarRunId}
                />
              </li>
            )
          })()}
        {live
          .filter((message) => liveAssistantParts(message).answerText !== '')
          .map((message, index) => (
            <LiveMessage
              key={message.messageId}
              live={message}
              view={view}
              continued={index === 0 && continues(messages.at(-1), message)}
              entering={enteringIds.has(message.messageId)}
              resolvePaths={resolvePaths}
              onOpenFile={onOpenFile}
            />
          ))}
      </ol>
      {runningKey !== undefined && !tailIsLive && !thinkingCoveredByActivity && (
        <RunningIndicator text={t(runningKey)} />
      )}
      {outcome && outcomeStyle && (
        <div
          className={`flex items-center gap-3 rounded-card px-3.5 py-2.5 text-ui ${TONE_SOFT[outcomeStyle.tone]}`}
        >
          <span role="img" aria-label={t(outcomeStyle.iconLabelKey)} className="shrink-0">
            <outcomeStyle.Icon aria-hidden className="size-4" />
          </span>
          <p className="min-w-0 flex-1">{outcome}</p>
          {canContinue && (
            <Button
              size="sm"
              onClick={() => {
                const prompt = t('turn.continue.prompt')
                if (onContinue) onContinue(prompt)
                else void sendPrompt(prompt)
              }}
            >
              {t('turn.continue')}
            </Button>
          )}
        </div>
      )}
    </>
  )
}
