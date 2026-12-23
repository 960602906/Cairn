import type { EventEnvelope, PersistedEvent } from '@cairn/protocol'
import { isPersistedEvent } from '@cairn/protocol/runtime'
import { applyLive, dropFinishedLive, dropFinishedToolOutput } from './session-view/live.js'
import { reduceConversation } from './session-view/reducers/conversation.js'
import { reduceWorkflow } from './session-view/reducers/workflow.js'
import { ZERO_USAGE } from './session-view/shared.js'
import type { SessionView } from './session-view/types.js'

export * from './session-view/live.js'
export * from './session-view/selectors.js'
export * from './session-view/snapshot.js'
export * from './session-view/types.js'

export function createSessionView(sessionId: string): SessionView {
  return {
    sessionId,
    lastSeq: 0,
    info: undefined,
    archived: false,
    crash: undefined,
    runs: {},
    runOrder: [],
    messages: [],
    live: {},
    tools: {},
    liveToolOutput: {},
    usage: ZERO_USAGE,
    usageByTurn: {},
    contextTokens: undefined,
    turnEndSeqs: {},
    checkpoints: [],
    restores: [],
    plans: [],
    taskLists: [],
    goals: {},
    goalOrder: [],
    latestGoalId: undefined,
    openGoalId: undefined,
    delegations: [],
    memoryProposals: [],
    reviewLoops: [],
    pipelineRuns: [],
  }
}

/** 依次归约一组事件。 */
export function reduceSessionEvents(
  view: SessionView,
  events: Iterable<EventEnvelope>,
): SessionView {
  let next = view
  for (const event of events) next = reduceSession(next, event)
  return next
}

/** 归约一条事件；被忽略的事件返回原对象。 */
export function reduceSession(view: SessionView, event: EventEnvelope): SessionView {
  if (event.sessionId !== view.sessionId) return view
  if (event.seq <= view.lastSeq) return view
  if (!isPersistedEvent(event)) return applyLive(view, event) ?? view
  const advanced: SessionView = { ...view, lastSeq: event.seq }
  const next = apply(advanced, event) ?? advanced
  return dropFinishedToolOutput(dropFinishedLive(next, event), event)
}

/** 返回 `undefined` 表示事件内容被忽略（只推进 lastSeq）。 */
function apply(view: SessionView, event: PersistedEvent): SessionView | undefined {
  return reduceConversation(view, event) ?? reduceWorkflow(view, event)
}
