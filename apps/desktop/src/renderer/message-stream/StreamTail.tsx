/**
 * 消息流末尾的实时内容：未锚定的计划/审查/流水线卡片、压缩与省略标记、团队/Agent 切换、
 * 进行中的思考组和流式正文（M11-02 从 `MessageStream.tsx` 拆出）。
 */
import {
  planProgressSteps,
  type LiveMessageView,
  type MessageView,
  type PipelineView,
  type PlanView,
  type ReviewLoopView,
  type SessionView,
  type TeamChangeView,
} from '@cairn/core'
import type { TFunction } from '@cairn/i18n'
import type { I18nInstance } from '@cairn/i18n'
import type { AgentSummary } from '@cairn/protocol'
import { PipelineCard } from '../PipelineCard.js'
import { PlanSummaryCard } from '../PlanCard.js'
import { ReviewLoopCard } from '../ReviewLoopCard.js'
import { localized } from '../agents/model.js'
import type { StructuredPayload } from '../StructuredReviewResult.js'
import {
  AgentBadgeHeader,
  AgentSwitchDivider,
  CompactionMark,
  LiveMessage,
  OmissionNote,
  TeamSwitchDivider,
  TurnActivityGroup,
} from './AssistantMessageItem.js'
import { continues, liveAssistantParts, resolveAgentDisplay } from './model.js'

export interface StreamTailProps {
  readonly view: SessionView
  readonly messages: readonly MessageView[]
  readonly live: readonly LiveMessageView[]
  readonly primaryLive: LiveMessageView | undefined
  readonly liveParts: { readonly reasoningText: string } | undefined
  readonly rootTurnId: string | undefined
  readonly showSessionChrome: boolean
  readonly showDetachedThinkingGroup: boolean
  readonly plans: readonly PlanView[]
  readonly loops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly anchoredPlans: ReadonlySet<string>
  readonly anchoredLoops: ReadonlySet<string>
  readonly anchoredPipelines: ReadonlySet<string>
  readonly liveTeamChange: TeamChangeView | undefined
  readonly liveSwitch: { readonly name: string; readonly version: number | undefined } | undefined
  readonly agents: readonly AgentSummary[]
  readonly awaiting: ReadonlySet<string>
  readonly resolvePaths?:
    ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) | undefined
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
  readonly compactDelegation: boolean
  readonly delegationSidebarRunId: string | undefined
  readonly mountCollapsed?: boolean | undefined
  readonly onOpenPlan: (planId: string) => void
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly enteringIds: ReadonlySet<string>
  readonly t: TFunction
  readonly i18n: I18nInstance
}

export function StreamTail({
  view,
  messages,
  live,
  primaryLive,
  liveParts,
  rootTurnId,
  showSessionChrome,
  showDetachedThinkingGroup,
  plans,
  loops,
  pipelines,
  anchoredPlans,
  anchoredLoops,
  anchoredPipelines,
  liveTeamChange,
  liveSwitch,
  agents,
  awaiting,
  resolvePaths,
  onOpenFile,
  onOpenRun,
  compactDelegation,
  delegationSidebarRunId,
  mountCollapsed = false,
  onOpenPlan,
  onOpenStructuredDetail,
  enteringIds,
  t,
  i18n,
}: StreamTailProps) {
  const lastSeq = messages.at(-1)?.seq ?? 0
  const lastMessage = messages.at(-1)
  return (
    <>
      {plans
        .filter((plan) => !anchoredPlans.has(plan.planId))
        .map((plan) => (
          <div key={plan.planId} className="list-none">
            <PlanSummaryCard
              plan={plan}
              progressSteps={planProgressSteps(view, plan)}
              onOpen={onOpenPlan}
            />
          </div>
        ))}
      {loops
        .filter((loop) => !anchoredLoops.has(loop.reviewId))
        .map((loop) => (
          <div key={loop.reviewId} className="list-none">
            <ReviewLoopCard
              loop={loop}
              onOpenDetail={onOpenStructuredDetail}
              onOpenRun={onOpenRun}
            />
          </div>
        ))}
      {pipelines
        .filter((pipeline) => !anchoredPipelines.has(pipeline.pipelineId))
        .map((pipeline) => (
          <div key={pipeline.pipelineId} className="list-none">
            <PipelineCard
              pipeline={pipeline}
              onOpenDetail={onOpenStructuredDetail}
              onOpenRun={onOpenRun}
            />
          </div>
        ))}
      {showSessionChrome && view.compaction && view.compaction.seq > lastSeq && (
        <div className="list-none">
          <CompactionMark summary={view.compaction.summary} />
        </div>
      )}
      {showSessionChrome && view.toolOutputOmitted && view.toolOutputOmitted.seq > lastSeq && (
        <div className="list-none">
          <OmissionNote />
        </div>
      )}
      {showSessionChrome && liveTeamChange?.team !== undefined && (
        <div className="list-none">
          <TeamSwitchDivider
            name={localized(liveTeamChange.team.name, i18n.language, liveTeamChange.team.teamId)}
            version={liveTeamChange.team.version}
          />
        </div>
      )}
      {showSessionChrome && liveTeamChange === undefined && liveSwitch && (
        <div className="list-none">
          <AgentSwitchDivider name={liveSwitch.name} version={liveSwitch.version} />
        </div>
      )}
      {showSessionChrome &&
        showDetachedThinkingGroup &&
        (() => {
          const detachedLive = primaryLive
          const detachedRun = detachedLive === undefined ? undefined : view.runs[detachedLive.runId]
          const detachedContinued =
            detachedLive === undefined ? false : continues(lastMessage, detachedLive)
          const { summary: detachedAgentSummary, displayName: detachedAgentName } =
            detachedRun === undefined
              ? { summary: undefined, displayName: undefined }
              : resolveAgentDisplay(detachedRun, agents, i18n.language, t)
          return (
            <div className="list-none text-fg">
              {!detachedContinued && detachedAgentName !== undefined && (
                <AgentBadgeHeader summary={detachedAgentSummary} displayName={detachedAgentName} />
              )}
              <TurnActivityGroup
                key={detachedLive?.messageId ?? `thinking:${rootTurnId ?? 'live'}`}
                steps={[]}
                view={view}
                isRunning
                awaiting={awaiting}
                liveReasoning={liveParts?.reasoningText}
                thinkingPlaceholder={liveParts === undefined || liveParts.reasoningText === ''}
                resolvePaths={resolvePaths}
                onOpenFile={onOpenFile}
                onOpenRun={onOpenRun}
                compactDelegation={compactDelegation}
                activeDelegationRunId={delegationSidebarRunId}
                mountCollapsed={mountCollapsed}
              />
            </div>
          )
        })()}
      {live
        .filter((message) => liveAssistantParts(message, messages, view).answerText !== '')
        .map((message, index) => (
          <LiveMessage
            key={message.messageId}
            live={message}
            view={view}
            messages={messages}
            continued={index === 0 && continues(lastMessage, message)}
            entering={enteringIds.has(message.messageId)}
            resolvePaths={resolvePaths}
            onOpenFile={onOpenFile}
          />
        ))}
    </>
  )
}
