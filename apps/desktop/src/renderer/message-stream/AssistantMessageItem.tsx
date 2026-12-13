/** 助手消息、思考过程、活动组、流式消息与轮次分隔线组件。 */
import { Check, ChevronRight, CirclePause, Copy, Lightbulb } from 'lucide-react'
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  salvageStructuredEnvelope,
  type LiveMessageView,
  type MessageView,
  type PipelineView,
  type PlanView,
  type RestoreView,
  type ReviewLoopView,
  planProgressSteps,
  type SessionView,
} from '@cairn/core'
import type { AgentSummary, ContentPart } from '@cairn/protocol'
import { AgentAvatar } from '../agents/AgentAvatar.js'
import { RestoreMarks, UndoTurnButton } from '../Checkpoints.js'
import { TurnChanges } from '../FileChanges.js'
import { Markdown } from '../Markdown.js'
import { PipelineCard } from '../PipelineCard.js'
import { PlanSummaryCard } from '../PlanCard.js'
import { ReviewLoopCard } from '../ReviewLoopCard.js'
import { useSessionStore } from '../store-context.js'
import {
  bindOpenDetail,
  looksLikeStructuredJson,
  parseStructuredPayload,
  StructuredEnvelopeResult,
  StructuredPayloadInline,
  StructuredReviewResult,
  streamingStructuredSummary,
  type StructuredPayload,
} from '../StructuredReviewResult.js'
import { CompactDelegationCard } from '../CompactDelegationCard.js'
import { isDelegateTool, resolveDelegateOpenRunId } from '../delegate-tool-ui.js'
import {
  ACTIVITY_TRIGGER_CLASS,
  ActivityGroupHeaderContent,
  latestActivityHeadline,
  ToolStep,
  ToolTimeline,
  type ActivityHeadline,
} from '../ToolTimeline.js'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  IconButton,
  Shimmer,
  cn,
} from '../ui/index.js'
import { useCopyFeedback } from '../use-copy.js'
import {
  liveAssistantParts,
  propsEqualExceptLive,
  resolveAgentDisplay,
  type TurnActivityStep,
  type TurnFooter,
} from './model.js'
import { RegenerateButton } from './UserMessageItem.js'

/** 分组头：新的说话者开始时显示；同一轮同一运行的后续块不重复。 */
export function AgentBadgeHeader({
  summary,
  displayName,
}: {
  readonly summary: AgentSummary | undefined
  readonly displayName: string
}) {
  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-note font-medium text-fg2">
      <AgentAvatar icon={summary?.icon} color={summary?.color} size={16} />
      <span>{displayName}</span>
    </div>
  )
}

/** 本轮结束后，最后一条助手消息下面的操作：复制本轮回复、撤销本轮。 */
export function TurnActions({
  text,
  children,
}: {
  readonly text: string
  readonly children?: ReactNode
}) {
  const { t } = useTranslation('session')
  const { copied, copy } = useCopyFeedback()
  return (
    <div className="mt-2 flex items-center gap-1 text-note text-muted">
      <IconButton
        label={copied ? t('message.copied') : t('message.copy')}
        size="icon-sm"
        disabled={text === ''}
        onClick={() => void copy(text)}
      >
        {copied ? <Check className="text-ok" /> : <Copy />}
      </IconButton>
      {children}
    </div>
  )
}

export function ThinkingBody({
  children,
  streaming = false,
}: {
  readonly children: ReactNode
  readonly streaming?: boolean | undefined
}) {
  return (
    <div
      data-thinking-body=""
      className={cn(
        'mt-1 mb-1.5 ml-[25px] border-l-hairline border-l-hair pl-3 text-ui leading-relaxed whitespace-pre-wrap text-faint',
        streaming && 'stream-caret-anchor',
      )}
    >
      {children}
      {streaming ? <span aria-hidden className="stream-caret" /> : null}
    </div>
  )
}

/** 思考过程：收起时显示可换行的摘要，点开看全文；仅含空白时不渲染空折叠框。 */
export const Reasoning = memo(function Reasoning({
  text,
  mountCollapsed = false,
  expandedWhileActive = false,
  streaming = false,
}: {
  readonly text: string
  readonly mountCollapsed?: boolean | undefined
  /** 轮次进行中自动展开；结束后收起，除非用户已手动切换。 */
  readonly expandedWhileActive?: boolean | undefined
  readonly streaming?: boolean | undefined
}) {
  const { t } = useTranslation('session')
  const userToggled = useRef(false)
  const [open, setOpen] = useState(expandedWhileActive)
  useEffect(() => {
    if (userToggled.current) return
    setOpen(expandedWhileActive)
  }, [expandedWhileActive])
  const body = text.trim()
  const summary = body.replace(/\s+/g, ' ')
  if (summary === '') return null
  const onOpenChange = (next: boolean) => {
    userToggled.current = true
    setOpen(next)
  }
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="max-w-full">
      <CollapsibleTrigger
        aria-label={t('message.reasoning')}
        className={cn(
          'group/reasoning -mx-[7px] grid min-h-[26px] w-full cursor-pointer items-start gap-x-[7px] rounded-item px-[7px] py-1 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent',
          open ? 'grid-cols-[18px_auto_14px]' : 'grid-cols-[18px_auto_minmax(0,1fr)_14px]',
        )}
      >
        <span className="flex h-[18px] w-[18px] items-center">
          <Lightbulb aria-hidden className="size-[13px] shrink-0 text-muted opacity-70" />
        </span>
        <span className="flex h-[18px] shrink-0 items-center text-micro font-medium tracking-[.04em] text-muted">
          {t('message.reasoningShort')}
        </span>
        {!open && (
          <span className="min-w-0 line-clamp-1 text-note leading-snug break-words whitespace-normal text-faint">
            {summary}
          </span>
        )}
        <ChevronRight
          aria-hidden
          className={cn(
            'mt-0.5 size-3.5 shrink-0 text-faint opacity-40 transition-transform duration-150 group-hover/reasoning:opacity-70',
            open && 'rotate-90 opacity-70',
          )}
        />
      </CollapsibleTrigger>
      {mountCollapsed ? (
        <CollapsibleContent forceMount aria-hidden={!open} className={cn(!open && 'hidden')}>
          <ThinkingBody streaming={streaming && open}>{body}</ThinkingBody>
        </CollapsibleContent>
      ) : (
        <CollapsibleContent>
          {open && <ThinkingBody streaming={streaming && open}>{body}</ThinkingBody>}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
})

/** 助手正文：结构化 JSON 用紧凑卡片；其余按 Markdown。行内代码里的项目路径可以点开。 */
export const AssistantContent = memo(function AssistantContent({
  parts,
  resolvePaths,
  onOpenFile,
  onOpenStructuredDetail,
}: {
  readonly parts: readonly ContentPart[]
  readonly resolvePaths:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  readonly onOpenFile: ((path: string, line?: number) => void) | undefined
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
}) {
  const { t } = useTranslation('session')
  return parts.map((part, index) => {
    if (part.type === 'text') {
      const payload = parseStructuredPayload(part.text)
      if (payload?.kind === 'review') {
        return (
          <StructuredReviewResult
            key={index}
            review={payload.review}
            compact
            onOpenDetail={bindOpenDetail(onOpenStructuredDetail, payload)}
          />
        )
      }
      if (payload?.kind === 'envelope') {
        return (
          <StructuredEnvelopeResult
            key={index}
            envelope={payload.envelope}
            compact
            onOpenDetail={bindOpenDetail(onOpenStructuredDetail, payload)}
          />
        )
      }
      const salvaged = salvageStructuredEnvelope(part.text)
      if (salvaged) {
        const salvagedPayload: StructuredPayload = { kind: 'envelope', envelope: salvaged }
        return (
          <StructuredEnvelopeResult
            key={index}
            envelope={salvaged}
            compact
            onOpenDetail={bindOpenDetail(onOpenStructuredDetail, salvagedPayload)}
          />
        )
      }
      return (
        <Markdown
          key={index}
          text={part.text}
          resolvePaths={resolvePaths}
          onOpenFile={onOpenFile}
        />
      )
    }
    if (part.type === 'image') return <p key={index}>{t('message.image')}</p>
    return <p key={index}>{part.name}</p>
  })
})

interface TurnActivityGroupProps {
  readonly steps: readonly TurnActivityStep[]
  readonly view: SessionView
  readonly isRunning: boolean
  readonly awaiting: ReadonlySet<string>
  readonly liveReasoning?: string | undefined
  readonly thinkingPlaceholder?: boolean | undefined
  readonly resolvePaths?:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
  /** 主对话流用紧凑委派卡代替 `delegate` 工具行；子 Agent 面板仍显示完整工具时间线。 */
  readonly compactDelegation?: boolean | undefined
  readonly activeDelegationRunId?: string | undefined
  /** 收起时是否仍把步骤 DOM 挂上（仅会话内查找命中该轮或独立单测需要；常规滚动不挂载）。 */
  readonly mountCollapsed?: boolean | undefined
}

/** 上一步只有叙述、下一步工具仍在跑时，轮次进行中应保持思考区展开。 */
function planningNarrationBeforeActiveTools(
  steps: readonly TurnActivityStep[],
  view: SessionView,
): boolean {
  for (let i = 0; i < steps.length - 1; i++) {
    const step = steps[i]!
    const narrates = (step.text?.trim() ?? '') !== '' || (step.reasoning?.trim() ?? '') !== ''
    if (!narrates || (step.toolCalls?.length ?? 0) > 0) continue
    const next = steps[i + 1]
    const nextCalls = next?.toolCalls ?? []
    if (next === undefined || nextCalls.length === 0) continue
    if (
      nextCalls.some((call) => {
        const status = view.tools[call.id]?.status
        return status === 'requested' || status === 'running'
      })
    ) {
      return true
    }
  }
  return false
}

function stepHasFoldedActivity(step: TurnActivityStep): boolean {
  return (
    (step.toolCalls?.length ?? 0) > 0 ||
    (step.text?.trim() ?? '') !== '' ||
    (step.reasoning?.trim() ?? '') !== ''
  )
}

function stripHandoffToolCalls(
  steps: readonly TurnActivityStep[],
  compact: boolean,
): readonly TurnActivityStep[] {
  if (!compact) return steps
  return steps
    .map((step) => ({
      ...step,
      toolCalls: step.toolCalls?.filter((call) => !isDelegateTool(call.name)),
    }))
    .filter(stepHasFoldedActivity)
}

/** 活动组：同一轮里连续的思考与工具调用，默认折叠。 */
export const TurnActivityGroup = memo(function TurnActivityGroup({
  steps,
  view,
  isRunning,
  awaiting,
  liveReasoning,
  thinkingPlaceholder = false,
  resolvePaths,
  onOpenFile,
  onOpenRun,
  compactDelegation = false,
  activeDelegationRunId,
  mountCollapsed = false,
}: TurnActivityGroupProps) {
  const { t } = useTranslation('session')
  const agents = useSessionStore((s) => s.agents) ?? []
  const delegateCalls = useMemo(
    () =>
      compactDelegation
        ? steps.flatMap((step) => step.toolCalls?.filter((call) => isDelegateTool(call.name)) ?? [])
        : [],
    [compactDelegation, steps],
  )
  const foldedSteps = useMemo(
    () => stripHandoffToolCalls(steps, compactDelegation),
    [compactDelegation, steps],
  )
  const calls = useMemo(() => foldedSteps.flatMap((step) => step.toolCalls ?? []), [foldedSteps])

  const headline = useMemo<ActivityHeadline>(
    () => latestActivityHeadline({ calls, tools: view.tools, isRunning, t }),
    [calls, view.tools, isRunning, t],
  )

  const mergedThinkingText = useMemo(
    () =>
      [
        ...foldedSteps.flatMap((step) => [step.reasoning ?? '', step.text ?? '']),
        liveReasoning ?? '',
      ]
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .join('\n\n'),
    [foldedSteps, liveReasoning],
  )

  const userToggled = useRef(false)
  const hadLiveThinking = useRef(false)
  useEffect(() => {
    if (!isRunning) hadLiveThinking.current = false
  }, [isRunning])
  useEffect(() => {
    if ((liveReasoning?.trim() ?? '') !== '') hadLiveThinking.current = true
  }, [liveReasoning])
  const narrationBeforeTools = planningNarrationBeforeActiveTools(foldedSteps, view)
  /** 进行中的思考流结束后，工具执行阶段仍保持展开，直到本轮结束。 */
  const expandedWhileActive =
    isRunning &&
    ((liveReasoning?.trim() ?? '') !== '' ||
      (hadLiveThinking.current && mergedThinkingText !== '') ||
      narrationBeforeTools)
  const [open, setOpen] = useState(expandedWhileActive)
  useEffect(() => {
    if (userToggled.current) return
    setOpen(expandedWhileActive)
  }, [expandedWhileActive])
  const showFoldedActivity =
    foldedSteps.some(stepHasFoldedActivity) ||
    (liveReasoning !== undefined && liveReasoning.trim() !== '') ||
    thinkingPlaceholder
  const shouldRenderBody = open || mountCollapsed
  const hasTools = calls.length > 0
  const reasoningStreaming = isRunning && (liveReasoning?.trim() ?? '') !== ''
  const thinkingOnly =
    !hasTools &&
    delegateCalls.length === 0 &&
    foldedSteps.every((step) => (step.toolCalls?.length ?? 0) === 0)

  if (
    !hasTools &&
    delegateCalls.length === 0 &&
    (thinkingOnly || foldedSteps.length === 0) &&
    mergedThinkingText !== ''
  ) {
    return (
      <Reasoning
        text={mergedThinkingText}
        mountCollapsed={mountCollapsed}
        expandedWhileActive={isRunning}
        streaming={reasoningStreaming}
      />
    )
  }

  const renderBody = () => (
    <>
      {foldedSteps.map((step) => (
        <Fragment key={step.key}>
          {step.reasoning !== undefined && step.reasoning.trim() !== '' && (
            <Reasoning
              text={step.reasoning}
              mountCollapsed={mountCollapsed}
              expandedWhileActive={isRunning}
            />
          )}
          {step.text !== undefined && step.text.trim() !== '' && (
            <ThinkingBody>
              <Markdown text={step.text} resolvePaths={resolvePaths} onOpenFile={onOpenFile} />
            </ThinkingBody>
          )}
          {step.toolCalls && step.toolCalls.length > 0 && (
            <ToolTimeline>
              {step.toolCalls.map((call) => (
                <ToolStep
                  key={call.id}
                  name={call.name}
                  input={call.input}
                  tool={view.tools[call.id]}
                  live={view.liveToolOutput[call.id]}
                  awaitingApproval={awaiting.has(call.id)}
                  onOpenFile={onOpenFile}
                  view={view}
                  onOpenRun={onOpenRun}
                  agents={agents}
                />
              ))}
            </ToolTimeline>
          )}
        </Fragment>
      ))}
      {liveReasoning !== undefined && liveReasoning.trim() !== '' && (
        <Reasoning
          text={liveReasoning}
          mountCollapsed={mountCollapsed}
          expandedWhileActive={isRunning}
          streaming={reasoningStreaming}
        />
      )}
      {thinkingPlaceholder && (liveReasoning === undefined || liveReasoning.trim() === '') && (
        <p className="ml-[25px] flex items-center gap-1.5 text-note text-muted">
          <Shimmer>{t('run.thinking')}</Shimmer>
        </p>
      )}
    </>
  )

  return (
    <>
      {delegateCalls.map((call) => {
        const tool = view.tools[call.id]
        const output = tool?.output
          ?.flatMap((part) => (part.type === 'text' ? [part.text] : []))
          .join('\n')
        const childRunId = resolveDelegateOpenRunId(view, call.input, output)
        return (
          <CompactDelegationCard
            key={call.id}
            view={view}
            toolCall={call}
            tool={tool}
            agents={agents}
            sidebarActive={
              childRunId !== undefined &&
              activeDelegationRunId !== undefined &&
              childRunId === activeDelegationRunId
            }
            onOpenRun={onOpenRun}
          />
        )
      })}
      {showFoldedActivity ? (
        <Collapsible
          open={open}
          onOpenChange={(next) => {
            userToggled.current = true
            setOpen(next)
          }}
          className="my-2 max-w-full"
        >
          <CollapsibleTrigger data-activity-group className={ACTIVITY_TRIGGER_CLASS}>
            <ActivityGroupHeaderContent
              headline={headline}
              open={open}
              shimmer={headline.tone === 'running'}
            />
          </CollapsibleTrigger>
          {mountCollapsed ? (
            <CollapsibleContent forceMount aria-hidden={!open} className={cn(!open && 'hidden')}>
              <div className="flex flex-col pt-0.5 pb-1">{renderBody()}</div>
            </CollapsibleContent>
          ) : (
            <CollapsibleContent>
              {shouldRenderBody && <div className="flex flex-col pt-0.5 pb-1">{renderBody()}</div>}
            </CollapsibleContent>
          )}
        </Collapsible>
      ) : null}
    </>
  )
}, propsEqualExceptLive)

/** 助手消息 / 活动组末尾的收尾内容（未完成条、本轮变更、轮次操作、计划/审查/流水线卡片、恢复标记）。 */
export function AssistantTurnTail({
  view,
  messageId,
  turnId,
  incomplete,
  isRootRun,
  footer,
  plans,
  reviewLoops,
  pipelines,
  restores,
  turnNumber,
  turnCount,
  onOpenPlan,
  onOpenChanges,
  onOpenFile,
  onOpenStructuredDetail,
  onOpenRun,
  readOnly,
}: {
  readonly view: SessionView
  readonly messageId: string
  readonly turnId: string | undefined
  readonly incomplete: boolean
  readonly isRootRun: boolean
  readonly footer: TurnFooter | undefined
  readonly plans: readonly PlanView[]
  readonly reviewLoops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly restores: readonly RestoreView[] | undefined
  readonly turnNumber: number | undefined
  readonly turnCount: number
  readonly onOpenPlan: (planId: string) => void
  readonly onOpenChanges?: ((changeSetId?: string) => void) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
  readonly readOnly: boolean
}) {
  const { t } = useTranslation('session')
  return (
    <>
      {incomplete && (
        <div className="mt-2 flex items-center gap-2 rounded-item bg-sunk px-2.5 py-1.5 text-note text-muted">
          <CirclePause aria-hidden className="size-3.5 shrink-0" />
          <span>{t('message.incomplete')}</span>
        </div>
      )}
      {footer && turnId !== undefined && (
        <TurnChanges
          sessionId={view.sessionId}
          turnId={turnId}
          {...(onOpenChanges === undefined ? {} : { onOpen: () => onOpenChanges() })}
          {...(onOpenFile === undefined ? {} : { onOpenFile: (path: string) => onOpenFile(path) })}
        />
      )}
      {footer && (
        <TurnActions text={footer.text}>
          {!readOnly && isRootRun && turnId !== undefined && (
            <>
              <RegenerateButton
                view={view}
                messageId={messageId}
                turnNumber={turnNumber}
                turnCount={turnCount}
              />
              <UndoTurnButton view={view} turnId={turnId} />
            </>
          )}
        </TurnActions>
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
      {restores && <RestoreMarks view={view} restores={restores} />}
    </>
  )
}

export function CompactionMark({ summary }: { readonly summary: string }) {
  const { t } = useTranslation('session')
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3 text-note text-faint">
        <span aria-hidden className="h-px flex-1 bg-hair" />
        <button
          type="button"
          className="shrink-0 hover:text-muted"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {t('chat.compacted')}
          <span className="sr-only">
            {open ? t('chat.compacted.hide') : t('chat.compacted.show')}
          </span>
        </button>
        <span aria-hidden className="h-px flex-1 bg-hair" />
      </div>
      {open && (
        <p className="whitespace-pre-wrap rounded-card bg-sunk px-3.5 py-2.5 text-note text-muted">
          {summary}
        </p>
      )}
    </div>
  )
}

export function AgentSwitchDivider({
  name,
  version,
}: {
  readonly name: string
  readonly version: number | undefined
}) {
  const { t } = useTranslation('session')
  return (
    <div className="flex items-center gap-3 text-note text-faint">
      <span aria-hidden className="h-px flex-1 bg-hair" />
      <span className="shrink-0">
        {version === undefined
          ? t('chat.agentSwitchedDraft', { name })
          : t('chat.agentSwitched', { name, version })}
      </span>
      <span aria-hidden className="h-px flex-1 bg-hair" />
    </div>
  )
}

export function TeamSwitchDivider({
  name,
  version,
}: {
  readonly name: string
  readonly version: number
}) {
  const { t } = useTranslation('session')
  return (
    <div className="flex items-center gap-3 text-note text-faint">
      <span aria-hidden className="h-px flex-1 bg-hair" />
      <span className="shrink-0">{t('chat.teamSwitched', { name, version })}</span>
      <span aria-hidden className="h-px flex-1 bg-hair" />
    </div>
  )
}

export function OmissionNote() {
  const { t } = useTranslation('session')
  return <p className="text-note text-faint">{t('chat.toolOutputOmitted')}</p>
}

export function StreamMarks({
  compacted,
  omitted,
  summary,
}: {
  readonly compacted: boolean
  readonly omitted: boolean
  readonly summary?: string | undefined
}) {
  if (!compacted && !omitted) return null
  return (
    <div className="mb-3.5 flex w-full flex-col gap-2 self-stretch">
      {compacted && summary !== undefined && <CompactionMark summary={summary} />}
      {omitted && <OmissionNote />}
    </div>
  )
}

/** 流式结构化 JSON：完整则可解析成卡片；未闭合则显示摘要窥探或生成中占位。 */
function StreamingStructuredMessage({ text }: { readonly text: string }) {
  const { t } = useTranslation('session')
  const payload = parseStructuredPayload(text)
  if (payload) {
    return (
      <div data-testid="streaming-structured-ready">
        <StructuredPayloadInline text={text} />
      </div>
    )
  }
  const peeked = streamingStructuredSummary(text)
  return (
    <div
      className="my-2 rounded-card bg-raise p-3 shadow-1"
      data-testid="streaming-structured-placeholder"
      aria-busy="true"
    >
      {peeked !== undefined && peeked !== '' ? (
        <div className="overflow-x-auto text-ui text-fg2 [&_p]:my-1">
          <Markdown text={peeked} codeWrap />
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-note text-muted">
          <Shimmer>{t('review.streamingStructured')}</Shimmer>
        </p>
      )}
      <span aria-hidden className="stream-caret mt-1 inline-block" />
    </div>
  )
}

export function LiveMessage({
  live,
  view,
  messages = [],
  continued,
  entering,
  resolvePaths,
  onOpenFile,
}: {
  readonly live: LiveMessageView
  readonly view: SessionView | undefined
  readonly messages?: readonly MessageView[] | undefined
  readonly continued: boolean
  readonly entering: boolean
  readonly resolvePaths?:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((s) => s.agents) ?? []
  const run = view?.runs[live.runId]
  const { summary: agentSummary, displayName: agentDisplayName } = resolveAgentDisplay(
    run,
    agents,
    i18n.language,
    t,
  )
  const showAgentBadge = !continued && agentDisplayName !== undefined
  const liveText =
    view === undefined ? live.text : liveAssistantParts(live, messages, view).answerText
  if (liveText === '') return null
  return (
    <div
      aria-busy="true"
      className={cn(continued ? '-mt-3.5 text-fg' : 'text-fg', entering && 'animate-message-in')}
      data-stream-item=""
    >
      <strong className="sr-only">{t('message.assistant')}</strong>
      {showAgentBadge && agentDisplayName !== undefined && (
        <AgentBadgeHeader summary={agentSummary} displayName={agentDisplayName} />
      )}
      {looksLikeStructuredJson(liveText) ? (
        <StreamingStructuredMessage text={liveText} />
      ) : (
        <div className="stream-caret-anchor">
          <Markdown
            text={liveText}
            resolvePaths={resolvePaths}
            onOpenFile={onOpenFile}
            debounceMs={300}
            streaming
          />
          <span aria-hidden className="stream-caret" />
        </div>
      )}
    </div>
  )
}
