import type { Migration } from '../migrate.js'

/**
 * 统一声明式插件包（Plugin Bundle）元数据与按项目启停覆写表（ADR-0072，M16-01）。
 * 仅持久化插件元数据与内容哈希信任状态，绝不把插件资产复制进本地数据库。
 */
export const pluginBundles: Migration = {
  version: 50,
  name: 'plugin-bundles',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plugin_bundles (
        plugin_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        license TEXT,
        source_type TEXT NOT NULL CHECK (source_type IN ('local', 'archive', 'git')),
        source_ref TEXT NOT NULL,
        install_path TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        trusted_sha256 TEXT,
        trust_state TEXT NOT NULL CHECK (trust_state IN ('text_only', 'untrusted', 'trusted', 'hash_changed')),
        enabled_global INTEGER NOT NULL DEFAULT 1,
        installed_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_plugin_overrides (
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        plugin_id TEXT NOT NULL REFERENCES plugin_bundles(plugin_id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, plugin_id)
      )
    `)
  },
}
