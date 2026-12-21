import type { Migration } from '../migrate.js'

/**
 * 项目级 Hooks 配置哈希信任表（M14 H-02）：
 * 按 `(project_id, config_rel_path)` 持久化用户显式信任的 `.cairn/hooks.json` 的 SHA-256 哈希。
 * 配置文件任意 1 字节变化都会使旧信任失效；项目删除时由外键级联清理。
 */
export const projectHookTrust: Migration = {
  version: 47,
  name: 'project-hook-trust',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_hook_trust (
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        config_rel_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('trusted', 'untrusted')),
        decided_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, config_rel_path)
      )
    `)
    db.exec(
      'CREATE INDEX IF NOT EXISTS project_hook_trust_by_project ON project_hook_trust (project_id, config_rel_path)',
    )
  },
}
