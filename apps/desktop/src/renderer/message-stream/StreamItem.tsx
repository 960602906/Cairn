/**
 * 消息流里的单个条目：用户消息、助手正文/活动组、空状态与轮次结果提示。
 *
 * 从 `MessageStream.tsx` 拆出（M11-06），行为不变；列表级编排（分组、虚拟滚动、
 * 轮次导航）留在 `MessageStream.tsx`。
 */
import { memo, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  planProgressSteps,
  rootRun,
  type MessageView,
  type PipelineView,
  type PlanView,
  type RestoreView,
  type RetryView,
  type ReviewLoopView,
  type SessionView,
} from '@cairn/core'
import { translateError, type I18nInstance, type TFunction } from '@cairn/i18n'
import type { AgentSummary, ErrorInfo } from '@cairn/protocol'
import { RestoreMarks } from '../Checkpoints.js'
import { PipelineCard } from '../PipelineCard.js'
import { PlanSummaryCard } from '../PlanCard.js'
import { ReviewLoopCard } from '../ReviewLoopCard.js'
import { useTicker } from '../hooks/use-ticker.js'
import type { StructuredPayload } from '../StructuredReviewResult.js'
import { useSessionStore } from '../store-context.js'
import { CairnMark, cn } from '../ui/index.js'
import {
  AgentBadgeHeader,
  AssistantContent,
  AssistantTurnTail,
  StreamMarks,
  TurnActivityGroup,
} from './AssistantMessageItem.js'
import { GoalContinuationRow } from './GoalCards.js'
import {
  NONE,
  propsEqualExceptLive,
  resolveAgentDisplay,
  type TurnActivityStep,
  type TurnFooter,
} from './model.js'
import { UserMessage } from './UserMessageItem.js'

const EMPTY_AGENTS: readonly AgentSummary[] = []
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export function Message({
  message,
  view,
  footer,
  plans,
  reviewLoops,
  pipelines,
  continued,
  restores,
  compacted,
  omitted,
  entering,
  onOpenPlan,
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
  leadingReasoning,
  mountCollapsed = false,
}: {
  readonly message: MessageView
  readonly view: SessionView
  readonly toolsFollow?: boolean
  /** 最终正文之前的思考：渲染为正文上方的折叠活动组。 */
  readonly leadingReasoning?: string | undefined
  readonly mountCollapsed?: boolean | undefined
  readonly canEdit: boolean
  readonly readOnly: boolean
  readonly turnNumber: number | undefined
  readonly turnCount: number
  readonly footer: TurnFooter | undefined
  readonly plans: readonly PlanView[]
  readonly reviewLoops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly restores: readonly RestoreView[] | undefined
  readonly continued: boolean
  readonly compacted: boolean
  readonly omitted: boolean
  readonly entering: boolean
  readonly onOpenPlan: (planId: string) => void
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
  const leadingSteps = useMemo<readonly TurnActivityStep[]>(
    () =>
      leadingReasoning === undefined || leadingReasoning.trim() === ''
        ? NONE
        : [{ key: message.messageId, reasoning: leadingReasoning }],
    [leadingReasoning, message.messageId],
  )

  if (message.role === 'user') {
    return (
      <div
        tabIndex={-1}
        className={cn(
          'flex scroll-mt-4 flex-col items-end rounded-item outline-none focus:outline-none focus-visible:outline-none',
          entering && 'animate-message-in',
        )}
        data-message-id={message.messageId}
        data-stream-item=""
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
      </div>
    )
  }

  return (
    <div
      className={cn(continued ? '-mt-3.5 text-fg' : 'text-fg', entering && 'animate-message-in')}
      data-message-id={message.messageId}
      data-stream-item=""
    >
      <StreamMarks compacted={compacted} omitted={omitted} summary={view.compaction?.summary} />
      <strong className="sr-only">{t('message.assistant')}</strong>
      {showAgentBadge && agentDisplayName !== undefined && (
        <AgentBadgeHeader summary={agentSummary} displayName={agentDisplayName} />
      )}
      {leadingSteps.length > 0 && (
        <TurnActivityGroup
          steps={leadingSteps}
          view={view}
          isRunning={false}
          awaiting={EMPTY_STRING_SET}
          resolvePaths={resolvePaths}
          onOpenFile={onOpenFile}
          onOpenRun={onOpenRun}
          mountCollapsed={mountCollapsed}
        />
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
        restores={restores}
        turnNumber={turnNumber}
        turnCount={turnCount}
        onOpenPlan={onOpenPlan}
        onOpenChanges={onOpenChanges}
        onOpenFile={onOpenFile}
        onOpenStructuredDetail={onOpenStructuredDetail}
        onOpenRun={onOpenRun}
        readOnly={readOnly}
      />
    </div>
  )
}

/** 已完成的消息：流式增量（只改 `view.live`）不触发重渲染。 */
export const MemoMessage = memo(Message, propsEqualExceptLive)

export function ActivityGroupItem({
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
  continued,
  restores,
  compacted,
  omitted,
  entering,
  turnNumber,
  turnCount,
  onOpenPlan,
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
  mountCollapsed = false,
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
  readonly mountCollapsed?: boolean | undefined
  readonly footer: TurnFooter | undefined
  readonly plans: readonly PlanView[]
  readonly reviewLoops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly continued: boolean
  readonly restores: readonly RestoreView[] | undefined
  readonly compacted: boolean
  readonly omitted: boolean
  readonly entering: boolean
  readonly turnNumber: number | undefined
  readonly turnCount: number
  readonly onOpenPlan: (planId: string) => void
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
    <div
      className={cn(continued ? '-mt-3.5 text-fg' : 'text-fg', entering && 'animate-message-in')}
      data-stream-item=""
    >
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
        mountCollapsed={mountCollapsed}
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
        restores={restores}
        turnNumber={turnNumber}
        turnCount={turnCount}
        onOpenPlan={onOpenPlan}
        onOpenChanges={onOpenChanges}
        onOpenFile={onOpenFile}
        onOpenStructuredDetail={onOpenStructuredDetail}
        onOpenRun={onOpenRun}
        readOnly={readOnly}
      />
    </div>
  )
}

/** 活动组与轮次尾注：流式正文增量（只改 `view.live`）不触发重渲染。 */
export const MemoActivityGroupItem = memo(ActivityGroupItem, propsEqualExceptLive)

export function EmptyStream({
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

export function RetryNotice({
  retry,
  t,
  i18n,
}: {
  readonly retry: RetryView
  readonly t: TFunction
  readonly i18n: I18nInstance
}): ReactNode {
  const deadline = retry.at + retry.delayMs
  const now = useTicker(250, { enabled: Date.now() < deadline, resetKey: deadline })
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  return t('turn.retrying', {
    reason: translateError(i18n, retry.error),
    seconds,
    attempt: retry.attempt,
    maxRetries: retry.maxRetries,
  })
}

export function crashMessage(crash: ErrorInfo, t: TFunction, i18n: I18nInstance): string {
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

export function turnOutcome(view: SessionView, t: TFunction, i18n: I18nInstance): ReactNode {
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
