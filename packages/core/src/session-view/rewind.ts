import type { EventEnvelope, GoalPauseReason, TokenUsage } from '@cairn/protocol'
import { isActiveRunState } from '../run-state.js'
import { subtractUsage, syncGoals } from './shared.js'
import type { GoalStatus, GoalView, RunView, SessionView } from './types.js'

/**
 * 回退对目标的影响（ADR-0047）：
 * - 目标创建于回退区间，或编辑到目标首条消息：目标从投影移除。
 * - 已结束的目标不因回退复活；结束卡挂载的轮次被回退时清空挂载点。
 * - 其余目标按 `seq` 过滤生命周期事件后重放，重算活动时长与暂停原因；回退区间内的判定与
 *   轮次一并过滤，首条消息被回退时清空锚点。
 * - 保留下来的目标若仍 `active`，由主进程在回退的同一同步段写 `paused(rewind)`。
 */
export function rewindGoals(
  view: SessionView,
  event: EventEnvelope<'conversation.rewound'>,
  removedTurns: ReadonlySet<string>,
): Pick<SessionView, 'goals' | 'goalOrder' | 'latestGoalId' | 'openGoalId'> {
  const { fromSeq } = event.payload
  const goals: Record<string, GoalView> = {}
  const goalOrder: string[] = []
  for (const goalId of view.goalOrder) {
    const goal = view.goals[goalId]
    if (goal === undefined || goal.seq >= fromSeq) continue
    if (
      event.payload.reason === 'edit' &&
      goal.initialMessageSeq !== undefined &&
      goal.initialMessageSeq >= fromSeq
    ) {
      continue
    }
    goals[goalId] = rewindGoal(goal, fromSeq, removedTurns)
    goalOrder.push(goalId)
  }
  return syncGoals(goals, goalOrder)
}

export function rewindGoal(
  goal: GoalView,
  fromSeq: number,
  removedTurns: ReadonlySet<string>,
): GoalView {
  const lifecycle = goal.lifecycle.filter((entry) => entry.seq < fromSeq)
  const conditionUpdates = goal.conditionUpdates.filter((entry) => entry.seq < fromSeq)
  const condition = conditionUpdates.at(-1)?.condition ?? goal.condition
  const turnIds = goal.turnIds.filter((turnId) => !removedTurns.has(turnId))
  const evaluations = goal.evaluations.filter((evaluation) => evaluation.seq < fromSeq)
  const initialMessageSeq =
    goal.initialMessageSeq !== undefined && goal.initialMessageSeq < fromSeq
      ? goal.initialMessageSeq
      : undefined
  const endedTurnId =
    goal.endedTurnId !== undefined && !removedTurns.has(goal.endedTurnId)
      ? goal.endedTurnId
      : undefined

  if (goal.status === 'ended') {
    // 结束不因回退撤销；即使 goal.ended 落在回退区间，也保留在生命周期里。
    const ended = goal.lifecycle.findLast((entry) => entry.kind === 'ended')
    return {
      ...goal,
      condition,
      conditionUpdates,
      lifecycle:
        ended === undefined || lifecycle.includes(ended) ? lifecycle : [...lifecycle, ended],
      turnIds,
      evaluations,
      initialMessageSeq,
      endedTurnId,
    }
  }

  let status: GoalStatus = 'active'
  let activeMs = 0
  let activeSince: number | undefined = goal.createdAt
  let pauseReason: GoalPauseReason | undefined
  let pauseDetail: string | undefined
  for (const entry of lifecycle) {
    if (entry.kind === 'paused' && status === 'active') {
      activeMs += Math.max(0, entry.at - (activeSince ?? entry.at))
      activeSince = undefined
      status = 'paused'
      pauseReason = entry.reason as GoalPauseReason | undefined
      pauseDetail = entry.detail
    } else if (entry.kind === 'resumed' && status === 'paused') {
      status = 'active'
      activeSince = entry.at
      pauseReason = undefined
      pauseDetail = undefined
    }
  }
  return {
    ...goal,
    condition,
    conditionUpdates,
    status,
    activeMs,
    activeSince,
    pauseReason,
    pauseDetail,
    lifecycle,
    turnIds,
    evaluations,
    initialMessageSeq,
    endedTurnId,
  }
}

/**
 * 回退对话（`conversation.rewound`，编辑重发 / 重新生成）：丢掉 `fromSeq` 及之后在投影里的结果。
 *
 * - 消息、检查点、恢复、计划、待办、审查循环、流水线与用量按 seq 过滤；轮次相关的条目按
 *   `turnId` 兜底。被回退的一轮在运行上的 `turn` 一并清掉，新的输入重新开一轮。
 * - 回退点之后创建的运行（含子运行）移除；保留下来的运行如果仍停在运行中，回到 `idle`。
 * - 进行中的消息与工具输出只在运行中才有意义，回退时只保留未受影响的那些。
 * - 工作区文件与检查点日志本身不受影响；这里只改变对话投影。
 */
export function rewindView(
  view: SessionView,
  event: EventEnvelope<'conversation.rewound'>,
): SessionView {
  const { fromSeq } = event.payload
  const removedMessages = view.messages.filter((message) => message.seq >= fromSeq)
  const removedTurns = new Set(
    removedMessages.flatMap((message) => (message.turnId === undefined ? [] : [message.turnId])),
  )
  // 运行按创建 seq 判断：回退点之前创建的是同一段对话，保留下来重新开始一轮；回退点之后
  // （含子运行）才移除。不能用“消息被回退”来判断——根运行同时承载被回退与保留的轮次。
  const messageRuns = new Set(removedMessages.map((message) => message.runId))
  const removedRuns = new Set<string>()
  const beforeSeq = <T extends { readonly seq: number }>(items: readonly T[]): readonly T[] =>
    items.filter((item) => item.seq < fromSeq)
  const keep = <T>(items: readonly T[], removed: (item: T) => boolean): readonly T[] =>
    items.filter((item) => !removed(item))

  const runOrder = view.runOrder.filter((runId) => {
    const run = view.runs[runId]
    if (run === undefined) return false
    const removed =
      run.seq !== undefined
        ? run.seq >= fromSeq
        : run.parentRunId !== undefined &&
          (messageRuns.has(runId) || messageRuns.has(run.parentRunId))
    if (removed) removedRuns.add(runId)
    return !removed
  })
  const runs: Record<string, RunView> = {}
  for (const runId of runOrder) {
    const run = view.runs[runId]!
    const turn = run.turn !== undefined && removedTurns.has(run.turn.turnId) ? undefined : run.turn
    const state = isActiveRunState(run.state) ? 'idle' : run.state
    runs[runId] = turn === run.turn && state === run.state ? run : { ...run, turn, state }
  }

  const messages = keep(view.messages, (message) => message.seq >= fromSeq)
  const tools = Object.fromEntries(
    Object.entries(view.tools).filter(([, tool]) =>
      tool.turnId === undefined ? tool.requestedAt < event.ts : !removedTurns.has(tool.turnId),
    ),
  )
  const live = Object.fromEntries(
    Object.entries(view.live).filter(([, message]) =>
      message.turnId === undefined
        ? message.startedAt < event.ts
        : !removedTurns.has(message.turnId),
    ),
  )
  const liveToolOutput = Object.fromEntries(
    Object.entries(view.liveToolOutput).filter(([toolCallId]) => tools[toolCallId] !== undefined),
  )

  const usageByTurn: Record<string, TokenUsage> = {}
  let usage = view.usage
  for (const [turnId, value] of Object.entries(view.usageByTurn)) {
    if (removedTurns.has(turnId)) usage = subtractUsage(usage, value)
    else usageByTurn[turnId] = value
  }

  const plans = keep(beforeSeq(view.plans), (plan) => isRemovedTurn(plan.turnId, removedTurns))
  const taskLists = keep(beforeSeq(view.taskLists), (list) =>
    isRemovedTurn(list.turnId, removedTurns),
  )
  const reviewLoops = keep(beforeSeq(view.reviewLoops), (loop) =>
    isRemovedTurn(loop.turnId, removedTurns),
  )
  const pipelineRuns = keep(beforeSeq(view.pipelineRuns), (pipeline) =>
    isRemovedTurn(pipeline.turnId, removedTurns),
  )
  const delegations = keep(
    view.delegations,
    (delegation) =>
      removedRuns.has(delegation.childRunId) ||
      removedRuns.has(delegation.parentRunId) ||
      (delegation.turnId === undefined
        ? delegation.createdAt >= event.ts
        : removedTurns.has(delegation.turnId)),
  )
  const memoryProposals = keep(
    view.memoryProposals,
    (proposal) => removedRuns.has(proposal.runId) || proposal.createdAt >= event.ts,
  )

  // 最近一轮的 AGENTS.md 标记属于被回退的那一轮；下一次输入会重新读取。
  const {
    agentsMd: _agentsMd,
    compaction: _compaction,
    toolOutputOmitted: _omitted,
    teamChanges: _teamChanges,
    ...rest
  } = view
  return {
    ...rest,
    ...rewindGoals(view, event, removedTurns),
    runs,
    runOrder,
    messages,
    tools,
    live,
    liveToolOutput,
    usage,
    usageByTurn,
    checkpoints: beforeSeq(view.checkpoints),
    restores: beforeSeq(view.restores),
    plans,
    taskLists,
    delegations,
    memoryProposals,
    reviewLoops,
    pipelineRuns,
    crash: undefined,
    ...(view.compaction !== undefined && view.compaction.seq < fromSeq
      ? { compaction: view.compaction }
      : {}),
    ...(view.toolOutputOmitted !== undefined && view.toolOutputOmitted.seq < fromSeq
      ? { toolOutputOmitted: view.toolOutputOmitted }
      : {}),
    ...(view.teamChanges !== undefined && view.teamChanges.some((change) => change.seq < fromSeq)
      ? { teamChanges: view.teamChanges.filter((change) => change.seq < fromSeq) }
      : {}),
  }
}

export function isRemovedTurn(turnId: string | undefined, removed: ReadonlySet<string>): boolean {
  return turnId !== undefined && removed.has(turnId)
}
