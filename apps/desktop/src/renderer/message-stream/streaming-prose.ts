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
  userTurnInvitesStreamingBodyProse,
  userTurnSignalsOngoingToolChain,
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

/**
 * 流式助手正文应进思考区还是主正文。与 {@link shouldShowProseOutside} 一致，并在轮次进行中
 * 把会随后续工具/助手步骤收拢的中途 prose 提前归入思考区（不依赖文案语言）。
 *
 * RunEngine 在 `message.assistant.completed` 之后才发出 `tool.requested`。带有 @ / 路径等结构线索
 * 的用户轮在工具可用时的 content prose 归入思考区；寒暄、原样复述、明确勿用工具约束，以及不含
 * 这些线索、仅要说明类回复的普通输入，流式进正文。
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
    const lastPrior = priorAssistants[priorAssistants.length - 1]!
    const priorProse = textOf(lastPrior.content).trim()
    const priorTools = lastPrior.toolCalls.length > 0
    const completedToolRound =
      turnHasCompletedToolRound(view, turnId, runId) && !turnHasOpenToolWork(view, turnId, runId)

    if (completedToolRound && priorTools && priorProse !== '') {
      if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
      return 'answer'
    }
    if (completedToolRound && priorTools && priorProse === '') {
      if (!agentTools) return 'answer'
      if (!userTurnSignalsOngoingToolChain(messages, turnId, run)) return 'answer'
      return 'thinking'
    }
    return 'thinking'
  }

  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
  if (userTurnInvitesStreamingBodyProse(messages, turnId)) return 'answer'
  if (!agentTools) return 'answer'
  if (userTurnSignalsOngoingToolChain(messages, turnId, run)) return 'thinking'
  if (turnHadToolRequestBeforeLive(view, live)) return 'thinking'
  if (turnHasToolRequestOnTurn(view, turnId, runId)) return 'thinking'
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
    if (role === 'thinking') {
      reasoningParts.push(answerText)
      answerText = ''
    }
  }
  const reasoningText = reasoningParts.join('\n\n')
  return { answerText, reasoningText }
}
