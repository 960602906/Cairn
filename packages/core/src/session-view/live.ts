import type { LiveEvent, PersistedEvent } from '@cairn/protocol'
import { MAX_LIVE_TOOL_OUTPUT_CHARS } from './types.js'
import type { LiveMessageView, LiveToolOutputView, SessionView } from './types.js'

/** 合并一条增量事件；返回 `undefined` 表示忽略。 */
export function applyLive(view: SessionView, event: LiveEvent): SessionView | undefined {
  if (event.type === 'tool.output.delta') return applyToolOutput(view, event)
  if (event.type === 'command.output.delta') return undefined
  const { messageId, text } = event.payload
  if (view.messages.some((m) => m.messageId === messageId)) return undefined
  const prev = view.live[messageId]
  if (prev && event.seq <= prev.lastDeltaSeq) return undefined
  const base: LiveMessageView = prev ?? {
    messageId,
    runId: event.runId,
    turnId: event.turnId,
    text: '',
    reasoning: '',
    lastDeltaSeq: 0,
    startedAt: event.ts,
  }
  const live: LiveMessageView =
    event.type === 'message.assistant.delta'
      ? { ...base, text: base.text + text, lastDeltaSeq: event.seq }
      : { ...base, reasoning: base.reasoning + text, lastDeltaSeq: event.seq }
  return { ...view, live: { ...view.live, [messageId]: live } }
}

/**
 * 持久化事件之后清理进行中的消息：完成事件移除对应消息；
 * 轮次结束移除该运行的全部进行中消息；宿主崩溃移除全部。
 */
export function dropFinishedLive(view: SessionView, event: PersistedEvent): SessionView {
  const ids = Object.keys(view.live)
  if (ids.length === 0) return view
  let keep: (live: LiveMessageView) => boolean
  switch (event.type) {
    case 'message.assistant.completed':
      keep = (live) => live.messageId !== event.payload.messageId
      break
    case 'turn.completed':
    case 'turn.aborted':
    case 'turn.failed':
    case 'run.disposed':
      keep = (live) => live.runId !== event.runId
      break
    case 'session.crashed':
      keep = () => false
      break
    default:
      return view
  }
  const kept = ids.filter((id) => keep(view.live[id]!))
  if (kept.length === ids.length) return view
  return { ...view, live: Object.fromEntries(kept.map((id) => [id, view.live[id]!])) }
}

/** 合并一条工具输出增量：只接受尚未结束的已知调用。 */
export function applyToolOutput(
  view: SessionView,
  event: Extract<LiveEvent, { type: 'tool.output.delta' }>,
): SessionView | undefined {
  const { toolCallId, stream, text } = event.payload
  const tool = view.tools[toolCallId]
  if (!tool || (tool.status !== 'requested' && tool.status !== 'running')) return undefined
  const prev = view.liveToolOutput[toolCallId]
  if (prev && event.seq <= prev.lastDeltaSeq) return undefined
  if (text === '') return undefined
  const chunks = [...(prev?.chunks ?? [])]
  const last = chunks.at(-1)
  if (last?.stream === stream) chunks[chunks.length - 1] = { stream, text: last.text + text }
  else chunks.push({ stream, text })
  let omitted = prev?.omittedChars ?? 0
  let total = chunks.reduce((n, c) => n + c.text.length, 0)
  while (total > MAX_LIVE_TOOL_OUTPUT_CHARS) {
    const first = chunks[0]!
    const excess = total - MAX_LIVE_TOOL_OUTPUT_CHARS
    if (first.text.length <= excess) {
      chunks.shift()
      omitted += first.text.length
      total -= first.text.length
    } else {
      chunks[0] = { stream: first.stream, text: first.text.slice(excess) }
      omitted += excess
      total -= excess
    }
  }
  const live: LiveToolOutputView = {
    toolCallId,
    runId: tool.runId,
    chunks,
    omittedChars: omitted,
    lastDeltaSeq: event.seq,
  }
  return { ...view, liveToolOutput: { ...view.liveToolOutput, [toolCallId]: live } }
}

/** 工具结束、轮次结束或宿主崩溃时丢弃实时输出（与进行中的消息相同）。 */
export function dropFinishedToolOutput(view: SessionView, event: PersistedEvent): SessionView {
  const ids = Object.keys(view.liveToolOutput)
  if (ids.length === 0) return view
  let keep: (live: LiveToolOutputView) => boolean
  switch (event.type) {
    case 'tool.completed':
    case 'tool.failed':
    case 'tool.cancelled':
      keep = (live) => live.toolCallId !== event.payload.toolCallId
      break
    case 'turn.completed':
    case 'turn.aborted':
    case 'turn.failed':
    case 'run.disposed':
      keep = (live) => live.runId !== event.runId
      break
    case 'session.crashed':
      keep = () => false
      break
    default:
      return view
  }
  const kept = ids.filter((id) => keep(view.liveToolOutput[id]!))
  if (kept.length === ids.length) return view
  return {
    ...view,
    liveToolOutput: Object.fromEntries(kept.map((id) => [id, view.liveToolOutput[id]!])),
  }
}
