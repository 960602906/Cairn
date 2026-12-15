/**
 * 流式助手消息的通道拆分：正文一律进正文区，思考只来自模型的 reasoning 通道或内嵌 think 标签。
 * 正文（包括轮次中途的说明）不会被提前折进思考区，完成后与流式阶段保持同一条显示规则。
 */
import {
  extractThinkContent,
  hasThinkTag,
  type LiveMessageView,
  type MessageView,
  type SessionView,
} from '@cairn/core'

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
  _messages: readonly MessageView[] = [],
  _view?: SessionView,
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
  if (live.reasoning.trim() !== '' && answerText.trim() !== '') {
    const stripped = stripContentOverlappingReasoning(live.reasoning, answerText)
    if (stripped.answerText === '') {
      answerText = ''
    } else if (stripped.answerText !== answerText.trim()) {
      answerText = stripped.answerText
    }
  }
  const reasoningText = reasoningParts.join('\n\n')
  return { answerText, reasoningText }
}
