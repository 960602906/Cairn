import {
  extractThinkContent,
  hasThinkTag,
  type AssistantMessageView,
  type LiveMessageView,
  type MessageView,
  type SessionView,
} from '@cairn/core'
import { agentExposesModelTools } from './agent-tool-exposure.js'
import { textOf, shouldShowProseOutside } from './model.js'
import { looksLikeStructuredJson } from '../StructuredReviewResult.js'
import {
  userTurnFirstStreamProsePrefersThinking,
  userTurnMayLeadToToolSteps,
  userTurnOrdinaryBodyReplyTurn,
  userTurnStreamsBodyByUserConstraint,
} from './user-turn-signals.js'

const assistantsInTurnRun = (
  messages: readonly MessageView[],
  turnId: string | undefined,
  runId: string,
): readonly AssistantMessageView[] =>
  messages.filter(
    (message): message is AssistantMessageView =>
      message.role === 'assistant' && message.turnId === turnId && message.runId === runId,
  )

function turnHasCompletedToolRound(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === runId &&
      tool.turnId === turnId &&
      (tool.status === 'completed' || tool.status === 'failed' || tool.status === 'cancelled'),
  )
}

function turnHasOpenToolWork(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === runId &&
      tool.turnId === turnId &&
      (tool.status === 'requested' || tool.status === 'running'),
  )
}

function turnHasToolRequestOnTurn(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  return Object.values(view.tools).some((tool) => tool.runId === runId && tool.turnId === turnId)
}

function turnHadToolRequestBeforeLive(view: SessionView, live: LiveMessageView): boolean {
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === live.runId && tool.turnId === live.turnId && tool.requestedAt < live.startedAt,
  )
}

function completedToolRoundBeforeLive(
  view: SessionView,
  messages: readonly MessageView[],
  live: LiveMessageView,
): { readonly completed: boolean; readonly lastPrior: AssistantMessageView | undefined } {
  const turnId = live.turnId
  const runId = live.runId
  const priorAssistants = assistantsInTurnRun(messages, turnId, runId).filter(
    (message) => message.messageId !== live.messageId,
  )
  const lastPrior = priorAssistants.at(-1)
  const completed =
    priorAssistants.length > 0 &&
    turnHasCompletedToolRound(view, turnId, runId) &&
    !turnHasOpenToolWork(view, turnId, runId)
  return { completed, lastPrior }
}

/** 当前 step.started 是否晚于同轮上一条已完成助手消息的 ts。 */
/** @internal Exported for branch coverage in unit tests. */
export function liveOnStepAfterPriorAssistantMessage(
  view: SessionView,
  live: LiveMessageView,
  prior: AssistantMessageView,
): boolean {
  const turn = view.runs[live.runId]?.turn
  if (turn?.status !== 'running' || turn.turnId !== live.turnId) return false
  const step = turn.step
  if (step?.status !== 'running') return false
  return step.startedAt > prior.ts
}

/** 流式消息是否在同轮上一条已完成助手消息之后开始（运行时序：step.started，再 assistant 完成，再 live delta）。 */
function liveFollowsPriorAssistantMessage(
  live: LiveMessageView,
  prior: AssistantMessageView,
): boolean {
  return live.startedAt > prior.ts
}

/** 工具回合已收拢后，当前轮是否已进入下一步（step.started 在最后一次 tool 完成之后）。 */
/** @internal Exported for branch coverage in unit tests. */
export function liveOnStepAfterCompletedToolRound(
  view: SessionView,
  live: LiveMessageView,
): boolean {
  const turn = view.runs[live.runId]?.turn
  if (turn?.status !== 'running' || turn.turnId !== live.turnId) return false
  if (!turnHasCompletedToolRound(view, live.turnId, live.runId)) return false
  if (turnHasOpenToolWork(view, live.turnId, live.runId)) return false
  const step = turn.step
  if (step?.status !== 'running') return false
  const toolBoundary = Math.max(
    0,
    ...Object.values(view.tools)
      .filter(
        (tool) =>
          tool.runId === live.runId &&
          tool.turnId === live.turnId &&
          (tool.status === 'completed' || tool.status === 'failed' || tool.status === 'cancelled'),
      )
      .map((tool) => tool.requestedAt),
  )
  if (toolBoundary === 0) return false
  return step.startedAt > toolBoundary
}

/** 仅 prose 的助手步完成后，是否已进入下一步（step.started 在最后一条助手消息之后）。 */
function liveOnStepAfterAssistantMessage(
  turn: NonNullable<SessionView['runs'][string]['turn']>,
  lastPrior: AssistantMessageView,
): boolean {
  const step = turn.step
  if (step?.status !== 'running') return false
  return step.startedAt > lastPrior.ts
}

/** 上一轮 prose+工具收拢后、本条流式 prose 是否应留在思考区（仍有未收拢工具，或下一步尚未开始）。 */
function livePostProseToolsStreamPrefersThinking(
  view: SessionView,
  live: LiveMessageView,
): boolean {
  const turnId = live.turnId
  const runId = live.runId
  if (turnHasOpenToolWork(view, turnId, runId)) return true
  return !liveOnStepAfterCompletedToolRound(view, live)
}

function lastCompletedToolRequestBoundary(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): number {
  return Math.max(
    0,
    ...Object.values(view.tools)
      .filter(
        (tool) =>
          tool.runId === runId &&
          tool.turnId === turnId &&
          (tool.status === 'completed' || tool.status === 'failed' || tool.status === 'cancelled'),
      )
      .map((tool) => tool.requestedAt),
  )
}

/** 末次已收拢工具之后是否出现过仅 prose 的助手步（不含 live 本身）。 */
/** @internal Exported for branch coverage in unit tests. */
export function turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
  view: SessionView,
  messages: readonly MessageView[],
  turnId: string | undefined,
  runId: string,
): boolean {
  const boundary = lastCompletedToolRequestBoundary(view, turnId, runId)
  if (boundary === 0) return false
  return assistantsInTurnRun(messages, turnId, runId).some((message) => {
    if (message.toolCalls.length > 0) return false
    if (textOf(message.content).trim() === '') return false
    return message.ts > boundary
  })
}

/** 末次已收拢工具之后是否又安排了工具（含 requested/running）。 */
/** @internal Exported for branch coverage in unit tests. */
export function turnHasToolActivityAfterLastCompletedToolBoundary(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  const boundary = lastCompletedToolRequestBoundary(view, turnId, runId)
  if (boundary === 0) return false
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === runId &&
      tool.turnId === turnId &&
      tool.requestedAt > boundary &&
      (tool.status === 'requested' || tool.status === 'running'),
  )
}

/**
 * 流式阶段是否额外走正文通道（与 classify 并用）。普通说明类键入经 live 通道进正文；
 * 工具回合后的最终结论在 classify 已判 answer 时不必重复提升。
 */
export function liveStreamingShowsAnswerChannel(
  messages: readonly MessageView[],
  live: LiveMessageView,
  view: SessionView,
): boolean {
  const turnId = live.turnId
  const run = view.runs[live.runId]

  const priorAssistants = assistantsInTurnRun(messages, turnId, live.runId).filter(
    (message) => message.messageId !== live.messageId,
  )
  if (priorAssistants.length === 0) {
    if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return true
    if (!agentExposesModelTools(view, live.runId)) return true
    return userTurnOrdinaryBodyReplyTurn(messages, turnId, run, messages, live.runId)
  }

  const { completed, lastPrior } = completedToolRoundBeforeLive(view, messages, live)
  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) {
    return completed && lastPrior !== undefined
  }
  if (!agentExposesModelTools(view, live.runId)) return true
  if (!completed || lastPrior === undefined) return false
  const hadAssistantToolStep = priorAssistants.some((message) => message.toolCalls.length > 0)
  if (!hadAssistantToolStep) return false

  const priorProse = textOf(lastPrior.content).trim()
  if (priorProse === '' && lastPrior.toolCalls.length > 0) {
    if (userTurnOrdinaryBodyReplyTurn(messages, turnId, run, messages, live.runId)) return false
    if (!userTurnMayLeadToToolSteps(messages, turnId, run, messages, live.runId)) return true
    if (!liveOnStepAfterCompletedToolRound(view, live)) return false
    if (
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(view, messages, turnId, live.runId)
    ) {
      return true
    }
    return false
  }
  if (userTurnOrdinaryBodyReplyTurn(messages, turnId, run, messages, live.runId)) return false
  if (!userTurnMayLeadToToolSteps(messages, turnId, run, messages, live.runId)) return true
  return false
}

/**
 * 流式助手正文应进思考区还是主正文。与 {@link shouldShowProseOutside} 一致，并在轮次进行中
 * 把会随后续工具/助手步骤收拢的中途 prose 提前归入思考区（不依赖文案语言）。
 */
export function classifyStreamingAssistantProse(
  messages: readonly MessageView[],
  live: LiveMessageView,
  view: SessionView,
  prose: string,
): 'answer' | 'thinking' {
  const trimmed = prose.trim()
  if (trimmed === '') return 'thinking'

  const turnId = live.turnId
  const runId = live.runId
  const run = view.runs[runId]
  const turn = run?.turn
  const turnRunning = turn?.status === 'running' && turn.turnId === turnId
  const agentTools = agentExposesModelTools(view, runId)

  const hypothetical: AssistantMessageView = {
    role: 'assistant',
    messageId: live.messageId,
    runId,
    turnId,
    seq: Number.MAX_SAFE_INTEGER,
    ts: 0,
    content: [{ type: 'text', text: prose }],
    toolCalls: [],
    model: run?.model ?? { providerId: '', modelId: '' },
    incomplete: false,
    reasoning: undefined,
  }
  const all = [...messages, hypothetical]
  const index = all.length - 1
  const showOutside = shouldShowProseOutside(all, index)
  if (!showOutside) return 'thinking'
  if (!turnRunning) return 'answer'

  if (!agentTools) return 'answer'
  if (turnHasOpenToolWork(view, turnId, runId)) return 'thinking'

  const priorAssistants = assistantsInTurnRun(messages, turnId, runId).filter(
    (message) => message.messageId !== live.messageId,
  )

  if (priorAssistants.length > 0) {
    const lastPrior = priorAssistants[priorAssistants.length - 1]!
    if (
      !turnHasCompletedToolRound(view, turnId, runId) &&
      !turnHasOpenToolWork(view, turnId, runId)
    ) {
      const priorProse = textOf(lastPrior.content).trim()
      if (lastPrior.toolCalls.length === 0 && priorProse !== '') {
        if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
        if (!liveFollowsPriorAssistantMessage(live, lastPrior)) return 'thinking'
        if (liveOnStepAfterPriorAssistantMessage(view, live, lastPrior)) return 'answer'
        return 'thinking'
      }
      return 'thinking'
    }
    if (
      turnHasCompletedToolRound(view, turnId, runId) &&
      !turnHasOpenToolWork(view, turnId, runId)
    ) {
      const priorProse = textOf(lastPrior.content).trim()
      const priorTools = lastPrior.toolCalls.length > 0
      if (priorTools && priorProse !== '') {
        if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
        if (livePostProseToolsStreamPrefersThinking(view, live)) return 'thinking'
        if (!liveOnStepAfterCompletedToolRound(view, live)) return 'thinking'
        if (
          turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(view, messages, turnId, runId)
        ) {
          return 'answer'
        }
        if (userTurnOrdinaryBodyReplyTurn(messages, turnId, run, messages, runId)) return 'answer'
        return 'thinking'
      }
      if (priorTools && priorProse === '') {
        if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
        if (!liveOnStepAfterCompletedToolRound(view, live)) return 'thinking'
        if (
          turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(view, messages, turnId, runId)
        ) {
          return 'answer'
        }
        if (userTurnOrdinaryBodyReplyTurn(messages, turnId, run, messages, runId)) return 'answer'
        if (userTurnMayLeadToToolSteps(messages, turnId, run, messages, runId)) return 'thinking'
        return 'answer'
      }
      if (!priorTools && priorProse !== '') {
        if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
        if (
          turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(view, messages, turnId, runId)
        ) {
          return 'answer'
        }
        if (!liveFollowsPriorAssistantMessage(live, lastPrior)) return 'thinking'
        if (liveOnStepAfterPriorAssistantMessage(view, live, lastPrior)) return 'answer'
        return 'thinking'
      }
    } else if (
      lastPrior.toolCalls.length === 0 &&
      textOf(lastPrior.content).trim() !== '' &&
      liveOnStepAfterAssistantMessage(turn, lastPrior)
    ) {
      return 'answer'
    }
    return 'thinking'
  }

  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
  if (userTurnFirstStreamProsePrefersThinking(messages, turnId, run, messages, runId)) {
    return 'thinking'
  }
  if (turnHadToolRequestBeforeLive(view, live)) return 'thinking'
  if (turnHasToolRequestOnTurn(view, turnId, runId)) return 'thinking'
  return 'answer'
}

function stripContentOverlappingReasoning(
  reasoning: string,
  content: string,
): { readonly answerText: string; readonly reasoningText: string } {
  const reasoningText = reasoning.trim()
  const trimmed = content.trim()
  if (reasoningText === '') return { answerText: content, reasoningText: '' }
  if (trimmed === '') return { answerText: '', reasoningText }
  if (trimmed === reasoningText) return { answerText: '', reasoningText }
  if (trimmed.startsWith(reasoningText)) {
    const tail = trimmed.slice(reasoningText.length).trimStart()
    return { answerText: tail, reasoningText }
  }
  return { answerText: content, reasoningText }
}

export function liveAssistantParts(
  live: LiveMessageView,
  messages: readonly MessageView[] = [],
  view?: SessionView,
): {
  readonly answerText: string
  readonly reasoningText: string
} {
  const parsed =
    live.text !== '' && hasThinkTag(live.text) ? extractThinkContent(live.text) : undefined
  let answerText = parsed ? parsed.text : live.text
  const reasoningParts = [live.reasoning, parsed?.reasoning ?? ''].filter(
    (part) => part.trim() !== '',
  )
  let parallelAnswerChannel = false
  if (live.reasoning.trim() !== '' && answerText.trim() !== '') {
    const stripped = stripContentOverlappingReasoning(live.reasoning, answerText)
    if (stripped.answerText === '') {
      answerText = ''
    } else if (stripped.answerText !== answerText.trim()) {
      answerText = stripped.answerText
    } else {
      parallelAnswerChannel = true
    }
  }
  if (
    view !== undefined &&
    answerText.trim() !== '' &&
    !looksLikeStructuredJson(answerText) &&
    !parallelAnswerChannel
  ) {
    const role = classifyStreamingAssistantProse(messages, live, view, answerText)
    const showInBody = role === 'answer' || liveStreamingShowsAnswerChannel(messages, live, view)
    if (!showInBody) {
      reasoningParts.push(answerText)
      answerText = ''
    }
  }
  const reasoningText = reasoningParts.join('\n\n')
  return { answerText, reasoningText }
}
