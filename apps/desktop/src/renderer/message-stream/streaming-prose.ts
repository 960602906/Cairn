import {
  extractThinkContent,
  hasThinkTag,
  type AssistantMessageView,
  type LiveMessageView,
  type MessageView,
  type SessionView,
} from '@cairn/core'
import { agentExposesModelTools, modelMayInvokeTools } from './agent-tool-exposure.js'
import { shouldShowProseOutside } from './model.js'
import { looksLikeStructuredJson } from '../StructuredReviewResult.js'
import {
  userTurnHasExplicitInvokeToolCue,
  userTurnStreamsBodyByUserConstraint,
  userTextReferencesWorkspace,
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
 * RunEngine 在 `message.assistant.completed` 之后才发出 `tool.requested`。同一步首条 content prose
 * 在 Agent 暴露工具且模型能发起工具调用时无法与「整轮不调工具的最终回复」区分，默认归入思考区；
 * 模型不能发起工具调用时（见 {@link modelMayInvokeTools}）按最终回复留在主正文流式输出。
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
  const mayInvoke = modelMayInvokeTools(view, runId)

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
    if (turnHasCompletedToolRound(view, turnId, runId)) {
      return 'answer'
    }
    return 'thinking'
  }

  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return 'answer'
  if (!mayInvoke) return 'answer'
  if (userTurnHasExplicitInvokeToolCue(messages, turnId, run)) return 'thinking'
  if (userTextReferencesWorkspace(messages, turnId)) return 'thinking'
  if (turnHadToolRequestBeforeLive(view, live)) return 'thinking'
  if (turnHasToolRequestOnTurn(view, turnId, runId)) return 'thinking'
  if (agentTools && mayInvoke) return 'thinking'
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
    if (role === 'thinking') {
      reasoningParts.push(answerText)
      answerText = ''
    }
  }
  const reasoningText = reasoningParts.join('\n\n')
  return { answerText, reasoningText }
}
