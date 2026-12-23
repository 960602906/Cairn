import type {
  EventEnvelope,
  PersistedEvent,
  PlanDocument,
  TaskItemStatus,
  TokenUsage,
} from '@cairn/protocol'
import type {
  GoalView,
  MessageMeta,
  MessageView,
  PlanStepView,
  PlanView,
  RunView,
  SessionView,
  TaskItemView,
  TaskListView,
  ToolCallView,
  TurnStatus,
  TurnView,
} from './types.js'

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 }

export function openGoal(view: SessionView): GoalView | undefined {
  return view.openGoalId === undefined ? undefined : view.goals[view.openGoalId]
}

/**
 * 目标 `active`、最后一轮已完成、该轮还没有判定、会话没有活动运行。
 * 界面据此显示“判定中”；主进程的状态机不依赖它。

/** 更新一个尚未结束的工具调用。 */
export function updateTool(
  view: SessionView,
  toolCallId: string,
  fn: (tool: ToolCallView) => ToolCallView,
): SessionView | undefined {
  const tool = view.tools[toolCallId]
  if (!tool || (tool.status !== 'requested' && tool.status !== 'running')) return undefined
  const next = fn(tool)
  return next === tool ? undefined : { ...view, tools: { ...view.tools, [toolCallId]: next } }
}

export function stepsFrom(
  content: PlanDocument,
  previous: readonly PlanStepView[],
): PlanStepView[] {
  return content.steps.map((step) => {
    const prior = previous.find((item) => item.id === step.id)
    return {
      id: step.id,
      title: step.title,
      status: prior?.status ?? 'pending',
      ...(prior?.note ? { note: prior.note } : {}),
    }
  })
}

export function proposePlan(
  view: SessionView,
  event: EventEnvelope<'plan.proposed'>,
): SessionView | undefined {
  if (view.plans.some((plan) => plan.planId === event.payload.planId)) return undefined
  const plan: PlanView = {
    planId: event.payload.planId,
    content: event.payload.content,
    steps: stepsFrom(event.payload.content, []),
    status: 'proposed',
    seq: event.seq,
    runId: event.runId,
    ...(event.turnId ? { turnId: event.turnId } : {}),
  }
  return { ...view, plans: [...view.plans, plan] }
}

export function applyStepProgress<
  T extends { readonly status: TaskItemStatus; readonly note?: string },
>(items: readonly T[], index: number, status: TaskItemStatus, rawNote: string | undefined): T[] {
  const note = rawNote?.trim()
  return items.map((entry, i) => {
    if (i === index) {
      return {
        ...entry,
        status,
        ...(note ? { note } : entry.note ? { note: entry.note } : {}),
      }
    }
    // 同一列表同时最多保留一个 in_progress；切到新项时把遗留的进行中收回到 pending。
    if (status === 'in_progress' && entry.status === 'in_progress') {
      return { ...entry, status: 'pending' as const }
    }
    return entry
  })
}

export function resolveTaskList(
  view: SessionView,
  listId: string,
  update: (list: TaskListView) => TaskListView | undefined,
): SessionView | undefined {
  const index = view.taskLists.findIndex((list) => list.listId === listId)
  if (index < 0) return undefined
  const next = update(view.taskLists[index]!)
  if (!next || next === view.taskLists[index]) return undefined
  const taskLists = view.taskLists.slice()
  taskLists[index] = next
  return { ...view, taskLists }
}

/** 整体修订：保留同 id 的进度与说明，移除的消失，新 id 从 `pending` 起。 */
export function revisedItemViews(
  previous: readonly TaskItemView[],
  items: readonly { readonly itemId: string; readonly title: string }[],
): TaskItemView[] {
  return items.map((item) => {
    const prior = previous.find((entry) => entry.itemId === item.itemId)
    return {
      itemId: item.itemId,
      title: item.title,
      status: prior?.status ?? 'pending',
      ...(prior?.note ? { note: prior.note } : {}),
    }
  })
}

export function resolvePlan(
  view: SessionView,
  planId: string,
  update: (plan: PlanView) => PlanView | undefined,
): SessionView | undefined {
  const index = view.plans.findIndex((plan) => plan.planId === planId)
  if (index < 0) return undefined
  const next = update(view.plans[index]!)
  if (!next || next === view.plans[index]) return undefined
  const plans = view.plans.slice()
  plans[index] = next
  return { ...view, plans }
}

export function newTurn(turnId: string, ts: number): TurnView {
  return {
    turnId,
    status: 'running',
    startedAt: ts,
    endedAt: undefined,
    stepCount: 0,
    step: undefined,
    durationMs: undefined,
    abortReason: undefined,
    error: undefined,
    retryable: undefined,
    limitReached: undefined,
    retry: undefined,
  }
}

export function updateRun(
  view: SessionView,
  runId: string,
  fn: (run: RunView) => RunView | undefined,
): SessionView | undefined {
  const run = view.runs[runId]
  if (!run) return undefined
  const next = fn(run)
  return next && { ...view, runs: { ...view.runs, [runId]: next } }
}

/** 只更新事件 `turnId` 所指的当前轮次。 */
export function updateTurn(
  view: SessionView,
  event: PersistedEvent,
  fn: (turn: TurnView) => TurnView | undefined,
): SessionView | undefined {
  return updateRun(view, event.runId, (run) => {
    if (!run.turn || run.turn.turnId !== event.turnId) return undefined
    const turn = fn(run.turn)
    return turn && { ...run, turn }
  })
}

export function endTurn(
  view: SessionView,
  event: PersistedEvent,
  patch: Partial<TurnView> & { status: Exclude<TurnStatus, 'running'> },
): SessionView | undefined {
  return updateTurn(view, event, (turn) =>
    turn.status === 'running'
      ? { ...turn, ...patch, retry: undefined, endedAt: event.ts, endSeq: event.seq }
      : undefined,
  )
}

export function meta(event: PersistedEvent, messageId: string, turnId = event.turnId): MessageMeta {
  return { messageId, runId: event.runId, turnId, seq: event.seq, ts: event.ts }
}

/** 主进程先落库的用户消息没有 turnId；轮次开始后把同运行最近的一条补上，供定位使用。 */
export function attachPendingUserMessage(
  view: SessionView,
  runId: string,
  turnId: string,
): SessionView {
  for (let index = view.messages.length - 1; index >= 0; index -= 1) {
    const message = view.messages[index]!
    if (message.role !== 'user' || message.runId !== runId || message.turnId !== undefined) {
      continue
    }
    return {
      ...view,
      messages: view.messages.with(index, { ...message, turnId }),
    }
  }
  return view
}

/** 新消息追加到末尾；同一 messageId 已存在时原位替换（保持显示顺序）。 */
export function upsertMessage(view: SessionView, message: MessageView): SessionView {
  const index = view.messages.findIndex((m) => m.messageId === message.messageId)
  const messages = index === -1 ? [...view.messages, message] : view.messages.with(index, message)
  return { ...view, messages }
}

/** 投影最多保留的目标数；超出的只淘汰最早结束的目标。 */
const GOAL_VIEW_LIMIT = 20

/** 由目标表与顺序重算派生 id，并裁掉过期的已结束目标。 */
export function syncGoals(
  goals: Readonly<Record<string, GoalView>>,
  order: readonly string[],
): Pick<SessionView, 'goals' | 'goalOrder' | 'latestGoalId' | 'openGoalId'> {
  const goalOrder = order.filter((goalId) => goals[goalId] !== undefined)
  while (goalOrder.length > GOAL_VIEW_LIMIT) {
    const index = goalOrder.findIndex((goalId) => goals[goalId]?.status === 'ended')
    if (index < 0) break
    goalOrder.splice(index, 1)
  }
  const kept: Record<string, GoalView> = {}
  let latestGoalId: string | undefined
  let openGoalId: string | undefined
  for (const goalId of goalOrder) {
    const goal = goals[goalId]
    if (goal === undefined) continue
    kept[goalId] = goal
    latestGoalId = goalId
    if (goal.status !== 'ended') openGoalId = goalId
  }
  return { goals: kept, goalOrder, latestGoalId, openGoalId }
}

export function addGoal(view: SessionView, goal: GoalView): SessionView {
  return {
    ...view,
    ...syncGoals({ ...view.goals, [goal.goalId]: goal }, [...view.goalOrder, goal.goalId]),
  }
}

export function updateGoal(
  view: SessionView,
  goalId: string,
  fn: (goal: GoalView) => GoalView | undefined,
): SessionView | undefined {
  const goal = view.goals[goalId]
  if (goal === undefined) return undefined
  const next = fn(goal)
  if (next === undefined) return undefined
  return { ...view, ...syncGoals({ ...view.goals, [goalId]: next }, view.goalOrder) }
}

/**
 * 目标的第一个用户输入决定目标代表哪段对话（ADR-0047）。自动续轮不锚定；
 * 重新生成首条消息后投影清空了字段，紧随其后的重发会重新锚定（即使目标已暂停）。
 */
export function anchorGoalMessage(
  view: SessionView,
  seq: number,
  origin: 'user' | 'goal' | 'plan' | undefined,
): SessionView {
  if (origin === 'goal' || origin === 'plan') return view
  const goal = openGoal(view)
  if (goal === undefined || goal.initialMessageSeq !== undefined) return view
  return (
    updateGoal(view, goal.goalId, (current) =>
      current.initialMessageSeq === undefined ? { ...current, initialMessageSeq: seq } : undefined,
    ) ?? view
  )
}

/** 根运行开始的轮次计入目标预算；暂停期间与子运行的轮次不计数。 */
export function trackGoalTurn(
  view: SessionView,
  event: EventEnvelope<'turn.started'>,
): SessionView | undefined {
  if (event.parentRunId !== undefined || event.turnId === undefined) return undefined
  const goal = openGoal(view)
  if (goal === undefined || goal.status !== 'active' || goal.turnIds.includes(event.turnId)) {
    return undefined
  }
  const turnId = event.turnId
  return updateGoal(view, goal.goalId, (current) =>
    current.status === 'active' && !current.turnIds.includes(turnId)
      ? { ...current, turnIds: [...current.turnIds, turnId] }
      : undefined,
  )
}

export function subtractUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const sum: { -readonly [K in keyof TokenUsage]: TokenUsage[K] } = {
    inputTokens: Math.max(0, a.inputTokens - b.inputTokens),
    outputTokens: Math.max(0, a.outputTokens - b.outputTokens),
  }
  if (a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined) {
    sum.cacheReadTokens = Math.max(0, (a.cacheReadTokens ?? 0) - (b.cacheReadTokens ?? 0))
  }
  if (a.reasoningTokens !== undefined || b.reasoningTokens !== undefined) {
    sum.reasoningTokens = Math.max(0, (a.reasoningTokens ?? 0) - (b.reasoningTokens ?? 0))
  }
  return sum
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const sum: { -readonly [K in keyof TokenUsage]: TokenUsage[K] } = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  }
  if (a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined) {
    sum.cacheReadTokens = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0)
  }
  if (a.reasoningTokens !== undefined || b.reasoningTokens !== undefined) {
    sum.reasoningTokens = (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0)
  }
  return sum
}
