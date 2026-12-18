/**
 * 跨会话消息（ADR-0067）：同项目内的会话之间异步互发消息。
 *
 * 消息是定向的：`fromSessionId` → `toSessionId`，可带 `replyToMessageId` 组成回复链；
 * `kind` 区分普通通知与请求（请求可被目标会话的自动处理开关消费）。只保存 `unread` / `read`，
 * 收件箱查询与事件投影分别由存储与事件日志提供。
 */
import { z } from 'zod'
import { Id, Timestamp } from './common.js'
import { SessionMessageKinds, SessionMessageStatuses } from './constants.js'

/** 消息标题与正文的长度上限（协议、存储与工具共用）。 */
export const SESSION_MESSAGE_TITLE_MAX = 200
export const SESSION_MESSAGE_CONTENT_MAX = 4_000

/** 消息种类：普通通知，或希望目标会话处理/回复的请求。 */
export const SessionMessageKind = z.enum([SessionMessageKinds.NOTE, SessionMessageKinds.REQUEST])
export type SessionMessageKind = z.infer<typeof SessionMessageKind>

/** 消息状态：未读 / 已读。 */
export const SessionMessageStatus = z.enum([
  SessionMessageStatuses.UNREAD,
  SessionMessageStatuses.READ,
])
export type SessionMessageStatus = z.infer<typeof SessionMessageStatus>

/** 一条跨会话消息。 */
export const SessionMessage = z.object({
  messageId: Id,
  /** 发起方会话；系统合并器写入的冲突报告没有发起方。 */
  fromSessionId: Id.optional(),
  toSessionId: Id,
  /** 回复某条消息时指向它。 */
  replyToMessageId: Id.optional(),
  kind: SessionMessageKind,
  /** 简短标题；没有时界面按内容摘要展示。 */
  title: z.string().min(1).max(SESSION_MESSAGE_TITLE_MAX).optional(),
  content: z.string().min(1).max(SESSION_MESSAGE_CONTENT_MAX),
  status: SessionMessageStatus,
  createdAt: Timestamp,
  readAt: Timestamp.optional(),
})
export type SessionMessage = z.infer<typeof SessionMessage>
