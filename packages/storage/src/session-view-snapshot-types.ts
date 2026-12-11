/**
 * 会话投影快照的存储类型（ADR-0064）。
 *
 * 从 `types.ts` 拆出，避免已经超过文件大小门槛的 `types.ts` 继续增长。
 */

/**
 * 某个已持久化事件时点的 `SessionView` 序列化结果。每个会话只保留最新一份；
 * `payload` 由调用方用 `encodeSessionView` 生成，存储层不解析。
 */
export interface SessionViewSnapshotRecord {
  readonly sessionId: string
  readonly seq: number
  readonly version: number
  readonly payload: string
  readonly createdAt: number
}

export interface SaveSessionViewSnapshotInput {
  readonly sessionId: string
  readonly seq: number
  readonly version: number
  readonly payload: string
}

export interface SessionViewSnapshotStore {
  /** 不存在时返回 `undefined`。 */
  get(sessionId: string): SessionViewSnapshotRecord | undefined
  /** 写入或覆盖该会话的快照；会话不存在时报 `storage.not_found`。 */
  save(input: SaveSessionViewSnapshotInput): SessionViewSnapshotRecord
  /** 删除快照；不存在时静默返回。 */
  delete(sessionId: string): void
}
