import type { Migration } from '../migrate.js'

/**
 * 项目级 Worktree 生命周期脚本配置哈希信任表（M15-04）：
 * 按 `(project_id, config_rel_path)` 持久化用户显式信任的 `.cairn/worktree.json` 的 SHA-256 哈希。
 * 配置文件任意 1 字节变化都会使旧信任失效；项目删除时由外键级联清理。
 */
export const projectWorktreeScriptTrust: Migration = {
  version: 48,
  name: 'project-worktree-script-trust',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_worktree_script_trust (
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        config_rel_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('trusted', 'untrusted')),
        decided_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, config_rel_path)
      )
    `)
    db.exec(
      'CREATE INDEX IF NOT EXISTS project_worktree_script_trust_by_project ON project_worktree_script_trust (project_id, config_rel_path)',
    )
  },
}
