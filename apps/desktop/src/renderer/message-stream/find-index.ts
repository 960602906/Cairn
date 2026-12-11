/**
 * 会话内查找的数据索引（M11-02）：虚拟滚动后未渲染轮次不在 DOM 里，查找必须先查 `SessionView`。
 *
 * 每一轮把可显示的文本拼成一段：用户/助手正文、思考、工具名、工具参数、工具输出与终端输出。
 * 命中记录「轮次 + 该轮第几处」，先滚动到这一轮，再在已渲染的 DOM 里取对应的 Range 高亮。
 */
import type { MessageView, SessionView } from '@cairn/core'
import { isStreamMessage, textOf } from './model.js'

export interface FindTurn {
  readonly turnId: string
  readonly text: string
  /** 预转小写；个别字符转小写会改变长度时为 undefined，查询回退到原文。 */
  readonly lower: string | undefined
}

export interface FindHit {
  readonly turnId: string
  /** 该轮内的第几处命中（从 0 开始）。 */
  readonly ordinal: number
}

function json(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

function messageText(tools: SessionView['tools'] | undefined, message: MessageView): string {
  const parts: string[] = [textOf(message.content)]
  if (message.role !== 'assistant') return parts.join('\n')
  if (message.reasoning?.text) parts.push(message.reasoning.text)
  for (const call of message.toolCalls) {
    parts.push(call.name)
    parts.push(json(call.input))
    const tool = tools?.[call.id]
    if (tool?.output) parts.push(textOf(tool.output))
    if (tool?.display?.kind === 'terminal') {
      for (const chunk of tool.display.chunks) parts.push(chunk.text)
    }
  }
  return parts.filter((part) => part !== '').join('\n')
}

/** 主会话消息按轮次汇总成查找文本；子运行消息不进入主对话查找范围。 */
export function buildFindTurns(
  messages: readonly MessageView[] | undefined,
  runs: SessionView['runs'] | undefined,
  tools: SessionView['tools'] | undefined,
  delegations?: SessionView['delegations'],
): readonly FindTurn[] {
  if (messages === undefined) return []
  const byTurn = new Map<string, string[]>()
  const order: string[] = []
  for (const message of messages) {
    if (message.turnId === undefined) continue
    if (!isStreamMessage(message, runs, undefined, delegations)) continue
    let list = byTurn.get(message.turnId)
    if (list === undefined) {
      list = []
      byTurn.set(message.turnId, list)
      order.push(message.turnId)
    }
    const text = messageText(tools, message)
    if (text !== '') list.push(text)
  }
  return order.map((turnId) => {
    const text = byTurn.get(turnId)!.join('\n')
    const lower = text.toLowerCase()
    return { turnId, text, lower: lower.length === text.length ? lower : undefined }
  })
}

/** 在索引里查 `query`（不区分大小写），返回按轮次与出现顺序排列的命中。 */
export function findHits(turns: readonly FindTurn[], query: string): readonly FindHit[] {
  const needle = query.trim()
  if (needle === '') return []
  const hits: FindHit[] = []
  for (const turn of turns) {
    const folded = needle.toLowerCase()
    const fold = turn.lower !== undefined && folded.length === needle.length
    const haystack = fold ? turn.lower! : turn.text
    const target = fold ? folded : needle
    let index = haystack.indexOf(target)
    let ordinal = 0
    while (index !== -1) {
      hits.push({ turnId: turn.turnId, ordinal })
      ordinal += 1
      index = haystack.indexOf(target, index + target.length)
    }
  }
  return hits
}
