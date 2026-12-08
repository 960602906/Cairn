import type { Migration } from '../migrate.js'

/**
 * 自动修复功能移除（0.1.17）：删除监视、任务与用户状态表。
 *
 * 历史迁移与旧的 `kind='auto-fix'` 会话保留，避免升级时丢失对话记录；旧会话仍由会话列表过滤，
 * 不再由任何服务创建或执行。`autofix-worktrees` 目录不再使用，可由用户手动删除（其中可能包含
 * 未推送的旧修复，Cairn 不自动清理）。
 */
export const removeAutoFix: Migration = {
  version: 34,
  name: 'remove-auto-fix',
  up(db) {
    db.exec(`
      DROP TABLE IF EXISTS auto_fix_jobs;
      DROP TABLE IF EXISTS pull_request_watches;
      DROP TABLE IF EXISTS auto_fix_state;
      DROP TABLE IF EXISTS auto_fix_dismissals;
    `)
  },
}
