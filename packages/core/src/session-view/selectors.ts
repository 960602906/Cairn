import type { RunState, SessionStatus, TokenUsage } from '@cairn/protocol'
import { taskListIdForPlan, RunStates, SessionStatuses } from '@cairn/protocol/runtime'
import { isActiveRunState } from '../run-state.js'
import { ZERO_USAGE, addUsage, openGoal } from './shared.js'
import type {
  GoalView,
  PlanView,
  RunView,
  SessionView,
  TaskItemView,
  TaskListView,
} from './types.js'

export { openGoal } from './shared.js'

function latestProposedPlan(plans: readonly PlanView[]): PlanView | undefined {
  for (let index = plans.length - 1; index >= 0; index -= 1) {
    const plan = plans[index]
    if (plan?.status === 'proposed') return plan
  }
  return undefined
}

/** 最近一份还在等用户决定的计划；没有时返回 undefined。 */
export function proposedPlan(view: SessionView): PlanView | undefined {
  return latestProposedPlan(view.plans)
}

/**
 * 消息流里只保留仍需用户看见的计划卡片：已被新一轮待审计划取代的旧稿（含重规划后的
 * rejected）不再单独占一行，避免中途插入反馈后出现两张计划卡。
 */
export function plansForMessageStream(plans: readonly PlanView[]): readonly PlanView[] {
  const latestProposedIndex = plans.findLastIndex((plan) => plan.status === 'proposed')
  return plans.filter((plan, index) => {
    if (plan.status === 'proposed') return index === latestProposedIndex
    if (plan.status === 'rejected' && latestProposedIndex > index) return false
    return true
  })
}

/** 计划侧栏当前应展示的计划：选中项若已被重规划取代则跟到最新的待审计划。 */
export function resolvePlanPanelPlan(
  plans: readonly PlanView[],
  selectedPlanId: string | undefined,
): PlanView | undefined {
  if (plans.length === 0) return undefined
  const pending = latestProposedPlan(plans)
  const selected =
    selectedPlanId === undefined ? undefined : plans.find((plan) => plan.planId === selectedPlanId)
  if (selected?.status === 'rejected' && pending !== undefined) return pending
  if (selected !== undefined) return selected
  return pending ?? plans.at(-1)
}

/** 最近一份已批准的计划。后面又提出或放弃的计划不会把它盖掉。 */
export function activeExecutionPlan(view: SessionView): PlanView | undefined {
  for (let index = view.plans.length - 1; index >= 0; index -= 1) {
    const plan = view.plans[index]
    if (plan?.status === 'approved') return plan
  }
  return undefined
}

/** 未关闭的待办列表，按创建顺序。 */
export function activeTaskLists(view: SessionView): readonly TaskListView[] {
  return view.taskLists.filter((list) => !list.closed)
}

/** 计划关联的执行列表；旧会话没有时返回 undefined，调用方回退到 `plan.steps`。 */
export function taskListForPlan(view: SessionView, planId: string): TaskListView | undefined {
  return (view.taskLists ?? []).find((list) => list.source === 'plan' && list.planId === planId)
}

/** 列表里是否还有没做完的项。 */
export function taskListInProgress(list: TaskListView): boolean {
  return list.items.some((item) => item.status === 'pending' || item.status === 'in_progress')
}

/** 计划卡片显示的步骤：有关联列表时用列表项，否则用计划快照（旧会话）。 */
export function planProgressSteps(view: SessionView, plan: PlanView): readonly TaskItemView[] {
  const list = taskListForPlan(view, plan.planId)
  return list
    ? list.items
    : plan.steps.map((step) => ({
        itemId: step.id,
        title: step.title,
        status: step.status,
        ...(step.note ? { note: step.note } : {}),
      }))
}

/** 旧会话没有列表事件：按计划快照合成一份，让进度卡与侧栏继续工作。 */
function synthesizedPlanList(plan: PlanView): TaskListView {
  return {
    listId: taskListIdForPlan(plan.planId),
    title: plan.content.goal,
    source: 'plan',
    planId: plan.planId,
    items: plan.steps.map((step) => ({
      itemId: step.id,
      title: step.title,
      status: step.status,
      ...(step.note ? { note: step.note } : {}),
    })),
    closed: false,
    seq: plan.seq,
    runId: plan.runId,
    ...(plan.turnId ? { turnId: plan.turnId } : {}),
  }
}

/**
 * 浮动进度卡显示的列表：执行中的计划优先（旧会话用合成列表），
 * 否则最近一个仍有未完成项的临时列表；都完成时不显示。
 */
export function progressTaskList(view: SessionView): TaskListView | undefined {
  const plan = activeExecutionPlan(view)
  if (plan) {
    const list = taskListForPlan(view, plan.planId) ?? synthesizedPlanList(plan)
    if (!list.closed && taskListInProgress(list)) return list
  }
  for (let index = view.taskLists.length - 1; index >= 0; index -= 1) {
    const list = view.taskLists[index]!
    if (list.source === 'ad_hoc' && !list.closed && taskListInProgress(list)) return list
  }
  return undefined
}

/**
 * 聊天列用于驱动进度卡与列表显隐的会话状态（与 `ChatPanel` 一致）：
 * 等待 `turn.started` 期间视为运行中；有提问时视为等待输入。
 */
export function chatSessionStatus(input: {
  readonly awaitingTurn?: boolean
  readonly viewStatus?: SessionStatus
  readonly summaryStatus?: SessionStatus
  readonly pendingQuestions?: number
}): SessionStatus {
  const viewStatus = input.viewStatus
  if (input.awaitingTurn) {
    if ((input.pendingQuestions ?? 0) > 0) return SessionStatuses.WAITING_INPUT
    if (viewStatus === SessionStatuses.WAITING_APPROVAL) return SessionStatuses.WAITING_APPROVAL
    return 'running'
  }
  return viewStatus ?? input.summaryStatus ?? 'idle'
}

const LIVE_TASK_LIST_STATUSES = new Set<SessionStatus>([
  'running',
  SessionStatuses.WAITING_APPROVAL,
  SessionStatuses.WAITING_INPUT,
])

/**
 * 仅在 Agent 轮次实际执行期间显示的进度列表；会话空闲、中断或失败后不留下过期的「执行中」卡片。
 */
export function liveProgressTaskList(
  view: SessionView,
  options: {
    readonly awaitingTurn?: boolean
    readonly summaryStatus?: SessionStatus
    readonly pendingQuestions?: number
  } = {},
): TaskListView | undefined {
  const status = chatSessionStatus({
    ...(options.awaitingTurn ? { awaitingTurn: true } : {}),
    viewStatus: sessionStatus(view),
    ...(options.summaryStatus !== undefined ? { summaryStatus: options.summaryStatus } : {}),
    ...(options.pendingQuestions !== undefined
      ? { pendingQuestions: options.pendingQuestions }
      : {}),
  })
  if (!LIVE_TASK_LIST_STATUSES.has(status)) return undefined
  return progressTaskList(view)
}

export function isAwaitingGoalEvaluation(view: SessionView): boolean {
  const goal = openGoal(view)
  if (!goal || goal.status !== 'active') return false
  const turnId = goal.turnIds.at(-1)
  if (turnId === undefined) return false
  const run = rootRun(view)
  if (run === undefined || isActiveRunState(run.state)) return false
  if (run.turn?.turnId !== turnId || run.turn.status !== 'completed') return false
  return !goal.evaluations.some((evaluation) => evaluation.turnId === turnId)
}

export function goalUsage(view: SessionView, goal: GoalView): TokenUsage {
  const turns = goal.turnIds.reduce(
    (total, turnId) => addUsage(total, view.usageByTurn[turnId] ?? ZERO_USAGE),
    ZERO_USAGE,
  )
  const goalTurns = new Set(goal.turnIds)
  const delegated = new Set(
    view.delegations
      .filter((item) => item.turnId !== undefined && goalTurns.has(item.turnId))
      .map((item) => item.childRunId),
  )
  let grew = delegated.size > 0
  while (grew) {
    grew = false
    for (const item of view.delegations) {
      if (!delegated.has(item.childRunId) && delegated.has(item.parentRunId)) {
        delegated.add(item.childRunId)
        grew = true
      }
    }
  }
  return view.delegations.reduce(
    (total, item) =>
      delegated.has(item.childRunId) && item.completed?.usage !== undefined
        ? addUsage(total, item.completed.usage)
        : total,
    turns,
  )
}

/** 最近创建的顶层运行（无 `parentRunId`）；会话的状态与输入都以它为准。 */
export function rootRun(view: SessionView): RunView | undefined {
  return view.runOrder
    .map((id) => view.runs[id])
    .findLast((run) => run !== undefined && run.parentRunId === undefined)
}

/**
 * 会话列表状态的轻量版本（P1-4）：只用归档、崩溃与最近顶层运行的状态，
 * 不需要重放完整事件流构造 `SessionView`。`sessionStatus` 复用它。
 */
export function sessionHeadStatus(input: {
  readonly archived: boolean
  readonly crash: boolean
  readonly rootState: RunState | undefined
}): SessionStatus {
  if (input.archived) return 'archived'
  if (input.crash) return 'crashed'
  switch (input.rootState) {
    case 'thinking':
    case 'tooling':
    case RunStates.AWAITING_CHILDREN:
    case 'aborting':
      return 'running'
    case RunStates.AWAITING_APPROVAL:
      return SessionStatuses.WAITING_APPROVAL
    case 'failed':
      return 'failed'
    case 'interrupted':
      return 'interrupted'
    default:
      return 'idle'
  }
}

/**
 * 会话在列表中显示的状态（`SessionStatus`）。
 * 以最近创建的顶层运行（`rootRun`）为准；归档与崩溃优先。
 *
 * 轮次开始与结束时运行状态比轮次状态晚一条事件（`turn.started` 先于
 * `run.state.changed(→thinking)`，`run.state.changed(→completed)` 先于 `turn.completed`）。
 * 这段间隔里按「有进行中的轮次就是运行中」显示，避免状态栏与会话列表闪回「空闲」。
 */
export function sessionStatus(view: SessionView): SessionStatus {
  const root = rootRun(view)
  const status = sessionHeadStatus({
    archived: view.archived,
    crash: view.crash !== undefined,
    rootState: root?.state,
  })
  return status === 'idle' && root?.turn?.status === 'running' ? 'running' : status
}
