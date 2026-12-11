/**
 * `session.subscribe` 的投影快照解析（ADR-0064）。
 *
 * 只有快照不早于客户端已有的 `afterSeq` 时才可用；损坏或版本不匹配时删除并回退全量补发。
 * 读取、登记订阅由调用方在同一个同步步骤中完成，这里只负责组装补发结果。
 */
import { decodeSessionViewSnapshot } from '@cairn/core'
import { logSessionSubscribePerf } from './renderer-gateway-perf.js'
import { packSnapshotPayloadForIpc } from './snapshot-payload-ipc.js'
import type { SessionViewSnapshotStore } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'

export function resolveSessionViewSnapshot(
  store: Pick<SessionViewSnapshotStore, 'get' | 'delete'> | undefined,
  sessionId: string,
  afterSeq: number,
): { readonly seq: number; readonly version: number; readonly payload: string } | undefined {
  const record = store?.get(sessionId)
  if (record === undefined || record.seq < afterSeq) return undefined
  // 客户端已追到该 seq：只回元数据。无需解压/校验 payload（快照只是缓存，事件日志才是事实来源）。
  if (afterSeq >= record.seq) {
    return { seq: record.seq, version: record.version, payload: '' }
  }
  const view = decodeSessionViewSnapshot({
    sessionId,
    seq: record.seq,
    version: record.version,
    payload: record.payload,
  })
  if (view === undefined) {
    store?.delete(sessionId)
    return undefined
  }
  return { seq: record.seq, version: record.version, payload: record.payload }
}

/** 客户端已追到快照 seq 时不再通过 IPC 发送整份 payload。 */
export function packSnapshotForSubscribe(
  snapshot: { readonly seq: number; readonly version: number; readonly payload: string },
  afterSeq: number,
) {
  if (afterSeq >= snapshot.seq) {
    return { seq: snapshot.seq, version: snapshot.version }
  }
  return {
    seq: snapshot.seq,
    version: snapshot.version,
    ...packSnapshotPayloadForIpc(snapshot.payload),
  }
}

/** 组装 `session.subscribe` 的补发结果；快照命中时只返回它之后的事件。 */
export function buildSessionSubscriptionPayload(
  store: Pick<SessionViewSnapshotStore, 'get' | 'delete'> | undefined,
  events: Pick<SessionEventService, 'readAfter'>,
  sessionId: string,
  afterSeq: number,
) {
  const perfT0 = process.env.CAIRN_PERF === '1' ? performance.now() : 0
  const snapshot = resolveSessionViewSnapshot(store, sessionId, afterSeq)
  const backfill = events.readAfter(sessionId, snapshot?.seq ?? afterSeq)
  const lastSeq = backfill.at(-1)?.seq ?? snapshot?.seq ?? afterSeq
  const payload = {
    events: backfill,
    lastSeq,
    ...(snapshot === undefined ? {} : { snapshot: packSnapshotForSubscribe(snapshot, afterSeq) }),
  }
  if (perfT0) logSessionSubscribePerf(sessionId, payload, perfT0)
  return payload
}
