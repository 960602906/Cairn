/**
 * `session.subscribe` 的投影快照解析（ADR-0064）。
 *
 * 只有快照不早于客户端已有的 `afterSeq` 时才可用；损坏或版本不匹配时删除并回退全量补发。
 * 读取、登记订阅由调用方在同一个同步步骤中完成，这里只负责组装补发结果。
 */
import { decodeSessionViewSnapshot, SESSION_VIEW_VERSION, type SessionView } from '@cairn/core'
import type { SessionViewSnapshotStore } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'

export function resolveSessionViewSnapshot(
  store: Pick<SessionViewSnapshotStore, 'get' | 'delete'> | undefined,
  sessionId: string,
  afterSeq: number,
): SessionView | undefined {
  const record = store?.get(sessionId)
  if (record === undefined || record.seq < afterSeq) return undefined
  const view = decodeSessionViewSnapshot({
    sessionId,
    seq: record.seq,
    version: record.version,
    payload: record.payload,
  })
  if (view === undefined) store?.delete(sessionId)
  return view
}

/** 组装 `session.subscribe` 的补发结果；快照命中时只返回它之后的事件。 */
export function buildSessionSubscriptionPayload(
  store: Pick<SessionViewSnapshotStore, 'get' | 'delete'> | undefined,
  events: Pick<SessionEventService, 'readAfter'>,
  sessionId: string,
  afterSeq: number,
) {
  const snapshot = resolveSessionViewSnapshot(store, sessionId, afterSeq)
  const backfill = events.readAfter(sessionId, snapshot?.lastSeq ?? afterSeq)
  const lastSeq = backfill.at(-1)?.seq ?? snapshot?.lastSeq ?? afterSeq
  return {
    events: backfill,
    lastSeq,
    ...(snapshot === undefined
      ? {}
      : {
          snapshot: {
            seq: snapshot.lastSeq,
            version: SESSION_VIEW_VERSION,
            view: snapshot,
          },
        }),
  }
}
