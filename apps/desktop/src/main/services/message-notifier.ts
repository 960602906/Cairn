/**
 * 跨会话消息系统通知（ADR-0067，ADR-0032）：只提醒目标会话，不在正文里放入消息内容。
 *
 * 每个目标会话按最小间隔合并通知；应用在前台或通知关闭时不发。点击通知打开目标会话。
 */
import {
  EventTypes,
  SessionMessageKinds,
  type EventEnvelope,
  type SessionMessageKind,
} from '@cairn/protocol'
import type { SessionEventService } from './event-service.js'

export interface SessionMessageNotification {
  readonly sessionId: string
  readonly title: string
  readonly body: string
}

export interface MessageNotifierOptions {
  readonly events: Pick<SessionEventService, 'subscribe'>
  readonly isForeground: () => boolean
  readonly enabled: () => boolean
  /** 目标会话的界面标题；不读消息正文。 */
  readonly sessionTitle: (sessionId: string) => string
  readonly notify: (notification: SessionMessageNotification) => void
  readonly format: (input: {
    readonly sessionId: string
    readonly sessionTitle: string
    readonly fromSessionId?: string
    readonly kind: SessionMessageKind
  }) => { readonly title: string; readonly body: string }
  readonly now?: () => number
  readonly minIntervalMs?: number
  readonly onError?: (error: unknown) => void
}

export interface MessageNotifier {
  close(): void
}

export const MESSAGE_NOTIFICATION_INTERVAL_MS = 15_000

export function createMessageNotifier(options: MessageNotifierOptions): MessageNotifier {
  const now = options.now ?? Date.now
  const interval = options.minIntervalMs ?? MESSAGE_NOTIFICATION_INTERVAL_MS
  const lastSent = new Map<string, number>()

  const unsubscribe = options.events.subscribe((sessionId, batch: readonly EventEnvelope[]) => {
    try {
      if (options.isForeground() || !options.enabled()) return
      for (const event of batch) {
        if (event.type !== EventTypes.SESSION_MESSAGE_RECEIVED) continue
        const payload = event.payload
        // 系统合并器消息（如冲突报告）不按来源会话提醒。
        if (payload.fromSessionId === undefined) continue
        const kind =
          payload.kind === SessionMessageKinds.REQUEST
            ? SessionMessageKinds.REQUEST
            : SessionMessageKinds.NOTE
        const at = now()
        const previous = lastSent.get(sessionId)
        if (previous !== undefined && at - previous < interval) return
        const sessionTitle = options.sessionTitle(sessionId)
        const text = options.format({
          sessionId,
          sessionTitle,
          fromSessionId: payload.fromSessionId,
          kind,
        })
        options.notify({ sessionId, title: text.title, body: text.body })
        lastSent.set(sessionId, at)
      }
    } catch (error) {
      options.onError?.(error)
    }
  })

  return {
    close() {
      unsubscribe()
      lastSent.clear()
    },
  }
}
