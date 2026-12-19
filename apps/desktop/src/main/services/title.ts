/**
 * 自动标题的纯逻辑（M3-01）：什么时候生成、标题怎么整理。
 * 真正的模型调用在 `title-service.ts`。
 */
import type { ContentPart, ModelRef, PersistedEvent } from '@cairn/protocol'
import { EventTypes } from '@cairn/protocol'

/** 自动标题的长度上限（码位）。用户手动标题仍是 200。 */
export const AUTO_TITLE_MAX_LENGTH = 30

/** 送给模型的用户消息与回复各自的上限，避免一次补全带上整段长文。 */
export const AUTO_TITLE_SOURCE_MAX_LENGTH = 4_000

/**
 * 告诉模型：用用户的语言，只回标题。标记语 "You name a conversation." 也被端到端测试的
 * mock 用来识别这次请求。
 */
export const TITLE_SYSTEM_PROMPT = [
  'You name a conversation.',
  'Read the first user message and the assistant reply, then reply with a concise title capturing the task or topic.',
  'If the message is only a greeting or small talk with no topic yet (for example "hi" or "你好"), reply with an empty string.',
  'Use the same language as the user.',
  'At most 30 characters.',
  'No quotes and no explanation.',
].join('\n')

export interface AutoTitleInput {
  readonly userText: string
  readonly assistantText: string
  /** 会话当前的主模型；没有记录时为 undefined。 */
  readonly model: ModelRef | undefined
  readonly runId: string
  readonly turnId: string
}

const QUOTES: readonly (readonly [string, string])[] = [
  ['"', '"'],
  ["'", "'"],
  ['「', '」'],
  ['“', '”'],
  ['‘', '’'],
  ['《', '》'],
]

/** 取第一行、去掉一层包裹的引号、压成一行，并截到 30 个码位。空结果表示不要采用。 */
export function normalizeTitle(raw: string, max = AUTO_TITLE_MAX_LENGTH): string {
  let text = (raw.split(/\r?\n/, 1)[0] ?? '').trim()
  for (const [open, close] of QUOTES) {
    if (text.startsWith(open) && text.endsWith(close) && text.length > open.length + close.length) {
      text = text.slice(open.length, -close.length).trim()
      break
    }
  }
  text = text.replace(/\s+/g, ' ').trim()
  const chars = [...text]
  if (chars.length > max) text = chars.slice(0, max).join('').trim()
  return text
}

/** 截到 `max` 个码位（送给模型之前）。 */
export function clipText(text: string, max = AUTO_TITLE_SOURCE_MAX_LENGTH): string {
  const chars = [...text]
  return chars.length <= max ? text : chars.slice(0, max).join('')
}

function textOf(content: readonly ContentPart[]): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
}

/** 与 `rebuildHistory` 相同：跳过被 `conversation.rewound` 丢掉的事件。 */
export function effectivePersistedEvents(
  events: readonly PersistedEvent[],
): readonly PersistedEvent[] {
  const rewinds = events.filter(
    (event): event is PersistedEvent & { type: 'conversation.rewound' } =>
      event.type === EventTypes.CONVERSATION_REWOUND,
  )
  const isRewound = (seq: number) =>
    rewinds.some((rewind) => seq >= rewind.payload.fromSeq && seq < rewind.seq)
  return events.filter(
    (event) => event.type !== EventTypes.CONVERSATION_REWOUND && !isRewound(event.seq),
  )
}

/** 用户改过标题，或创建时就有非空标题：不再自动改标题。 */
export function autoTitleBlocked(events: readonly PersistedEvent[]): boolean {
  for (const event of events) {
    if (event.type === EventTypes.SESSION_CREATED && event.payload.title.trim() !== '') return true
    if (event.type === EventTypes.SESSION_RENAMED && event.payload.source !== 'auto') return true
  }
  return false
}

/** 回退点落在第一条用户消息或更早时，需要同步自动标题（用户未锁定时）。 */
export function shouldSyncAutoTitleOnRewind(
  events: readonly PersistedEvent[],
  fromSeq: number,
): boolean {
  if (autoTitleBlocked(events)) return false
  const users = events.filter((event) => event.type === EventTypes.MESSAGE_USER)
  if (users.length === 0) return false
  const firstUserSeq = Math.min(...users.map((event) => event.seq))
  return fromSeq <= firstUserSeq
}

/** 用当前有效历史里第一条用户消息生成临时自动标题（30 码位）；没有则返回空。 */
export function provisionalAutoTitle(events: readonly PersistedEvent[]): string {
  const user = effectivePersistedEvents(events).find(
    (event) => event.type === EventTypes.MESSAGE_USER,
  )
  if (user === undefined || user.type !== EventTypes.MESSAGE_USER) return ''
  return normalizeTitle(textOf(user.payload.content))
}

/**
 * 是否该为这个会话生成标题。
 *
 * 只在第一轮成功结束时：这一轮是会话的第一个 turn，且到目前为止只有这一次 `turn.completed`。
 * 第一轮失败或被中止之后的轮次不再补标题。标题已有内容，或出现过非 `auto` 的 `session.renamed`
 * （用户改过，含改成空标题），也不生成。
 */
export function autoTitleInput(events: readonly PersistedEvent[]): AutoTitleInput | undefined {
  if (autoTitleBlocked(events)) return undefined
  let model: ModelRef | undefined
  let firstStartedTurnId: string | undefined
  let firstUserSeq: number | undefined
  let firstUserTurnId: string | undefined
  let firstTurnAfterUser: string | undefined
  const failedTurns = new Set<string>()
  const completed: { turnId: string; runId: string }[] = []
  const users: string[] = []
  const usersByTurn = new Map<string, string>()
  const assistants = new Map<string, string[]>()

  const effective = effectivePersistedEvents(events)
  for (const event of effective) {
    switch (event.type) {
      case EventTypes.SESSION_CREATED:
        model = event.payload.model
        break
      case EventTypes.SESSION_MODEL_CHANGED:
        model = event.payload.model
        break
      case EventTypes.TURN_STARTED:
        if (firstStartedTurnId === undefined && event.turnId) firstStartedTurnId = event.turnId
        // 真实事件里 message.user 没有 turnId：它属于之后第一个开始的轮次。
        if (
          firstTurnAfterUser === undefined &&
          firstUserSeq !== undefined &&
          event.seq > firstUserSeq &&
          event.turnId
        ) {
          firstTurnAfterUser = event.turnId
        }
        break
      case EventTypes.TURN_FAILED:
      case EventTypes.TURN_ABORTED:
        if (event.turnId) failedTurns.add(event.turnId)
        break
      case EventTypes.TURN_COMPLETED:
        if (event.turnId) completed.push({ turnId: event.turnId, runId: event.runId })
        break
      case EventTypes.MESSAGE_USER:
        users.push(textOf(event.payload.content))
        if (firstUserSeq === undefined) {
          firstUserSeq = event.seq
          if (event.turnId) firstUserTurnId = event.turnId
        }
        if (event.turnId) usersByTurn.set(event.turnId, textOf(event.payload.content))
        break
      case EventTypes.MESSAGE_ASSISTANT_COMPLETED:
        if (event.turnId) {
          const list = assistants.get(event.turnId) ?? []
          list.push(textOf(event.payload.content))
          assistants.set(event.turnId, list)
        }
        break
      default:
        break
    }
  }

  // 用户消息事件本身不带 turnId（turn 由随后的 turn.started 标识），所以优先用第一个
  // 开始的、位于它之后的轮次；只有在没有 turn.started 的旧数据里才退回消息上携带的 turnId。
  const firstTurnId = firstUserTurnId ?? firstTurnAfterUser ?? firstStartedTurnId
  const done = completed[0]
  if (!done || completed.length !== 1 || done.turnId !== firstTurnId) return undefined
  if (
    firstStartedTurnId !== undefined &&
    failedTurns.has(firstStartedTurnId) &&
    done.turnId !== firstStartedTurnId
  ) {
    return undefined
  }
  const userText = usersByTurn.get(done.turnId) ?? users.find((text) => text.trim() !== '')
  const assistantText = (assistants.get(done.turnId) ?? [])
    .filter((text) => text.trim() !== '')
    .join('\n')
  if (userText === undefined || userText.trim() === '' || assistantText.trim() === '')
    return undefined
  return { userText, assistantText, model, runId: done.runId, turnId: done.turnId }
}
