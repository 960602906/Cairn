/** 文件改动存储类型（M11-06 从 types.ts 拆出）。 */
import type { FileChangeKind, FileChangeStatus, FileHunk } from '@cairn/protocol'

// ---------- 文件改动 ----------

/**
 * 改动中的一个 diff 块（架构 §14.2 `hunks`）。
 * 按块撤销（M3-06）后，块可以单独处于 `reverted`；所属改动要等每一块都撤销才变为 `reverted`。
 */
export interface HunkRecord extends FileHunk {
  readonly status: FileChangeStatus
}

/**
 * 文件改动记录（M1-08b，架构 §14.2 `file_changes`）。前后内容在 blob 存储中，这里只保存哈希：
 * `create` 没有 `beforeHash`，`delete` 没有 `afterHash`。
 */
export interface FileChangeRecord {
  readonly changeId: string
  readonly sessionId: string
  readonly runId?: string
  readonly turnId?: string
  readonly toolCallId?: string
  /** 相对工作区根目录的路径，`/` 分隔。 */
  readonly path: string
  readonly kind: FileChangeKind
  readonly beforeHash?: string
  readonly afterHash?: string
  /** 撤销产生的改动：被撤销的改动 id。 */
  readonly revertOf?: string
  readonly status: FileChangeStatus
  readonly added: number
  readonly removed: number
  readonly hunks: readonly HunkRecord[]
  readonly createdAt: number
}

export interface CreateFileChangeInput {
  readonly changeId: string
  readonly sessionId: string
  readonly runId?: string
  readonly turnId?: string
  readonly toolCallId?: string
  readonly path: string
  readonly kind: FileChangeKind
  readonly beforeHash?: string
  readonly afterHash?: string
  readonly revertOf?: string
  readonly added: number
  readonly removed: number
  readonly hunks: readonly FileHunk[]
}

export interface FileChangeStore {
  /** 状态为 `pending`。会话不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。 */
  create(input: CreateFileChangeInput): FileChangeRecord
  get(changeId: string): FileChangeRecord | undefined
  /** 会话的全部改动，按记录的先后顺序。 */
  list(sessionId: string): FileChangeRecord[]
  /** 改动及其全部块的状态。不存在时报 `storage.not_found`。 */
  setStatus(changeId: string, status: FileChangeStatus): FileChangeRecord
  /**
   * 只改一块的状态（M3-06）。每一块都变为 `reverted` 时，改动状态也变为 `reverted`；
   * 从已撤销的改动里把一块改回非 `reverted` 时，改动状态回到 `pending`。
   * 改动或块不存在时报 `storage.not_found`。
   */
  setHunkStatus(changeId: string, hunkIndex: number, status: FileChangeStatus): FileChangeRecord
}
