import { z } from 'zod'
import { Id } from '../../common.js'
import {
  SESSION_MESSAGE_CONTENT_MAX,
  SESSION_MESSAGE_TITLE_MAX,
  SessionMessage,
  SessionMessageKind,
  SessionMessageStatus,
} from '../../session-messages.js'

/**
 * 跨会话消息的渲染进程命令（ADR-0067）。
 *
 * 发送方与接收方都必须属于同一项目；`fromSessionId` 是发起消息的会话。
 * 消息落库后经 `session.message.sent` / `session.message.received` 事件推送给对应会话。
 */
export const messagesRequests = {
  'session.message.send': {
    params: z.object({
      fromSessionId: Id,
      toSessionId: Id,
      kind: SessionMessageKind,
      title: z.string().min(1).max(SESSION_MESSAGE_TITLE_MAX).optional(),
      content: z.string().min(1).max(SESSION_MESSAGE_CONTENT_MAX),
      replyToMessageId: Id.optional(),
    }),
    result: z.object({ message: SessionMessage }),
  },
  'session.message.list': {
    params: z.object({
      sessionId: Id,
      status: SessionMessageStatus.optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    result: z.object({
      inbox: z.array(SessionMessage),
      sent: z.array(SessionMessage),
    }),
  },
  'session.message.read': {
    params: z.object({ sessionId: Id, messageId: Id }),
    result: z.object({ message: SessionMessage }),
  },
}
