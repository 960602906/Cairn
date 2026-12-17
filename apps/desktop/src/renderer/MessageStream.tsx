/**
 * 消息流（M0-15c）：已完成的消息、进行中的消息与执行活动组。
 *
 * 纯归组逻辑、用户消息、助手消息/活动组与目标卡片分别拆在 `./message-stream/`；
 * 这里保留总装编排，并向外部及测试保持原有导出接口不变。
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import {
  goalUsage,
  plansForMessageStream,
  rootRun,
  type GoalView,
  type RestoreView,
  type SessionView,
  type TeamChangeView,
} from '@cairn/core'
import { isAgentDraftRef, type AgentSummary } from '@cairn/protocol'
import { restoresByMessage } from './Checkpoints.js'
import {
  approvalsAwaitingForStream,
  showMainSessionStreamChrome,
} from './message-stream/delegation-stream.js'
import { RunningIndicator } from './RunningIndicator.js'
import { outcomePresentation, runningActivityKey } from './status-presentation.js'
import type { StructuredPayload } from './StructuredReviewResult.js'
import { useSessionStore } from './store-context.js'
import { cn } from './ui/index.js'
import { localized } from './agents/model.js'
import { AgentSwitchDivider, TeamSwitchDivider } from './message-stream/AssistantMessageItem.js'
import { GoalEndedCard } from './message-stream/GoalCards.js'
import { useStableCallback } from './message-stream/hooks.js'
import { StreamTail } from './message-stream/StreamTail.js'
import { TurnOutcome } from './message-stream/TurnOutcome.js'
import { useStreamData } from './message-stream/use-stream-data.js'
import {
  afterLast,
  byTurn,
  continues,
  groupHasActiveTools,
  isLastOfRunTurn,
  isRootStreamLive,
  liveAssistantParts,
  markBetween,
  NO_FOOTERS,
  NONE,
  noopPlan,
  resolveAgentDisplay,
  scopeItemsByRun,
  turnFootersFor,
  turnItems,
  type RenderItem,
} from './message-stream/model.js'
import {
  EmptyStream,
  MemoActivityGroupItem,
  MemoMessage,
  turnOutcome,
} from './message-stream/StreamItem.js'
import {
  findTurnElement,
  findTurnStartElement,
  estimateUnitHeight,
  groupItemsByTurn,
  logStreamMode,
  mergeIndexes,
  shouldVirtualizeItems,
  shouldVirtualizeMessages,
  splitItems,
  turnIndex,
  turnUnitIndexes,
  unitHasCollapsedActivity,
  UNIT_OVERSCAN,
  type StreamUnit,
  type TurnScrollHandle,
} from './message-stream/virtualization.js'

export {
  groupMessages,
  propsEqualExceptLive,
  sameViewExceptLive,
  turnFooters,
  type RenderItem,
  type TurnActivityStep,
  type TurnFooter,
} from './message-stream/model.js'

const NO_RESTORES: ReadonlyMap<string, readonly RestoreView[]> = new Map()
const NO_RUNS: SessionView['runs'] = {}
const EMPTY_AGENTS: readonly AgentSummary[] = []
const NO_INDEXES: readonly number[] = []

export function MessageStream({
  view,
  onOpenPlan,
  onOpenChanges,
  sessionId,
  onContinue,
  onOpenFile,
  onOpenRun,
  onOpenGoal,
  onOpenStructuredDetail,
  delegationSidebarRunId,
  scopedRunId,
  readOnly = false,
  emptyTitle,
  emptyHint,
  scroller,
  turnScrollRef,
  findOpen = false,
}: {
  readonly view: SessionView | undefined
  readonly onOpenPlan?: ((planId: string) => void) | undefined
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
  /** 只读查看：隐藏编辑、删除、重新生成、撤销与继续。 */
  readonly readOnly?: boolean | undefined
  /** 空会话时的标题与说明；不传时使用主对话的空状态文案。 */
  readonly emptyTitle?: string | undefined
  readonly emptyHint?: string | undefined
  /** 对话滚动容器；长会话据此启用虚拟滚动，短会话可以继续不传。 */
  readonly scroller?: RefObject<HTMLElement | null> | undefined
  /** 注册轮次定位句柄（TurnRail / FindBar 跳到未渲染轮次）。 */
  readonly turnScrollRef?: RefObject<TurnScrollHandle | null> | undefined
  /** 会话内查找条打开时：短会话挂载折叠体供 DOM 搜索，长会话按命中轮次按需挂载。 */
  readonly findOpen?: boolean | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const openPlan = useStableCallback(onOpenPlan) ?? noopPlan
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
  const {
    viewMessages,
    viewRuns,
    viewRunOrder,
    messages,
    groupedItems,
    turns,
    turnStarts,
    live,
    enteringIds,
  } = useStreamData(view, scopedRunId)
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
    const firstLive = live.find((entry) => isRootStreamLive(entry, view.runs, view.delegations))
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

  // 整列渲染按轮次分组；超长会话按归组后的实际条目数启用条目级虚拟滚动。
  // 末尾固定放一个实时/卡片单元。
  const virtualized = scroller !== undefined && shouldVirtualizeItems(groupedItems)
  const itemUnits = useMemo(
    () => (virtualized ? splitItems(groupedItems) : groupItemsByTurn(groupedItems)),
    [groupedItems, virtualized],
  )
  const units = useMemo<readonly StreamUnit[]>(
    () => [...itemUnits, { kind: 'tail', key: '__tail__', turnId: undefined }],
    [itemUnits],
  )
  const unitsByTurn = useMemo(() => turnUnitIndexes(units), [units])

  // 开发期渲染路径日志（测试态关闭）。
  useEffect(
    () => logStreamMode(virtualized, groupedItems.length),
    [virtualized, groupedItems.length],
  )
  /** 查找命中的轮次需要整轮渲染并挂载折叠活动组，才能在 DOM 里按序号取到对应的高亮位置。 */
  const [forcedTurn, setForcedTurn] = useState<string>()
  const dataIndexedFind = viewMessages !== undefined && shouldVirtualizeMessages(viewMessages)
  const defaultMountCollapsed = scroller === undefined || (findOpen && !dataIndexedFind)
  const mountCollapsedFor = (turnId: string | undefined): boolean =>
    defaultMountCollapsed || (turnId !== undefined && forcedTurn === turnId)
  const forcedIndexes =
    forcedTurn === undefined ? NO_INDEXES : (unitsByTurn.get(forcedTurn) ?? NO_INDEXES)
  const rangeExtractor = useCallback(
    (range: Range) => mergeIndexes(defaultRangeExtractor(range), forcedIndexes),
    [forcedIndexes],
  )
  const virtualizer = useVirtualizer({
    count: units.length,
    getScrollElement: () => scroller?.current ?? null,
    estimateSize: (index) => estimateUnitHeight(units[index]),
    getItemKey: (index) => units[index]!.key,
    overscan: UNIT_OVERSCAN,
    rangeExtractor,
    gap: 14,
    enabled: virtualized,
  })
  const indexByTurn = useMemo(() => turnIndex(units), [units])
  const navigation = useRef({ units, indexByTurn, virtualized, virtualizer, scroller })
  navigation.current = { units, indexByTurn, virtualized, virtualizer, scroller }
  const turnScroll = useMemo<TurnScrollHandle>(() => {
    /** 只滚动对话列自身：`scrollIntoView` 会顺带滚动所有可滚动祖先，可能把整页一起带上去。 */
    const scrollIntoContainer = (
      container: HTMLElement,
      target: HTMLElement,
      behavior: ScrollBehavior,
    ) => {
      const top =
        container.scrollTop +
        target.getBoundingClientRect().top -
        container.getBoundingClientRect().top
      container.scrollTo({ top, behavior })
    }
    const scrollToTurn = (turnId: string, behavior: ScrollBehavior = 'smooth') => {
      const state = navigation.current
      const container = state.scroller?.current
      // 虚拟滚动时同一轮拆成多个单元：只有该轮第一个单元才是落点。
      const target = state.virtualized
        ? findTurnStartElement(container, turnId)
        : findTurnElement(container, turnId)
      if (target !== undefined && container !== null && container !== undefined) {
        scrollIntoContainer(container, target, behavior)
        return
      }
      if (!state.virtualized) return
      const index = state.indexByTurn.get(turnId)
      if (index === undefined) return
      // 未渲染单元只有估算高度：先跳到估算位置，等目标渲染后再按真实位置校正。
      state.virtualizer.scrollToIndex(index, { align: 'start', behavior: 'auto' })
      const correct = () => {
        const nextContainer = state.scroller?.current
        const element = findTurnStartElement(nextContainer, turnId)
        if (nextContainer !== null && nextContainer !== undefined && element !== undefined) {
          scrollIntoContainer(nextContainer, element, 'auto')
        }
      }
      requestAnimationFrame(() => requestAnimationFrame(correct))
    }
    return {
      scrollToTurn,
      revealTurn(turnId) {
        const state = navigation.current
        setForcedTurn(turnId)
        const container = state.scroller?.current
        const target = state.virtualized
          ? findTurnStartElement(container, turnId)
          : findTurnElement(container, turnId)
        if (target === undefined) {
          scrollToTurn(turnId, 'auto')
        }
      },
      releaseTurn() {
        setForcedTurn(undefined)
      },
    }
  }, [])
  useLayoutEffect(() => {
    if (turnScrollRef === undefined) return
    turnScrollRef.current = turnScroll
    return () => {
      if (turnScrollRef.current === turnScroll) turnScrollRef.current = null
    }
  }, [turnScrollRef, turnScroll])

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
  const rootLive = live.filter((entry) => isRootStreamLive(entry, view.runs, view.delegations))
  const primaryLive = rootLive[0]
  const liveParts =
    primaryLive === undefined ? undefined : liveAssistantParts(primaryLive, messages, view)
  const liveThinkingFolded = liveParts !== undefined && liveParts.answerText.trim() === ''
  const tailMatchesLive =
    primaryLive !== undefined &&
    liveThinkingFolded &&
    primaryLive.turnId !== undefined &&
    tail?.kind === 'activity_group' &&
    tail.turnId === primaryLive.turnId &&
    tail.messages.at(-1)?.runId === primaryLive.runId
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

  /** 渲染一个分组条目（消息或活动组）。 */
  const renderItem = (item: RenderItem): ReactNode => {
    if (item.kind === 'message') {
      const message = item.message
      const previous = messages[item.index - 1]?.seq ?? 0
      const toolsFollow = item.toolsFollow === true
      const lastOfTurn = !toolsFollow && isLastOfRunTurn(messages, item.index)
      const teamChange = teamDividers.byMessage.get(message.messageId)
      const switchInfo = teamChange === undefined ? switchedRuns.get(message.messageId) : undefined
      return (
        <Fragment key={message.messageId}>
          {showSessionChrome && teamChange?.team !== undefined && (
            <div className="list-none">
              <TeamSwitchDivider
                name={localized(teamChange.team.name, i18n.language, teamChange.team.teamId)}
                version={teamChange.team.version}
              />
            </div>
          )}
          {showSessionChrome && switchInfo && (
            <div className="list-none">
              <AgentSwitchDivider name={switchInfo.name} version={switchInfo.version} />
            </div>
          )}
          <MemoMessage
            message={message}
            view={view}
            footer={toolsFollow ? undefined : footers.get(message.messageId)}
            plans={turnItems(plansByTurn, lastOfTurn, message.turnId)}
            reviewLoops={turnItems(loopsByTurn, lastOfTurn, message.turnId)}
            pipelines={turnItems(pipelinesByTurn, lastOfTurn, message.turnId)}
            continued={continues(messages[item.index - 1], message)}
            restores={toolsFollow ? undefined : restores.get(message.messageId)}
            compacted={showSessionChrome && markBetween(previous, message.seq, view.compaction)}
            omitted={
              showSessionChrome && markBetween(previous, message.seq, view.toolOutputOmitted)
            }
            entering={enteringIds.has(message.messageId)}
            onOpenPlan={openPlan}
            onOpenChanges={openChanges}
            resolvePaths={resolvePaths}
            onOpenFile={openFile}
            onOpenStructuredDetail={openStructuredDetail}
            canEdit={!readOnly && message.role === 'user' && turnStarts.has(message.messageId)}
            readOnly={readOnly}
            turnNumber={message.turnId === undefined ? undefined : turns.get(message.turnId)}
            turnCount={turns.size}
            toolsFollow={toolsFollow}
            leadingReasoning={item.leadingReasoning}
            mountCollapsed={mountCollapsedFor(message.turnId)}
          />
          {scopedRunId === undefined &&
            lastOfTurn &&
            message.turnId !== undefined &&
            (endedGoalsByTurn.get(message.turnId) ?? NONE).map((goal) => (
              <div key={`goal-${goal.goalId}`} className="list-none">
                <GoalEndedCard goal={goal} usage={goalUsage(view, goal)} onOpen={openGoal} />
              </div>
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
      item.afterProse || teamChange !== undefined ? undefined : switchedRuns.get(firstMsg.messageId)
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
      showSessionChrome && !item.afterProse && markBetween(previous, firstMsg.seq, view.compaction)
    const omitted =
      showSessionChrome &&
      !item.afterProse &&
      markBetween(previous, firstMsg.seq, view.toolOutputOmitted)

    return (
      <Fragment key={item.key}>
        {showSessionChrome && teamChange?.team !== undefined && !item.afterProse && (
          <div className="list-none">
            <TeamSwitchDivider
              name={localized(teamChange.team.name, i18n.language, teamChange.team.teamId)}
              version={teamChange.team.version}
            />
          </div>
        )}
        {showSessionChrome && switchInfo && (
          <div className="list-none">
            <AgentSwitchDivider name={switchInfo.name} version={switchInfo.version} />
          </div>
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
          continued={continued}
          restores={restores.get(lastMsg.messageId)}
          compacted={compacted}
          omitted={omitted}
          entering={entering}
          turnNumber={lastMsg.turnId === undefined ? undefined : turns.get(lastMsg.turnId)}
          turnCount={turns.size}
          onOpenPlan={openPlan}
          onOpenChanges={openChanges}
          onOpenFile={openFile}
          onOpenStructuredDetail={openStructuredDetail}
          onOpenRun={openRun}
          compactDelegation={compactDelegation}
          activeDelegationRunId={delegationSidebarRunId}
          readOnly={readOnly}
          mountCollapsed={mountCollapsedFor(lastMsg.turnId)}
        />
        {scopedRunId === undefined &&
          lastOfTurn &&
          lastMsg.turnId !== undefined &&
          (endedGoalsByTurn.get(lastMsg.turnId) ?? NONE).map((goal) => (
            <div key={`goal-${goal.goalId}`} className="list-none">
              <GoalEndedCard goal={goal} usage={goalUsage(view, goal)} onOpen={openGoal} />
            </div>
          ))}
      </Fragment>
    )
  }

  // 末尾单元：未锚定的计划/审查/流水线与实时输出。
  const tailPlans = viewPlans.filter((plan) => !anchored.has(plan.planId))
  const tailLoops = viewLoops.filter((loop) => !anchoredLoops.has(loop.reviewId))
  const tailPipelines = viewPipelines.filter(
    (pipeline) => !anchoredPipelines.has(pipeline.pipelineId),
  )
  const tailCompaction =
    showSessionChrome &&
    view.compaction !== undefined &&
    afterLast(messages.at(-1)?.seq ?? 0, view.compaction)
  const tailOmission =
    showSessionChrome &&
    view.toolOutputOmitted !== undefined &&
    afterLast(messages.at(-1)?.seq ?? 0, view.toolOutputOmitted)
  const tailTeamDivider = showSessionChrome ? liveTeamChange?.team : undefined
  const tailSwitch = showSessionChrome && liveTeamChange === undefined ? liveSwitch : undefined
  const tailLive = live.filter(
    (message) => liveAssistantParts(message, messages, view).answerText.trim() !== '',
  )
  const tailDetached = showSessionChrome && showDetachedThinkingGroup
  const hasTail =
    tailPlans.length > 0 ||
    tailLoops.length > 0 ||
    tailPipelines.length > 0 ||
    tailCompaction ||
    tailOmission ||
    tailTeamDivider !== undefined ||
    tailSwitch !== undefined ||
    tailDetached ||
    tailLive.length > 0

  const tailContent = (
    <StreamTail
      view={view}
      messages={messages}
      live={live}
      primaryLive={primaryLive}
      liveParts={liveParts}
      rootTurnId={rootTurnId}
      showSessionChrome={showSessionChrome}
      showDetachedThinkingGroup={showDetachedThinkingGroup}
      plans={viewPlans}
      loops={viewLoops}
      pipelines={viewPipelines}
      anchoredPlans={anchored}
      anchoredLoops={anchoredLoops}
      anchoredPipelines={anchoredPipelines}
      liveTeamChange={liveTeamChange}
      liveSwitch={liveSwitch}
      agents={agents}
      awaiting={awaitingApprovalSet}
      resolvePaths={resolvePaths}
      onOpenFile={openFile}
      onOpenRun={openRun}
      compactDelegation={compactDelegation}
      delegationSidebarRunId={delegationSidebarRunId}
      mountCollapsed={defaultMountCollapsed}
      onOpenPlan={openPlan}
      onOpenStructuredDetail={openStructuredDetail}
      enteringIds={enteringIds}
      t={t}
      i18n={i18n}
    />
  )
  const renderUnit = (unit: StreamUnit): ReactNode =>
    unit.kind === 'tail' ? tailContent : unit.items.map(renderItem)
  const plainCount = itemUnits.length + (hasTail ? 1 : 0)

  return (
    <>
      {messages.length === 0 && live.length === 0 && runningKey === undefined && (
        <EmptyStream title={emptyTitle} hint={emptyHint} />
      )}
      {virtualized ? (
        <ol
          aria-label={t('chat.messages')}
          style={{ height: virtualizer.getTotalSize(), position: 'relative' }}
        >
          {(() => {
            const rows = virtualizer.getVirtualItems()
            const rendered = new Set(rows.map((row) => row.index))
            return rows.map((row) => {
              const unit = units[row.index]!
              const turnId = unit.kind === 'items' ? unit.turnId : undefined
              const unmountedCollapsed =
                unit.kind === 'items' &&
                !mountCollapsedFor(turnId) &&
                unitHasCollapsedActivity(unit)
              const partial =
                unmountedCollapsed ||
                (turnId !== undefined &&
                  (unitsByTurn.get(turnId) ?? NO_INDEXES).some((index) => !rendered.has(index)))
              return (
                <li
                  key={row.key}
                  ref={virtualizer.measureElement}
                  data-index={row.index}
                  {...(turnId !== undefined
                    ? { 'data-stream-turn': turnId, 'data-turn': turnId }
                    : {})}
                  {...(unit.kind === 'items' && unit.turnStart ? { 'data-turn-start': '' } : {})}
                  {...(partial ? { 'data-turn-partial': '' } : {})}
                  aria-setsize={units.length}
                  aria-posinset={row.index + 1}
                  className="scroll-mt-4"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${row.start}px)`,
                  }}
                >
                  <div
                    className={cn(
                      'flex flex-col gap-3.5',
                      unit.kind === 'items' && unit.turnStart && row.index > 0 && 'pt-3.5',
                    )}
                  >
                    {renderUnit(unit)}
                  </div>
                </li>
              )
            })
          })()}
        </ol>
      ) : (
        <ol aria-label={t('chat.messages')} className="flex flex-col gap-7">
          {itemUnits.map((unit, index) => {
            const partial = !mountCollapsedFor(unit.turnId) && unitHasCollapsedActivity(unit)
            return (
              <li
                key={unit.key}
                {...(unit.turnId !== undefined
                  ? { 'data-stream-turn': unit.turnId, 'data-turn': unit.turnId }
                  : {})}
                {...(unit.turnStart ? { 'data-turn-start': '' } : {})}
                {...(partial ? { 'data-turn-partial': '' } : {})}
                aria-setsize={plainCount}
                aria-posinset={index + 1}
                className="scroll-mt-4"
              >
                <div className="flex flex-col gap-3.5">{renderUnit(unit)}</div>
              </li>
            )
          })}
          {hasTail && (
            <li
              key="__tail__"
              aria-setsize={plainCount}
              aria-posinset={plainCount}
              className="scroll-mt-4"
            >
              <div className="flex flex-col gap-3.5">{tailContent}</div>
            </li>
          )}
        </ol>
      )}
      {runningKey !== undefined && !tailIsLive && !thinkingCoveredByActivity && (
        <RunningIndicator text={t(runningKey)} />
      )}
      {outcome && outcomeStyle && (
        <TurnOutcome
          outcome={outcome}
          presentation={outcomeStyle}
          canContinue={canContinue}
          onContinue={onContinue}
          sendPrompt={sendPrompt}
        />
      )}
    </>
  )
}
