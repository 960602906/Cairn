import type { Migration } from '../migrate.js'

function tryExec(db: Parameters<Migration['up']>[0], sql: string): void {
  try {
    db.exec(sql)
  } catch (error) {
    // 降级测试夹具可能已带新列；真实 v43 升级不会命中这里。其他错误继续抛出。
    if (error instanceof Error && /duplicate column name/i.test(error.message)) return
    throw error
  }
}

/**
 * 项目按需规则开关与 `CLAUDE.md` 兼容模式（M14 R-02）：
 * - `read_scoped_rules` 默认开启（1）；
 * - `claude_compat_mode` 默认 `'fallback'`（无 `AGENTS.md` 时自动回退读取 `CLAUDE.md`）。
 */
export const projectRulesSettings: Migration = {
  version: 44,
  name: 'project-rules-settings',
  up(db) {
    tryExec(db, 'ALTER TABLE projects ADD COLUMN read_scoped_rules INTEGER NOT NULL DEFAULT 1')
    tryExec(
      db,
      "ALTER TABLE projects ADD COLUMN claude_compat_mode TEXT NOT NULL DEFAULT 'fallback'",
    )
  },
}
