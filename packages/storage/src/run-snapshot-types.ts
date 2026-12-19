/**
 * 运行上下文快照的存储类型（ADR-0033）。
 *
 * 从 `types.ts` 拆出，避免已经超过文件大小门槛的 `types.ts` 继续增长。
 */

/**
 * 一次模型调用前的上下文快照。`data` 是已解析的 `RunSnapshot` JSON；写入方负责脱敏与截断。
 * 每个运行最多保留最近 20 份。
 */
export interface RunSnapshotRecord {
  readonly snapshotId: string
  readonly sessionId: string
  readonly runId: string
  readonly parentRunId?: string
  readonly turnId?: string
  readonly stepId?: string
  readonly createdAt: number
  readonly tokens: number
  readonly data: unknown
}

export interface AddRunSnapshotInput {
  readonly snapshotId: string
  readonly sessionId: string
  readonly runId: string
  readonly parentRunId?: string
  readonly turnId?: string
  readonly stepId?: string
  readonly tokens: number
  readonly data: unknown
}

export interface RunSnapshotStore {
  /** 会话不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。 */
  add(input: AddRunSnapshotInput): RunSnapshotRecord
  /** 按时间从旧到新；`limit` 默认 20。 */
  list(runId: string, limit?: number): RunSnapshotRecord[]
}
