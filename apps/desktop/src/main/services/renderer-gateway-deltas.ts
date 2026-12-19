/**
 * 实时增量事件的按帧合并（M0-13b，架构 §22）：同一消息 / 工具 / 命令的相邻同流增量合并为一条，
 * 避免流式输出时每个 chunk 都推一次。从 `renderer-gateway.ts` 拆出（M11-06），行为不变。
 */
import type { EventEnvelope } from '@cairn/protocol'
import { EventTypes } from '@cairn/protocol'

/** 合并相邻、属于同一消息（或同一工具输出流）的增量事件，seq 与时间取最后一条。 */
export function coalesceDeltas(events: readonly EventEnvelope[]): EventEnvelope[] {
  const out: EventEnvelope[] = []
  for (const event of events) {
    const prev = out.at(-1)
    if (prev && canMerge(prev, event)) {
      out[out.length - 1] = {
        ...event,
        payload: { ...event.payload, text: prev.payload.text + (event as TextDelta).payload.text },
      } as EventEnvelope
    } else {
      out.push(event)
    }
  }
  return out
}

type TextDelta = EventEnvelope<
  | 'message.assistant.delta'
  | 'message.reasoning.delta'
  | 'tool.output.delta'
  | 'command.output.delta'
>

function canMerge(prev: EventEnvelope, next: EventEnvelope): prev is TextDelta {
  if (prev.type !== next.type || prev.runId !== next.runId) return false
  if (
    prev.type === EventTypes.MESSAGE_ASSISTANT_DELTA ||
    prev.type === EventTypes.MESSAGE_REASONING_DELTA
  ) {
    return prev.payload.messageId === (next as typeof prev).payload.messageId
  }
  if (prev.type === EventTypes.TOOL_OUTPUT_DELTA) {
    const n = next as typeof prev
    return (
      prev.payload.toolCallId === n.payload.toolCallId && prev.payload.stream === n.payload.stream
    )
  }
  if (prev.type === EventTypes.COMMAND_OUTPUT_DELTA) {
    const n = next as typeof prev
    return (
      prev.payload.commandId === n.payload.commandId && prev.payload.stream === n.payload.stream
    )
  }
  return false
}
