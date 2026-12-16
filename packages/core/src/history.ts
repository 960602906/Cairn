/**
 * 从持久化事件重建 `CanonicalMessage[]` 历史（架构 §8.4；Runtime §13.2）。
 *
 * 用于恢复：宿主重启后，主进程把某个运行的历史经 `host.init` 交给 `AgentRuntime` 继续对话。
 *
 * 规则：
 * - 只取指定运行的事件；按 seq 去重（seq 不大于已处理的最大值时忽略），增量事件忽略。
 * - 用户消息、助手完成消息按出现顺序转换。用户消息带上 `@` 引用展开的上下文（`userTurnContent`）。
 * - 工具结果按到达顺序紧跟在发出调用的助手消息之后：`tool.completed` → `ok`，`tool.failed` → `error`，
 *   `tool.cancelled` → `cancelled`，审批被拒绝 → `denied`，审批被取消 → `cancelled`。
 *   同一调用只取第一个结果；不属于待决调用的结果忽略。
 * - 遇到下一条用户或助手消息、轮次结束或事件结束时，仍未得到结果的工具调用补一条 `unknown` 结果
 *   （执行中被中断，结果未知）。不会让模型重新执行这些调用（Runtime §13.2）。
 *   这样每个工具调用都恰好有一个结果，满足各家接口"调用必须配对"的要求。
 * - `context.compacted`（M3-03）：最后一次摘要替换它覆盖的轮次；被点名的工具输出换成省略说明。
 *   原始事件仍在日志里，这里只决定发给模型的历史。
 * - `conversation.rewound`（编辑重发 / 重新生成）：`fromSeq` 到本事件之间的事件退出对话，
 *   重建时直接跳过；事件之后的输入照常进入历史。
 * - `session.brief.updated`（M3-04）：最新的会话要点放在历史最前面，不按 runId 过滤。
 *   压缩会换掉更早的摘要，要点在最后再放回去，所以不会被摘要吃掉。
 */
import {
  type CanonicalMessage,
  type ContentPart,
  type ErrorInfo,
  type EventEnvelope,
  type ToolCall,
  EventTypes,
} from '@cairn/protocol'
import { isPersistedEvent } from '@cairn/protocol/runtime'
import { sessionBriefMessage } from './brief.js'
import { OMITTED_TOOL_OUTPUT } from './compaction.js'

type ToolStatus = Extract<CanonicalMessage, { role: 'tool' }>['status']

/** 被中断的工具调用的结果文本（发给模型，因此用英文）。 */
export const INTERRUPTED_TOOL_RESULT_TEXT =
  'This tool call was interrupted while running and its result is unknown. ' +
  'Check the current state before retrying it.'

/**
 * 一条用户输入发给模型的内容：用户写的内容，加上 `@` 引用展开后的上下文（ADR-0037）。
 * 主进程发给宿主时和重建历史时都用它，保证模型两次看到的输入一样。
 */
export function userTurnContent(payload: {
  readonly content: readonly ContentPart[]
  readonly context?: string | undefined
}): ContentPart[] {
  // 文件附件（ADR-0052）的正文已经抽取到 context 里；内容片段只用于界面显示，不单独发给模型。
  const parts = payload.content.filter((part) => part.type !== 'file')
  const content =
    parts.length > 0 || payload.context !== undefined
      ? parts
      : [{ type: 'text' as const, text: '[attached file]' }]
  return payload.context ? [...content, { type: 'text', text: payload.context }] : [...content]
}

export interface RebuildHistoryOptions {
  /** 只重建该运行的历史。 */
  readonly runId: string
}

export function rebuildHistory(
  events: Iterable<EventEnvelope>,
  { runId }: RebuildHistoryOptions,
): CanonicalMessage[] {
  const history: CanonicalMessage[] = []
  // 回退区间是 [fromSeq, 回退事件自身)；先收集，避免顺序处理时把已回退的事件再算进历史。
  const recorded = [...events]
  const rewinds = recorded.filter((event) => event.type === EventTypes.CONVERSATION_REWOUND)
  const isRewound = (seq: number) =>
    rewinds.some((rewind) => seq >= rewind.payload.fromSeq && seq < rewind.seq)
  /** 最近一条助手消息中尚未得到结果的调用，按调用顺序。 */
  let pending: ToolCall[] = []
  /** 审批 id → 工具调用 id。 */
  const approvals = new Map<string, string>()
  let lastSeq = 0
  let lastTs = 0
  /** 最新的会话要点。要点是会话级的，不按本次重建的 runId 丢掉。 */
  let brief: { content: string; ts: number } | undefined

  const resolve = (toolCallId: string, status: ToolStatus, content: ContentPart[], ts: number) => {
    const index = pending.findIndex((call) => call.id === toolCallId)
    if (index === -1) return
    pending = pending.filter((_, i) => i !== index)
    history.push({ role: 'tool', toolCallId, content, status, ts })
  }

  const flush = (ts: number) => {
    for (const call of pending) {
      history.push({
        role: 'tool',
        toolCallId: call.id,
        content: [{ type: 'text', text: INTERRUPTED_TOOL_RESULT_TEXT }],
        status: 'unknown',
        ts,
      })
    }
    pending = []
  }

  for (const event of recorded) {
    if (!isPersistedEvent(event) || event.seq <= lastSeq) continue
    // 被回退的事件（含被回退的压缩与恢复）不进入历史；回退事件本身也只是控制标记。
    if (event.type === EventTypes.CONVERSATION_REWOUND || isRewound(event.seq)) continue
    if (event.type === EventTypes.SESSION_BRIEF_UPDATED) {
      lastSeq = event.seq
      lastTs = event.ts
      const content = event.payload.content.trim()
      brief = content ? { content, ts: event.ts } : undefined
      continue
    }
    if (event.runId !== runId) continue
    lastSeq = event.seq
    lastTs = event.ts

    switch (event.type) {
      case EventTypes.MESSAGE_USER:
        flush(event.ts)
        history.push({
          role: 'user',
          content: userTurnContent(event.payload),
          ts: event.ts,
          ...(event.turnId ? { turnId: event.turnId } : {}),
        })
        break
      case EventTypes.TURN_STARTED: {
        // `message.user` 由主进程先落库，那时还没有这一轮的 id。用紧接着的 turn.started 补上。
        const last = history.at(-1)
        if (last?.role === 'user' && !last.turnId && event.turnId) {
          history[history.length - 1] = { ...last, turnId: event.turnId }
        }
        break
      }
      case EventTypes.CONTEXT_COMPACTED:
        applyCompaction(history, event)
        break
      case EventTypes.MESSAGE_ASSISTANT_COMPLETED: {
        // 被打断的部分回复只用于显示（运行时自己的历史中也没有它）
        if (event.payload.incomplete) break
        flush(event.ts)
        const { content, reasoning, toolCalls, model } = event.payload
        history.push({
          role: 'assistant',
          content,
          ...(reasoning ? { reasoning } : {}),
          ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
          model,
          ts: event.ts,
        })
        pending = [...(toolCalls ?? [])]
        break
      }
      case EventTypes.TOOL_COMPLETED:
        resolve(event.payload.toolCallId, 'ok', event.payload.output, event.ts)
        break
      case EventTypes.TOOL_FAILED:
        resolve(event.payload.toolCallId, 'error', [errorText(event.payload.error)], event.ts)
        break
      case EventTypes.TOOL_CANCELLED:
        resolve(
          event.payload.toolCallId,
          'cancelled',
          [{ type: 'text', text: `Tool call cancelled (${event.payload.reason}).` }],
          event.ts,
        )
        break
      case EventTypes.APPROVAL_REQUESTED:
        approvals.set(event.payload.approvalId, event.payload.toolCallId)
        break
      case EventTypes.APPROVAL_RESOLVED: {
        const toolCallId = approvals.get(event.payload.approvalId)
        const { decision, feedback } = event.payload
        if (toolCallId === undefined) break
        if (decision === 'deny') {
          const text = feedback
            ? `The user denied this tool call: ${feedback}`
            : 'The user denied this tool call.'
          resolve(toolCallId, 'denied', [{ type: 'text', text }], event.ts)
        } else if (decision === 'cancelled') {
          resolve(
            toolCallId,
            'cancelled',
            [{ type: 'text', text: 'The approval request was cancelled.' }],
            event.ts,
          )
        }
        break
      }
      case EventTypes.TURN_COMPLETED:
      case EventTypes.TURN_ABORTED:
      case EventTypes.TURN_FAILED:
        flush(event.ts)
        break
      default:
        break
    }
  }
  flush(lastTs)
  if (brief) history.unshift(sessionBriefMessage(brief.content, brief.ts))
  return history
}

function applyCompaction(
  history: CanonicalMessage[],
  event: EventEnvelope<'context.compacted'>,
): void {
  const { summary, coversTurns, degraded, omittedToolCallIds } = event.payload
  if (!degraded && summary.trim() !== '') {
    const [start, end] = coversTurns
    let from = history.findIndex((message) => message.role === 'user' && message.turnId === start)
    if (from === -1) from = 0
    let endAt = -1
    for (let i = from; i < history.length; i += 1) {
      const message = history[i]
      /* v8 ignore next -- history is a dense array, so every index in range is defined */
      if (!message) continue
      if (message.role === 'user' && message.turnId === end) endAt = i
      else if (endAt !== -1 && message.role === 'user') break
      else if (endAt !== -1) endAt = i
    }
    if (endAt !== -1) {
      history.splice(from, endAt - from + 1, {
        role: 'summary',
        content: summary,
        coversTurns,
        ts: event.ts,
      })
    }
  }
  if (!omittedToolCallIds?.length) return
  const ids = new Set(omittedToolCallIds)
  for (let i = 0; i < history.length; i += 1) {
    const message = history[i]
    if (!message || message.role !== 'tool' || !ids.has(message.toolCallId)) continue
    history[i] = { ...message, content: [{ type: 'text', text: OMITTED_TOOL_OUTPUT }] }
  }
}

function errorText(error: ErrorInfo): ContentPart {
  const params = error.params ? ` ${JSON.stringify(error.params)}` : ''
  return { type: 'text', text: `Tool call failed: ${error.code}${params}` }
}
