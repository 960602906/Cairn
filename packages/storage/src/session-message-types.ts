/**
 * 跨会话消息存储类型（ADR-0067）。
 *
 * 从 `types.ts` 拆出，避免主类型文件超过文件大小门禁；业务代码仍从 `@cairn/storage` 入口使用。
 */
import type { SessionMessageKind, SessionMessageStatus } from '@cairn/protocol'

export interface SessionMessageRecord {
  readonly messageId: string
  /** 发起方会话；系统合并器写入的消息（如冲突报告）没有发起方。 */
  readonly fromSessionId?: string
  readonly toSessionId: string
  readonly replyToMessageId?: string
  readonly kind: SessionMessageKind
  readonly title?: string
  readonly content: string
  readonly status: SessionMessageStatus
  readonly createdAt: number
  readonly readAt?: number
}

export interface CreateSessionMessageInput {
  readonly messageId: string
  /** 省略表示系统来源（ADR-0067 冲突报告）；给出时必须存在。 */
  readonly fromSessionId?: string
  readonly toSessionId: string
  readonly replyToMessageId?: string
  readonly kind: SessionMessageKind
  readonly title?: string
  readonly content: string
}

export interface ListSessionMessagesOptions {
  readonly status?: SessionMessageStatus
  readonly limit?: number
}

export interface SessionMessageStore {
  /** 发送方或接收方不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。 */
  create(input: CreateSessionMessageInput): SessionMessageRecord
  get(messageId: string): SessionMessageRecord | undefined
  /** 接收方会话的收件箱，按创建顺序（最早在前）。 */
  listInbox(sessionId: string, options?: ListSessionMessagesOptions): SessionMessageRecord[]
  /** 发送方会话的发件记录，按创建时间倒序（最近在前）。 */
  listSent(sessionId: string, options?: ListSessionMessagesOptions): SessionMessageRecord[]
  /** 标记为已读；已经已读时原样返回。不存在时报 `storage.not_found`。 */
  markRead(messageId: string): SessionMessageRecord
}
