import type { Migration } from '../migrate.js'

/**
 * 自动修复的用户状态（M8-02）：暂停开关与“用户主动停止”的监视。
 *
 * - 之前 `paused` 与 `dismissedPrs` 只在进程内存里：重启后暂停被忘记，用户删掉的监视又会被后台
 *   自动发现加回来。这里落库，重启后保持。
 * - `auto_fix_state` 是单行表（`id = 1`），默认未暂停；`auto_fix_dismissals` 按服务生成的键记录，
 *   键同时覆盖 PR 与纯 Git 分支。
 */
export const autoFixUserState: Migration = {
  version: 32,
  name: 'auto-fix-user-state',
  up(db) {
    db.exec(`
      CREATE TABLE auto_fix_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        paused INTEGER NOT NULL DEFAULT 0
      );

      INSERT INTO auto_fix_state (id, paused) VALUES (1, 0);

      CREATE TABLE auto_fix_dismissals (
        key TEXT PRIMARY KEY,
        dismissed_at INTEGER NOT NULL
      );
    `)
  },
}
