/**
 * 定时任务独立 worktree 开关（M13）：`scheduled_tasks` 增加 `worktree` 列，默认 0（主工作区）。
 */
import type { Migration } from '../migrate.js'

export const scheduledTaskWorktree: Migration = {
  version: 38,
  name: 'scheduled-task-worktree',
  up(db) {
    try {
      db.exec(`ALTER TABLE scheduled_tasks ADD COLUMN worktree INTEGER NOT NULL DEFAULT 0;`)
    } catch {
      // 降级测试夹具可能已带新列；真实 v37 升级不会命中这里。
    }
  },
}
