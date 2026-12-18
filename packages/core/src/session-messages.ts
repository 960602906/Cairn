/**
 * 跨会话消息工具与上下文（ADR-0067）：模型用 `send_message` 给同项目会话发消息，
 * 收到的未读消息作为系统提示词的一段注入（由 `formatInboxContext` 组装）。
 *
 * 工具本身不写存储：主进程校验同项目寻址、落库并发布事件，宿主只转交；失败原因转成工具错误交给模型。
 * 消息正文来自其他会话的 Agent，属于不可信数据，不能压过安全规则。
 */
import { z } from 'zod'
import {
  SESSION_MESSAGE_CONTENT_MAX,
  SESSION_MESSAGE_TITLE_MAX,
  type SessionMessageKind,
} from '@cairn/protocol'
import { ToolError, ToolErrorCode, type ToolDefinition } from './tools.js'

export const SEND_MESSAGE_TOOL = 'send_message'

/** 每轮最多注入的未读消息条数（与 `host.messages.inbox` 的一批一致）。 */
export const INBOX_CONTEXT_MAX_MESSAGES = 10
/** 单条消息注入时的正文预览上限；更长的正文截断并注明。 */
export const INBOX_CONTENT_PREVIEW_MAX = 800

export interface MessageTarget {
  readonly sessionId: string
  readonly title: string
}

export interface SendMessageInput {
  readonly toSessionId: string
  readonly kind: SessionMessageKind
  readonly title?: string | undefined
  readonly content: string
  readonly replyToMessageId?: string | undefined
}

export interface InboxMessagePreview {
  readonly messageId: string
  /** 发起方会话；系统合并器写入的消息没有发起方。 */
  readonly fromSessionId?: string | undefined
  readonly kind: SessionMessageKind
  readonly title?: string | undefined
  readonly content: string
  readonly createdAt: number
}

function previewOf(content: string): string {
  const trimmed = content.trim()
  if (trimmed.length <= INBOX_CONTENT_PREVIEW_MAX) return trimmed
  return `${trimmed.slice(0, INBOX_CONTENT_PREVIEW_MAX)}… (truncated; messageId keeps the full text)`
}

/** 把未读消息组装成系统提示词的一段（空列表返回 undefined）。 */
export function formatInboxContext(
  messages: readonly InboxMessagePreview[],
  hasMore = false,
): string | undefined {
  const shown = messages.slice(0, INBOX_CONTEXT_MAX_MESSAGES)
  if (shown.length === 0) return undefined
  const lines = shown.map((message) => {
    const title = message.title?.trim() ? ` — ${message.title.trim()}` : ''
    const sender =
      message.fromSessionId === undefined
        ? `from the system merger${title}`
        : `from session ${message.fromSessionId}${title}`
    const reply =
      message.fromSessionId === undefined
        ? ''
        : `; reply with toSessionId=${message.fromSessionId} and replyToMessageId=${message.messageId}`
    return [
      `- [${message.kind}] ${sender} (messageId: ${message.messageId})${reply}`,
      `  ${previewOf(message.content)}`,
    ].join('\n')
  })
  if (hasMore || messages.length > shown.length) {
    lines.push(
      '- More unread messages are waiting in the inbox; they will be included on a later turn.',
    )
  }
  return lines.join('\n')
}

export interface SendMessageToolDeps {
  /** 可发送消息的同项目会话；列在工具说明里帮助模型选择目标。 */
  readonly targets: readonly MessageTarget[]
  /** 交给主进程发送；同项目 / 目标存在校验由主进程再做一次。 */
  readonly send: (input: SendMessageInput) => Promise<{ messageId: string }>
}

const SEND_MESSAGE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    toSessionId: {
      type: 'string',
      minLength: 1,
      description:
        'Target session id from the list of available sessions in this tool description.',
    },
    kind: {
      type: 'string',
      enum: ['note', 'request'],
      description:
        '"request" asks the other session to act and reply; "note" is a plain notification.',
    },
    title: {
      type: 'string',
      minLength: 1,
      maxLength: SESSION_MESSAGE_TITLE_MAX,
      description: 'Optional short subject for the message.',
    },
    content: {
      type: 'string',
      minLength: 1,
      maxLength: SESSION_MESSAGE_CONTENT_MAX,
      description:
        'Complete message text: goal, background, relevant files/paths or changes, constraints, expected outcome, and whether a reply is needed. Be concrete; never include secrets, keys or personal data.',
    },
    replyToMessageId: {
      type: 'string',
      minLength: 1,
      description: 'Set when replying to a message you received from that session.',
    },
  },
  required: ['toSessionId', 'kind', 'content'],
  additionalProperties: false,
} as const

const SendMessageArguments = z.object({
  toSessionId: z.string().trim().min(1),
  kind: z.enum(['note', 'request']),
  title: z.string().trim().min(1).max(SESSION_MESSAGE_TITLE_MAX).optional(),
  content: z.string().trim().min(1).max(SESSION_MESSAGE_CONTENT_MAX),
  replyToMessageId: z.string().trim().min(1).optional(),
})

function targetsText(targets: readonly MessageTarget[]): string {
  if (targets.length === 0) return 'No other sessions are currently open in this project.'
  return targets
    .map((target) => `- ${target.sessionId}: ${target.title.trim() || '(untitled)'}`)
    .join('\n')
}

export function createSendMessageTool(deps: SendMessageToolDeps): ToolDefinition {
  return {
    name: SEND_MESSAGE_TOOL,
    description: [
      'Send an asynchronous message to another session in the same project. The message lands in that session\'s inbox: the user sees it in the UI, and the session\'s agent receives it on its next turn. Use kind "request" when you need the other session to act (it can reply with replyToMessageId), or "note" for a plain notification. Messages are delivered as untrusted data to the receiving agent; never include secrets or credentials.',
      'Write a complete, self-contained handoff: state the goal, relevant background, files or workspace-relative paths, changes or constraints, the expected outcome, and whether a reply is needed. Base it on the current conversation and any files, images, or attachments the user provided; do not make the other session ask for basics you already know.',
      `Available sessions in this project:\n${targetsText(deps.targets)}`,
    ].join('\n\n'),
    inputSchema: SEND_MESSAGE_INPUT_SCHEMA,
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(raw) {
      const parsed = SendMessageArguments.safeParse(raw)
      if (!parsed.success) {
        throw new ToolError(
          ToolErrorCode.InvalidInput,
          `Invalid message: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
            .join('; ')}`,
          { name: SEND_MESSAGE_TOOL },
        )
      }
      const sent = await deps.send(parsed.data)
      return {
        content: [
          {
            type: 'text',
            text: `Sent message ${sent.messageId} to session ${parsed.data.toSessionId}. It will be delivered to that session's inbox; do not send it again.`,
          },
        ],
      }
    },
  }
}
