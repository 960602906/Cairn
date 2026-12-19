/** 内存存储：跨会话消息信箱（ADR-0067）。 */
import { SessionMessageStatuses } from '@cairn/protocol'
import type { CreateSessionMessageInput, SessionMessageRecord, Storage } from './types.js'
import { StorageError, StorageErrorCode } from './types.js'
import type { MemoryDeps } from './memory-state.js'

const MAX_MESSAGES_PER_QUERY = 200

/** 跨会话消息信箱（ADR-0067）：与 SQLite 仓储同契约，按 messageId 存储。 */
export function createMessagesStore(deps: MemoryDeps): Storage['messages'] {
  const record = (input: CreateSessionMessageInput, at: number): SessionMessageRecord => ({
    messageId: input.messageId,
    ...(input.fromSessionId === undefined ? {} : { fromSessionId: input.fromSessionId }),
    toSessionId: input.toSessionId,
    ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
    kind: input.kind,
    ...(input.title === undefined ? {} : { title: input.title }),
    content: input.content,
    status: SessionMessageStatuses.UNREAD,
    createdAt: at,
  })
  const limitOf = (limit: number | undefined): number =>
    Math.min(MAX_MESSAGES_PER_QUERY, Math.max(0, limit ?? 100))

  return {
    create(input) {
      const s = deps.live()
      if (input.fromSessionId !== undefined) deps.requireSession(input.fromSessionId)
      deps.requireSession(input.toSessionId)
      if (s.messages.has(input.messageId)) {
        throw new StorageError(StorageErrorCode.Conflict, { messageId: input.messageId })
      }
      const next = record(input, deps.now())
      s.messages.set(next.messageId, next)
      return deps.copy(next)
    },
    get(messageId) {
      const found = deps.live().messages.get(messageId)
      return found && deps.copy(found)
    },
    listInbox(sessionId, options = {}) {
      const limit = limitOf(options.limit)
      if (limit === 0) return []
      return [...deps.live().messages.values()]
        .filter((message) => message.toSessionId === sessionId)
        .filter((message) => options.status === undefined || message.status === options.status)
        .sort((a, b) => a.createdAt - b.createdAt || a.messageId.localeCompare(b.messageId))
        .slice(0, limit)
        .map(deps.copy)
    },
    listSent(sessionId, options = {}) {
      const limit = limitOf(options.limit)
      if (limit === 0) return []
      return [...deps.live().messages.values()]
        .filter((message) => message.fromSessionId === sessionId)
        .filter((message) => options.status === undefined || message.status === options.status)
        .sort((a, b) => b.createdAt - a.createdAt || b.messageId.localeCompare(a.messageId))
        .slice(0, limit)
        .map(deps.copy)
    },
    markRead(messageId) {
      const s = deps.live()
      const found = s.messages.get(messageId)
      if (!found) throw new StorageError(StorageErrorCode.NotFound, { messageId })
      if (found.status === SessionMessageStatuses.READ) return deps.copy(found)
      const next: SessionMessageRecord = {
        ...found,
        status: SessionMessageStatuses.READ,
        readAt: deps.now(),
      }
      s.messages.set(messageId, next)
      return deps.copy(next)
    },
  }
}
