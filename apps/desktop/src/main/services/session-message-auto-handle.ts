/**
 * 跨会话请求自动处理（ADR-0067，S-05）：
 *
 * - 目标会话开启 `autoHandleInbox`、收到 `kind: 'request'` 消息且当前空闲时，
 *   先把消息标为已读，再以无人值守方式发起一轮（复用 `promptScheduled` 语义）。
 * - 关闭开关、不是请求、会话忙碌时不发起；消息留在收件箱，下一轮由宿主注入上下文。
 * - 自动运行产生的审批仍按既有无人值守规则判定，不会静默放行写操作。
 */
import type { SessionMessageRecord, Storage } from '@cairn/storage'
import type { SessionMessageService } from './session-message-service.js'

export interface AutoHandleInboxDeps {
  readonly storage: Pick<Storage, 'sessions'>
  readonly messages: Pick<SessionMessageService, 'markRead'>
  readonly isBusy: (sessionId: string) => boolean
  readonly promptUnattended: (sessionId: string, text: string) => unknown
  readonly onError?: (error: unknown) => void
}

/** 自动发起无人值守轮时给模型的输入：带上来信会话与消息 id，方便回复与溯源。 */
export function autoHandlePrompt(
  message: Pick<SessionMessageRecord, 'messageId' | 'title' | 'content'> & {
    readonly fromSessionId?: string
  },
  fromTitle?: string,
): string {
  const sender = fromTitle?.trim() || message.fromSessionId
  const origin =
    sender === undefined
      ? `the system merger (messageId: ${message.messageId})`
      : `another session (${sender}, messageId: ${message.messageId})`
  return [
    `Message from ${origin}:`,
    ...(message.title?.trim() ? [`Title: ${message.title.trim()}`] : []),
    '',
    message.content,
  ].join('\n')
}

export function createAutoHandleInbox(
  deps: AutoHandleInboxDeps,
): (message: SessionMessageRecord) => void {
  return (message) => {
    if (message.kind !== 'request') return
    const target = deps.storage.sessions.get(message.toSessionId)
    if (!target?.autoHandleInbox) return
    if (deps.isBusy(message.toSessionId)) return
    try {
      deps.messages.markRead({ sessionId: message.toSessionId, messageId: message.messageId })
    } catch (error) {
      // 标记已读失败就不自动运行，避免重复处理同一条请求。
      deps.onError?.(error)
      return
    }
    try {
      const from =
        message.fromSessionId === undefined
          ? undefined
          : deps.storage.sessions.get(message.fromSessionId)
      deps.promptUnattended(message.toSessionId, autoHandlePrompt(message, from?.title))
    } catch (error) {
      deps.onError?.(error)
    }
  }
}
