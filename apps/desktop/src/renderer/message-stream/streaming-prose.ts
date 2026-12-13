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
  userTurnMayLeadToToolSteps,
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

/** 工具回合已收拢后，当前轮是否已进入下一步（结构信号：step.started 在 tool 完成之后）。 */
function liveOnStepAfterCompletedToolRound(view: SessionView, live: LiveMessageView): boolean {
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
  return turn.stepCount >= 2 && step.startedAt > toolBoundary
}

function liveOnSummaryStepAfterTools(view: SessionView, live: LiveMessageView): boolean {
  if (liveOnStepAfterCompletedToolRound(view, live)) return true
  const turn = view.runs[live.runId]?.turn
  return (
    turn?.status === 'running' &&
    turn.turnId === live.turnId &&
    (turn.stepCount ?? 0) >= 2 &&
    turnHasCompletedToolRound(view, live.turnId, live.runId) &&
    !turnHasOpenToolWork(view, live.turnId, live.runId)
  )
}

/**
 * 流式阶段是否应把 content prose 走正文通道（可与 classify 的 thinking 并存：首条纯对话、
 * 工具链结束后的最终结论等在 classify 仍保守为 thinking 时先落正文）。
 */
export function liveStreamingShowsAnswerChannel(
  messages: readonly MessageView[],
  live: LiveMessageView,
  view: SessionView,
): boolean {
  const turnId = live.turnId
  const run = view.runs[live.runId]

  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return true
  if (!agentExposesModelTools(view, live.runId)) return true

  const priorAssistants = assistantsInTurnRun(messages, turnId, live.runId).filter(
    (message) => message.messageId !== live.messageId,
  )
  if (priorAssistants.length === 0) {
    return !userTurnMayLeadToToolSteps(messages, turnId, run, messages, live.runId)
  }

  const { completed, lastPrior } = completedToolRoundBeforeLive(view, messages, live)
  if (!completed || lastPrior === undefined || lastPrior.toolCalls.length === 0) return false

  const priorProse = textOf(lastPrior.content).trim()
  if (priorProse === '') {
    if (!userTurnMayLeadToToolSteps(messages, turnId, run, messages, live.runId)) return true
    if (liveOnSummaryStepAfterTools(view, live)) return true
    return false
  }
  if (liveOnSummaryStepAfterTools(view, live)) return true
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
  const turnRunning = run?.turn?.status === 'running' && run.turn.turnId === turnId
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

  if (turnHasOpenToolWork(view, turnId, runId)) return 'thinking'

  const priorAssistants = assistantsInTurnRun(messages, turnId, runId).filter(
    (message) => message.messageId !== live.messageId,
  )

  if (priorAssistants.length > 0) {
    const { completed, lastPrior } = completedToolRoundBeforeLive(view, messages, live)
    if (completed && lastPrior !== undefined) {
      const priorProse = textOf(lastPrior.content).trim()
      const priorTools = lastPrior.toolCalls.length > 0
      if (priorTools && priorProse !== '') {
        if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
        if (liveOnSummaryStepAfterTools(view, live)) return 'answer'
        if (priorAssistants.length >= 2) return 'answer'
        return 'thinking'
      }
      if (priorTools && priorProse === '') {
        if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
        if (!userTurnMayLeadToToolSteps(messages, turnId, run, messages, runId)) return 'answer'
        if (liveOnSummaryStepAfterTools(view, live)) return 'answer'
        return 'thinking'
      }
    }
    return 'thinking'
  }

  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
  if (!agentTools) return 'answer'
  if (turnHadToolRequestBeforeLive(view, live)) return 'thinking'
  if (turnHasToolRequestOnTurn(view, turnId, runId)) return 'thinking'
  if (userTurnMayLeadToToolSteps(messages, turnId, run, messages, runId)) return 'thinking'
  return 'thinking'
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
