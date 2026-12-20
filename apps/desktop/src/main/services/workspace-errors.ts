/**
 * 隔离工作区错误码（独立文件，供路径工具与主服务共用，避免循环依赖）。
 */
export const WorkspaceErrorCode = {
  /** 参数无效（id 不安全、路径不是绝对路径、提交 id 格式错误等）。 */
  Invalid: 'workspace.invalid',
  /** 超过并发上限或磁盘配额。 */
  Limit: 'workspace.limit',
  /** 创建或清理失败。 */
  Failed: 'workspace.failed',
  /** 会话工作区已被回收，但找不到可恢复的快照。 */
  SnapshotMissing: 'workspace.snapshot_missing',
  /** 从快照恢复会话工作区失败。 */
  RestoreFailed: 'workspace.restore_failed',
} as const

export class WorkspaceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly params: Readonly<Record<string, string | number>> = {},
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'WorkspaceError'
  }
}
