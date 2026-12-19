/**
 * 跨会话消息仓储（ADR-0067）：`session_messages` 表的增查与已读收敛。
 *
 * 只负责持久化；同项目寻址、内容上限与事件发布由主进程消息服务在写入前完成。
 * 删除会话时消息经外键级联删除，仓储不自行清理。
 */
import { SessionMessageStatuses } from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type CreateSessionMessageInput,
  type SessionMessageRecord,
  type Storage,
} from '../../types.js'
import type { SqliteContext } from './context.js'
import { toSessionMessage, type SessionMessageRow } from './row-mappers.js'

const MAX_MESSAGES_PER_QUERY = 200

/** 跨会话消息（公开签名见 `Storage`）。 */
export function createMessagesStore({
  db,
  now,
  sessionExists,
}: SqliteContext): Pick<Storage, 'messages'> {
  const q = {
    messageById: db.prepare<[string], SessionMessageRow>(
      'SELECT * FROM session_messages WHERE message_id = ?',
    ),
    inbox: db.prepare<
      { sessionId: string; status: string | null; limit: number },
      SessionMessageRow
    >(
      `SELECT * FROM session_messages
       WHERE to_session_id = @sessionId
         AND (@status IS NULL OR status = @status)
       ORDER BY created_at ASC, message_id ASC
       LIMIT @limit`,
    ),
    sent: db.prepare<
      { sessionId: string; status: string | null; limit: number },
      SessionMessageRow
    >(
      `SELECT * FROM session_messages
       WHERE from_session_id = @sessionId
         AND (@status IS NULL OR status = @status)
       ORDER BY created_at DESC, message_id DESC
       LIMIT @limit`,
    ),
    insertMessage: db.prepare(
      `INSERT INTO session_messages
         (message_id, from_session_id, to_session_id, reply_to_message_id, kind, title, content,
          status, created_at, read_at)
       VALUES (@messageId, @fromSessionId, @toSessionId, @replyToMessageId, @kind, @title, @content,
          '${SessionMessageStatuses.UNREAD}', @createdAt, NULL)`,
    ),
    setMessageRead: db.prepare(
      `UPDATE session_messages SET status = '${SessionMessageStatuses.READ}', read_at = @at WHERE message_id = @messageId`,
    ),
  }

  const limitOf = (limit: number | undefined): number =>
    Math.min(MAX_MESSAGES_PER_QUERY, Math.max(0, limit ?? 100))

  const create = db.transaction((input: CreateSessionMessageInput): SessionMessageRecord => {
    if (input.fromSessionId !== undefined && !sessionExists(input.fromSessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { fromSessionId: input.fromSessionId })
    }
    if (!sessionExists(input.toSessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { toSessionId: input.toSessionId })
    }
    if (q.messageById.get(input.messageId)) {
      throw new StorageError(StorageErrorCode.Conflict, { messageId: input.messageId })
    }
    q.insertMessage.run({
      messageId: input.messageId,
      fromSessionId: input.fromSessionId ?? null,
      toSessionId: input.toSessionId,
      replyToMessageId: input.replyToMessageId ?? null,
      kind: input.kind,
      title: input.title ?? null,
      content: input.content,
      createdAt: now(),
    })
    return toSessionMessage(q.messageById.get(input.messageId)!)
  })

  return {
    messages: {
      create: (input) => create(input),
      get(messageId) {
        const row = q.messageById.get(messageId)
        return row && toSessionMessage(row)
      },
      listInbox(sessionId, options = {}) {
        const limit = limitOf(options.limit)
        if (limit === 0) return []
        return q.inbox
          .all({ sessionId, status: options.status ?? null, limit })
          .map(toSessionMessage)
      },
      listSent(sessionId, options = {}) {
        const limit = limitOf(options.limit)
        if (limit === 0) return []
        return q.sent
          .all({ sessionId, status: options.status ?? null, limit })
          .map(toSessionMessage)
      },
      markRead(messageId) {
        const row = q.messageById.get(messageId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { messageId })
        if (row.status === SessionMessageStatuses.READ) return toSessionMessage(row)
        q.setMessageRead.run({ messageId, at: now() })
        return toSessionMessage(q.messageById.get(messageId)!)
      },
    },
  }
}
