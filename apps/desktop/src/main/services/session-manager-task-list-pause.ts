/**
 * 根轮次中断后把待办列表里仍为进行中的项写回 pending，避免下次运行显示过期状态。
 */
import { taskListPauseInProgressUpdates, type SessionView } from '@cairn/core'
import type { EventEnvelope, UnsequencedEvent } from '@cairn/protocol'
import type { SessionEventService } from './event-service.js'
import { EventTypes } from '@cairn/protocol'

type UnsequencedHeader = Omit<UnsequencedEvent, 'type' | 'payload'>

export function publishPendingTaskItemsAfterRootInterrupt(
  events: Pick<SessionEventService, 'publish'>,
  getView: (sessionId: string) => SessionView | undefined,
  header: (sessionId: string, runId: string) => UnsequencedHeader,
  publishing: { readonly current: boolean; setCurrent(value: boolean): void },
  sessionId: string,
  batch: readonly EventEnvelope[],
): void {
  if (publishing.current) return
  const interrupted = batch.find(
    (event) =>
      event.sessionId === sessionId &&
      event.parentRunId === undefined &&
      (event.type === EventTypes.TURN_ABORTED || event.type === EventTypes.TURN_FAILED),
  )
  if (interrupted === undefined) return
  const current = getView(sessionId)
  if (!current) return
  const pauses = taskListPauseInProgressUpdates(current)
  if (pauses.length === 0) return
  const extras: UnsequencedEvent[] = pauses.map(({ listId, itemId }) => ({
    ...header(sessionId, interrupted.runId),
    ...(interrupted.turnId === undefined ? {} : { turnId: interrupted.turnId }),
    type: EventTypes.TASKLIST_ITEM_UPDATED,
    payload: { listId, itemId, status: 'pending' },
  }))
  publishing.setCurrent(true)
  try {
    events.publish(extras)
  } finally {
    publishing.setCurrent(false)
  }
}
