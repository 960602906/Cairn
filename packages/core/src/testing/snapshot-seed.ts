/**
 * 为合成夹具写入会话投影快照（ADR-0064），模拟「历史会话已跑完并持久化快照」。
 *
 * e2e 的 `long-session` 夹具不含真实 Agent 轮次结束回调，不会自动生成快照；
 * 性能度量需要快照路径，因此在写库后补一份与事件日志一致的投影缓存。
 */
import {
  createSessionView,
  decodeSessionViewSnapshot,
  encodeSessionView,
  reduceSessionEvents,
  SESSION_VIEW_VERSION,
} from '../session-view.js'
import type { SynthDataset } from './synth.js'

export interface SessionViewSnapshotRecord {
  readonly sessionId: string
  readonly seq: number
  readonly version: number
  readonly payload: string
}

type SnapshotStore = {
  save(record: SessionViewSnapshotRecord): unknown
}

/** 对每个会话做全量归约并写入 `session_view_snapshots`。 */
export function seedSessionViewSnapshots(store: SnapshotStore, dataset: SynthDataset): void {
  for (const session of dataset.sessions) {
    const view = reduceSessionEvents(createSessionView(session.sessionId), session.events)
    store.save({
      sessionId: session.sessionId,
      seq: view.lastSeq,
      version: SESSION_VIEW_VERSION,
      payload: encodeSessionView(view),
    })
  }
}

/** 测试与脚本用：确认存储里的快照可被解码。 */
export function assertStoredSnapshotValid(
  store: { get(sessionId: string): SessionViewSnapshotRecord | undefined },
  sessionId: string,
): boolean {
  const record = store.get(sessionId)
  if (record === undefined) return false
  return (
    decodeSessionViewSnapshot({
      sessionId,
      seq: record.seq,
      version: record.version,
      payload: record.payload,
    }) !== undefined
  )
}
