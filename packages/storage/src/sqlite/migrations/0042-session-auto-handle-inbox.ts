import type { Migration } from '../migrate.js'

function tryExec(db: Parameters<Migration['up']>[0], sql: string): void {
  try {
    db.exec(sql)
  } catch (error) {
    // 降级测试夹具可能已带新列；真实 v41 升级不会命中这里。其他错误继续抛出。
    if (error instanceof Error && /duplicate column name/i.test(error.message)) return
    throw error
  }
}

/**
 * 会话级自动处理跨会话请求（ADR-0067）：开启后，收到同项目的 `request` 消息且会话空闲时，
 * 主进程以无人值守方式自动发起一轮。默认关闭。
 */
export const sessionAutoHandleInbox: Migration = {
  version: 42,
  name: 'session-auto-handle-inbox',
  up(db) {
    tryExec(db, 'ALTER TABLE sessions ADD COLUMN auto_handle_inbox INTEGER NOT NULL DEFAULT 0')
  },
}
