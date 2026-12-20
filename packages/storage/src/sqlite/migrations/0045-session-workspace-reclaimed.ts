import type { Migration } from '../migrate.js'

function tryExec(db: Parameters<Migration['up']>[0], sql: string): void {
  try {
    db.exec(sql)
  } catch (error) {
    // 降级测试夹具可能已带新列；真实 v44 升级不会命中这里。其他错误继续抛出。
    if (error instanceof Error && /duplicate column name/i.test(error.message)) return
    throw error
  }
}

/**
 * 会话级独立工作区是否已被自动回收：回收前先保存快照，再次打开/继续会话时按快照恢复。
 * 只记录状态，不改变标题、归档与置顶。
 */
export const sessionWorkspaceReclaimed: Migration = {
  version: 45,
  name: 'session-workspace-reclaimed',
  up(db) {
    tryExec(db, 'ALTER TABLE sessions ADD COLUMN workspace_reclaimed INTEGER NOT NULL DEFAULT 0')
  },
}
