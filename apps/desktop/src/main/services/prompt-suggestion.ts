/**
 * 输入框提示建议的纯逻辑（参考 Claude Code 的提示建议）：判断哪一轮结束后可以生成、
 * 从会话事件重建最近几轮对话、生成系统提示词，并过滤模型返回的不合格内容。
 * 真正的模型调用在 `prompt-suggestion-service.ts`。
 */
import { EventTypes, type ContentPart, type ModelRef, type PersistedEvent } from '@cairn/protocol'
import { clipText, effectivePersistedEvents } from './title.js'

/** 建议很短；留出余量给思考型模型的推理。 */
export const PROMPT_SUGGESTION_MAX_OUTPUT_TOKENS = 96
/** 送给模型的最近对话轮数上限。 */
export const PROMPT_SUGGESTION_HISTORY_TURNS = 6
/** 每段用户 / 助手文字的上限，避免一次补全带上整段长文。 */
export const PROMPT_SUGGESTION_MESSAGE_MAX_CHARS = 1_200
/** 建议字符上限（英文 12 个词约 70 字符，中文远小于此）。 */
export const SUGGESTION_MAX_CHARS = 80
/** 建议词数上限（空格分词；中文按字符上限约束）。 */
export const SUGGESTION_MAX_WORDS = 16

/**
 * 告诉模型要预测的是用户下一句会输入的话，而非助手下一步动作。标记语
 * "You predict the message the user is most likely to type next." 也被测试的替身用来识别这次请求。
 */
export const PROMPT_SUGGESTION_SYSTEM_PROMPT = [
  'You predict the message the user is most likely to type next.',
  'Read the conversation and reply with that message from the user perspective, not what the assistant should do next.',
  'The user should feel: "that is exactly what I was about to type."',
  'Use the same language and wording as the user. Keep it about 2 to 12 words.',
  'If the next step is not obvious, reply with an empty string.',
  'Do not evaluate the assistant (for example "looks good", "thanks", "done").',
  'Do not ask questions.',
  'Do not write in the assistant voice (for example "let me", "I will").',
  'Do not introduce ideas the user did not ask for.',
  'One sentence only. Do not use Markdown.',
  'Reply with the suggestion only, with no quotes or explanation.',
].join('\n')

/** 读取会话事件时只取这些类型（含 rewind 标记，用于跳过被回退的事件）。 */
export const SUGGESTION_EVENT_TYPES = [
  EventTypes.SESSION_CREATED,
  EventTypes.SESSION_MODEL_CHANGED,
  EventTypes.CONVERSATION_REWOUND,
  EventTypes.MESSAGE_USER,
  EventTypes.MESSAGE_ASSISTANT_COMPLETED,
  EventTypes.TURN_STARTED,
  EventTypes.TURN_COMPLETED,
  EventTypes.TURN_FAILED,
  EventTypes.TURN_ABORTED,
  EventTypes.PLAN_PROPOSED,
] as const

export interface PromptSuggestionTurn {
  readonly userText: string
  readonly assistantText: string
}

export interface PromptSuggestionInput {
  readonly model: ModelRef | undefined
  readonly runId: string
  readonly turnId: string
  readonly messages: readonly PromptSuggestionTurn[]
}

type UserOrigin = 'user' | 'goal' | 'plan'
type TurnStatus = 'completed' | 'failed' | 'aborted'

interface TurnDraft {
  turnId?: string | undefined
  runId?: string | undefined
  userText: string
  userOrigin: UserOrigin
  assistants: string[]
  status?: TurnStatus | undefined
  planProposed: boolean
}

function textOf(content: readonly ContentPart[]): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
}

/**
 * 最近一次正常结束的轮次能用来生成建议时，返回模型与对话材料；否则返回 undefined。
 *
 * 要求：最后一轮以 `turn.completed` 结束（不是 failed / aborted，也没有未开始的新输入）、
 * 不是计划轮（该轮提出过计划）、最后一条用户消息是用户自己输入的（不是目标续轮或计划批准）、
 * 整个会话里至少有 2 条有效的助手回复，且最后一轮同时有用户文字与助手文字。
 */
export function suggestionInput(
  events: readonly PersistedEvent[],
): PromptSuggestionInput | undefined {
  let model: ModelRef | undefined
  const turns: TurnDraft[] = []
  const byTurn = new Map<string, TurnDraft>()
  let current: TurnDraft | undefined
  let pendingUser: { text: string; origin: UserOrigin } | undefined
  let assistantCount = 0

  for (const event of effectivePersistedEvents(events)) {
    if (event.parentRunId !== undefined) continue
    switch (event.type) {
      case EventTypes.SESSION_CREATED:
        model = event.payload.model
        break
      case EventTypes.SESSION_MODEL_CHANGED:
        model = event.payload.model
        break
      case EventTypes.MESSAGE_USER: {
        const text = textOf(event.payload.content)
        const origin = event.payload.origin ?? 'user'
        if (event.turnId !== undefined) {
          let draft = byTurn.get(event.turnId)
          if (draft === undefined) {
            draft = {
              turnId: event.turnId,
              userText: '',
              userOrigin: origin,
              assistants: [],
              planProposed: false,
            }
            turns.push(draft)
            byTurn.set(event.turnId, draft)
            current = draft
          }
          draft.userText = text
          draft.userOrigin = origin
          pendingUser = undefined
        } else if (
          current !== undefined &&
          current.status === undefined &&
          current.userText === ''
        ) {
          current.userText = text
          current.userOrigin = origin
        } else {
          pendingUser = { text, origin }
        }
        break
      }
      case EventTypes.TURN_STARTED: {
        let draft = event.turnId !== undefined ? byTurn.get(event.turnId) : undefined
        if (draft === undefined) {
          draft = {
            ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
            runId: event.runId,
            userText: pendingUser?.text ?? '',
            userOrigin: pendingUser?.origin ?? 'user',
            assistants: [],
            planProposed: false,
          }
          turns.push(draft)
          if (event.turnId !== undefined) byTurn.set(event.turnId, draft)
        } else {
          draft.runId = event.runId
          if (draft.userText === '' && pendingUser !== undefined) {
            draft.userText = pendingUser.text
            draft.userOrigin = pendingUser.origin
          }
        }
        pendingUser = undefined
        current = draft
        break
      }
      case EventTypes.MESSAGE_ASSISTANT_COMPLETED: {
        if (event.payload.incomplete === true) break
        const text = textOf(event.payload.content)
        if (text.trim() === '') break
        assistantCount += 1
        const target = event.turnId !== undefined ? byTurn.get(event.turnId) : current
        target?.assistants.push(text)
        break
      }
      case EventTypes.TURN_COMPLETED:
      case EventTypes.TURN_FAILED:
      case EventTypes.TURN_ABORTED: {
        const target = event.turnId !== undefined ? byTurn.get(event.turnId) : current
        if (target !== undefined) {
          target.status =
            event.type === EventTypes.TURN_COMPLETED
              ? 'completed'
              : event.type === EventTypes.TURN_FAILED
                ? 'failed'
                : 'aborted'
          target.runId = event.runId
          if (target.turnId === undefined && event.turnId !== undefined)
            target.turnId = event.turnId
        }
        break
      }
      case EventTypes.PLAN_PROPOSED: {
        const target = event.turnId !== undefined ? byTurn.get(event.turnId) : current
        if (target !== undefined) target.planProposed = true
        break
      }
      default:
        break
    }
  }

  // 出现了尚未开始的新一轮用户输入：本次请求已经过时。
  if (pendingUser !== undefined) return undefined
  const last = turns.at(-1)
  if (last === undefined || last.turnId === undefined || last.runId === undefined) return undefined
  if (last.status !== 'completed') return undefined
  if (last.planProposed) return undefined
  if (last.userOrigin !== 'user') return undefined
  if (last.userText.trim() === '') return undefined
  if (assistantCount < 2) return undefined
  if (last.assistants.length === 0) return undefined
  const messages = turns
    .filter(
      (turn) =>
        turn.status === 'completed' &&
        turn.userOrigin === 'user' &&
        turn.userText.trim() !== '' &&
        turn.assistants.length > 0,
    )
    .slice(-PROMPT_SUGGESTION_HISTORY_TURNS)
    .map((turn) => ({ userText: turn.userText, assistantText: turn.assistants.join('\n') }))
  return { model, runId: last.runId, turnId: last.turnId, messages }
}

/** 送给模型的对话材料。 */
export function suggestionRequest(input: PromptSuggestionInput): string {
  return [
    'Conversation so far:',
    ...input.messages.flatMap((turn) => [
      `User:\n${clipText(turn.userText, PROMPT_SUGGESTION_MESSAGE_MAX_CHARS)}`,
      `Assistant:\n${clipText(turn.assistantText, PROMPT_SUGGESTION_MESSAGE_MAX_CHARS)}`,
    ]),
    'What will the user type next? Reply with the suggestion only.',
  ].join('\n\n')
}

const QUOTES: readonly (readonly [string, string])[] = [
  ['"', '"'],
  ["'", "'"],
  ['「', '」'],
  ['“', '”'],
  ['‘', '’'],
  ['《', '》'],
]

function stripWrappingQuotes(text: string): string {
  for (const [open, close] of QUOTES) {
    if (text.startsWith(open) && text.endsWith(close) && text.length > open.length + close.length) {
      return text.slice(open.length, -close.length).trim()
    }
  }
  return text
}

const MARKDOWN = /(\*\*|__|`|^\s*#{1,6}\s|^\s*[-*+]\s|^\s*>\s|\[[^\]]*\]\([^)]*\))/m
const TRAILING_SENTENCE_END = /(?:[。！？!?]+|\.(?!\d))+$/
const INTERNAL_SENTENCE_END = /(?:[。！？!?]|\.(?!\d))/
const LABEL_PREFIX = /^(?:suggestion|next(?:\s+prompt)?|建议|下一句|下一步)\s*[:：]/i
const ERROR_START_EN =
  /^(?:error|failed|exception|traceback|sorry|i (?:can't|cannot|am unable|'m unable))\b/i
const ERROR_START_ZH = /^(?:报错|错误|失败|抱歉|对不起)/
const EVALUATION =
  /^(?:[谢多]谢|感谢|好的?|可以|行|没问题|完成了?|看起来不错|不错|很好|太棒了|收到|明白了?|了解|ok(?:ay)?|thanks(?: you)?|great|looks good|done|perfect|awesome|got it|sounds good|nice|cool)[\s。.!！,，~～]*$/i
const ASSISTANT_VOICE_EN =
  /^(?:let me|i'll|i will|i can|i'd|i'm|i am|here's|here is|we'll|we will|we can)\b/i
const ASSISTANT_VOICE_ZH = /^(?:让我|我会|我可以|我来|我这就|我先)/
const QUESTION_MARK = /[?？]/
const QUESTION_END_ZH = /(?:吗|呢|么|嘛)[。.!！？?,，\s]*$/
const QUESTION_START_EN =
  /^(?:how|what|why|when|where|who|which|can|could|should|would|is|are|do|does|did)\b/i
const QUESTION_START_ZH = /^(?:为什么|怎么|如何|什么|哪|是否|要不要|需要我|能否|能不能|是不是)/
const ANY_QUOTE = /["“”'‘’]/

/**
 * 过滤模型输出：去掉一层包裹的引号并压成一行；空内容、报错文本、评价、提问、助手口吻、
 * 多句话、Markdown、引号、标签/解释、过短或过长都返回 undefined（不显示）。
 */
export function normalizeSuggestion(raw: string): string | undefined {
  let text = raw.trim()
  if (text === '' || /[\r\n]/.test(text)) return undefined
  text = stripWrappingQuotes(text).replace(/\s+/g, ' ').trim()
  if (text === '') return undefined
  const chars = [...text]
  if (chars.length < 2 || chars.length > SUGGESTION_MAX_CHARS) return undefined
  if (text.split(' ').length > SUGGESTION_MAX_WORDS) return undefined
  if (MARKDOWN.test(text)) return undefined
  if (ANY_QUOTE.test(text)) return undefined
  if (/[:：]\s*$/.test(text)) return undefined
  if (LABEL_PREFIX.test(text)) return undefined
  if (ERROR_START_EN.test(text) || ERROR_START_ZH.test(text)) return undefined
  if (EVALUATION.test(text)) return undefined
  if (ASSISTANT_VOICE_EN.test(text) || ASSISTANT_VOICE_ZH.test(text)) return undefined
  if (QUESTION_MARK.test(text) || QUESTION_END_ZH.test(text)) return undefined
  if (QUESTION_START_EN.test(text) || QUESTION_START_ZH.test(text)) return undefined
  const stem = text.replace(TRAILING_SENTENCE_END, '')
  if (INTERNAL_SENTENCE_END.test(stem)) return undefined
  return text
}
