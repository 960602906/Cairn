/**
 * 跨会话消息服务（ADR-0067）：同项目内的会话异步互发消息。
 *
 * - 渲染层与宿主工具（S-03）共用这里；主进程是唯一写入方，负责同项目寻址校验、落库与事件发布。
 * - 发送成功写入两条事件：发送方的 `session.message.sent` 与接收方的 `session.message.received`；
 *   接收方会话订阅者因此能实时收到消息。
 * - 不依赖 Electron；系统通知由活动中心/通知层按 ADR-0032 的策略消费事件，不在这里发。
 */
import { randomUUID } from 'node:crypto'
import {
  EventTypes,
  RpcError,
  type SessionMessage,
  type SessionMessageKind,
  type SessionMessageStatus,
} from '@cairn/protocol'
import type { SessionMessageRecord, Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'

export const SessionMessageErrorCode = {
  /** 消息或发送方会话不存在。 */
  NotFound: 'session_message.not_found',
  /** 目标会话不存在或已归档。 */
  TargetNotFound: 'session_message.target_not_found',
  /** 两个会话不属于同一项目。 */
  CrossProject: 'session_message.cross_project',
  /** 不能给自己发消息。 */
  SelfSend: 'session_message.self_send',
} as const

export interface SendSessionMessageParams {
  readonly fromSessionId: string
  readonly toSessionId: string
  readonly kind: SessionMessageKind
  readonly title?: string | undefined
  readonly content: string
  readonly replyToMessageId?: string | undefined
}

export interface ListSessionMessagesParams {
  readonly sessionId: string
  readonly status?: SessionMessageStatus | undefined
  readonly limit?: number | undefined
}

export interface SystemSessionMessageParams {
  readonly toSessionId: string
  readonly kind: SessionMessageKind
  readonly title?: string | undefined
  readonly content: string
}

export interface SessionMessageService {
  send(params: SendSessionMessageParams): { message: SessionMessage }
  /**
   * 系统合并器等系统来源写入消息（ADR-0067）：没有发起方会话，只向接收方推送 `received` 事件；
   * 目标校验与自动处理钩子和普通发送一致。
   */
  sendSystem(params: SystemSessionMessageParams): { message: SessionMessage }
  list(params: ListSessionMessagesParams): {
    inbox: SessionMessage[]
    sent: SessionMessage[]
  }
  markRead(params: { sessionId: string; messageId: string }): { message: SessionMessage }
}

export interface SessionMessageServiceOptions {
  readonly storage: Pick<Storage, 'sessions' | 'messages'>
  readonly events: Pick<SessionEventService, 'publish'>
  readonly createId?: () => string
  readonly now?: () => number
  /** 消息落库并发布事件之后调用（ADR-0067 自动处理开关在这里接入）。 */
  readonly onMessage?: (message: SessionMessageRecord) => void
}

export function createSessionMessageService(
  options: SessionMessageServiceOptions,
): SessionMessageService {
  const createId = options.createId ?? randomUUID
  const now = options.now ?? Date.now

  const requireSession = (sessionId: string) => {
    const session = options.storage.sessions.get(sessionId)
    if (!session) throw new RpcError(SessionMessageErrorCode.NotFound, { sessionId })
    return session
  }

  const requireTarget = (sessionId: string) => {
    const session = options.storage.sessions.get(sessionId)
    if (!session || session.archived) {
      throw new RpcError(SessionMessageErrorCode.TargetNotFound, { sessionId })
    }
    return session
  }

  return {
    send({ fromSessionId, toSessionId, kind, title, content, replyToMessageId }) {
      const from = requireSession(fromSessionId)
      const to = requireTarget(toSessionId)
      if (from.sessionId === to.sessionId) {
        throw new RpcError(SessionMessageErrorCode.SelfSend, { sessionId: fromSessionId })
      }
      if (from.projectId !== to.projectId) {
        throw new RpcError(SessionMessageErrorCode.CrossProject, {
          fromSessionId,
          toSessionId,
        })
      }
      const messageId = createId()
      options.storage.messages.create({
        messageId,
        fromSessionId,
        toSessionId,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
        kind,
        ...(title === undefined ? {} : { title }),
        content,
      })
      const message = options.storage.messages.get(messageId)!
      const ts = now()
      options.events.publish([
        {
          v: 1,
          sessionId: fromSessionId,
          runId: fromSessionId,
          ts,
          type: EventTypes.SESSION_MESSAGE_SENT,
          payload: {
            messageId,
            toSessionId,
            kind,
            ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
            ...(title === undefined ? {} : { title }),
            content,
          },
        },
        {
          v: 1,
          sessionId: toSessionId,
          runId: toSessionId,
          ts,
          type: EventTypes.SESSION_MESSAGE_RECEIVED,
          payload: {
            messageId,
            fromSessionId,
            kind,
            ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
            ...(title === undefined ? {} : { title }),
            content,
          },
        },
      ])
      options.onMessage?.(message)
      return { message }
    },

    sendSystem({ toSessionId, kind, title, content }) {
      const to = requireTarget(toSessionId)
      const messageId = createId()
      options.storage.messages.create({
        messageId,
        toSessionId,
        kind,
        ...(title === undefined ? {} : { title }),
        content,
      })
      const message = options.storage.messages.get(messageId)!
      options.events.publish([
        {
          v: 1,
          sessionId: to.sessionId,
          runId: to.sessionId,
          ts: now(),
          type: EventTypes.SESSION_MESSAGE_RECEIVED,
          payload: {
            messageId,
            kind,
            ...(title === undefined ? {} : { title }),
            content,
          },
        },
      ])
      options.onMessage?.(message)
      return { message }
    },

    list({ sessionId, status, limit }) {
      requireSession(sessionId)
      const query = {
        ...(status === undefined ? {} : { status }),
        ...(limit === undefined ? {} : { limit }),
      }
      return {
        inbox: options.storage.messages.listInbox(sessionId, query),
        sent: options.storage.messages.listSent(sessionId, query),
      }
    },

    markRead({ sessionId, messageId }) {
      requireSession(sessionId)
      const record = options.storage.messages.get(messageId)
      if (!record || record.toSessionId !== sessionId) {
        throw new RpcError(SessionMessageErrorCode.NotFound, { sessionId, messageId })
      }
      const message = options.storage.messages.markRead(messageId)
      options.events.publish([
        {
          v: 1,
          sessionId,
          runId: sessionId,
          ts: now(),
          type: EventTypes.SESSION_MESSAGE_READ,
          payload: { messageId },
        },
      ])
      return { message }
    },
  }
}
