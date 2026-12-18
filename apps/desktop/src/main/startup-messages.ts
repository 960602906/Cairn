/**
 * 主进程跨会话消息子系统装配（ADR-0067）：消息服务 + 自动处理开关接线。
 *
 * `attachAutoHandle` 在会话管理器创建之后调用，把空闲会话的无人值守入口接上；
 * 在此之前收到的消息只落库与记事件。
 */
import type { SessionMessageRecord, Storage } from '@cairn/storage'
import type { SessionEventService } from './services/event-service.js'
import { createAutoHandleInbox } from './services/session-message-auto-handle.js'
import {
  createSessionMessageService,
  type SessionMessageService,
} from './services/session-message-service.js'

export interface StartupMessages {
  readonly service: SessionMessageService
  attachAutoHandle(
    sessions: {
      isBusy(sessionId: string): boolean
      promptScheduled(sessionId: string, text: string): unknown
    },
    onError: (error: unknown) => void,
  ): void
}

export function createStartupMessages(deps: {
  readonly storage: Storage
  readonly events: SessionEventService
}): StartupMessages {
  const ref: { handle?: (message: SessionMessageRecord) => void } = {}
  const service = createSessionMessageService({
    storage: deps.storage,
    events: deps.events,
    onMessage: (message) => ref.handle?.(message),
  })
  return {
    service,
    attachAutoHandle(sessions, onError) {
      ref.handle = createAutoHandleInbox({
        storage: deps.storage,
        messages: service,
        isBusy: (sessionId) => sessions.isBusy(sessionId),
        promptUnattended: (sessionId, text) => sessions.promptScheduled(sessionId, text),
        onError,
      })
    },
  }
}
