/**
 * 跨会话消息（ADR-0067）：读取收件箱 / 发件箱、发送与标记已读。
 *
 * - 读取结果按 sessionId 缓存在 store 里，面板和标签角标共用；列表失败不写全局 `error`，
 *   由面板就地提示并提供重试。
 * - 发送结果返回 `Outcome`，失败原因（目标不存在、跨项目、给自己发送）留在面板里显示。
 * - 收到本会话的 `session.message.*` 事件时，`session-store.ts` 会重新读取列表。
 */
import {
  EventTypes,
  SessionMessageStatuses,
  type SessionMessage,
  type SessionMessageKind,
  type SessionMessageStatus,
} from '@cairn/protocol'
import { toError } from './helpers.js'
import type { Outcome, SessionActions, SliceContext } from './types.js'

export interface SessionMessages {
  readonly inbox: readonly SessionMessage[]
  readonly sent: readonly SessionMessage[]
}

export interface SessionMessagesState {
  /** 各会话的跨会话消息信箱；读取之前为空。 */
  readonly messages: Readonly<Record<string, SessionMessages>>
}

export interface SendSessionMessageInput {
  readonly fromSessionId: string
  readonly toSessionId: string
  readonly kind: SessionMessageKind
  readonly title?: string | undefined
  readonly content: string
  readonly replyToMessageId?: string | undefined
}

export type MessageActionKeys =
  'listMessages' | 'sendMessage' | 'markMessageRead' | 'setAutoHandleInbox'

export interface SessionMessagesActions {
  /** 读取会话收件箱与发件箱；失败时返回 undefined。 */
  listMessages(
    sessionId: string,
    options?: { readonly status?: SessionMessageStatus; readonly limit?: number },
  ): Promise<SessionMessages | undefined>
  /** 发送一条跨会话消息；成功后把它加入本地发件箱。 */
  sendMessage(input: SendSessionMessageInput): Promise<Outcome<SessionMessage>>
  /** 把发给当前会话的消息标记为已读；成功后更新本地收件箱。 */
  markMessageRead(sessionId: string, messageId: string): Promise<boolean>
  /** 开启 / 关闭空闲时自动处理跨会话请求；成功后更新本地会话摘要。 */
  setAutoHandleInbox(sessionId: string, enabled: boolean): Promise<boolean>
}

/** 收件箱里未读消息的条数（标签角标使用）。 */
export function unreadMessageCount(
  messages: Readonly<Record<string, SessionMessages>> | undefined,
  sessionId: string,
): number {
  const pair = messages?.[sessionId]
  if (!pair || !Array.isArray(pair.inbox)) return 0
  return pair.inbox.filter((message) => message.status === SessionMessageStatuses.UNREAD).length
}

export function createMessagesSlice({
  api,
  set,
}: SliceContext): Pick<SessionActions, MessageActionKeys> {
  return {
    async listMessages(sessionId, options) {
      try {
        const result = await api.request('session.message.list', {
          sessionId,
          ...(options?.status === undefined ? {} : { status: options.status }),
          ...(options?.limit === undefined ? {} : { limit: options.limit }),
        })
        const pair: SessionMessages = {
          inbox: Array.isArray(result.inbox) ? result.inbox : [],
          sent: Array.isArray(result.sent) ? result.sent : [],
        }
        set((state) => ({ messages: { ...state.messages, [sessionId]: pair } }))
        return pair
      } catch {
        return undefined
      }
    },

    async sendMessage(input) {
      const title = input.title?.trim() ?? ''
      const content = input.content.trim()
      try {
        const { message } = await api.request('session.message.send', {
          fromSessionId: input.fromSessionId,
          toSessionId: input.toSessionId,
          kind: input.kind,
          ...(title === '' ? {} : { title }),
          content,
          ...(input.replyToMessageId === undefined
            ? {}
            : { replyToMessageId: input.replyToMessageId }),
        })
        set((state) => {
          const current = state.messages[input.fromSessionId] ?? { inbox: [], sent: [] }
          return {
            messages: {
              ...state.messages,
              [input.fromSessionId]: { ...current, sent: [message, ...current.sent] },
            },
          }
        })
        return { ok: true, result: message }
      } catch (error) {
        return { ok: false, error: toError(error) }
      }
    },

    async markMessageRead(sessionId, messageId) {
      try {
        const { message } = await api.request(EventTypes.SESSION_MESSAGE_READ, {
          sessionId,
          messageId,
        })
        set((state) => {
          const current = state.messages[sessionId]
          if (!current) return {}
          return {
            messages: {
              ...state.messages,
              [sessionId]: {
                ...current,
                inbox: current.inbox.map((item) =>
                  item.messageId === message.messageId ? message : item,
                ),
              },
            },
          }
        })
        return true
      } catch {
        return false
      }
    },

    async setAutoHandleInbox(sessionId, enabled) {
      try {
        await api.request('session.setAutoHandleInbox', { sessionId, enabled })
        set((state) => ({
          sessions: state.sessions.map((session) =>
            session.sessionId === sessionId ? { ...session, autoHandleInbox: enabled } : session,
          ),
        }))
        return true
      } catch {
        return false
      }
    },
  }
}
