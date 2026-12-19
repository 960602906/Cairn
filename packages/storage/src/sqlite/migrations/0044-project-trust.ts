import type { Migration } from '../migrate.js'

/**
 * 项目信任状态（ADR-0068，M13-03）：新项目与历史项目默认 `unknown`（未信任），
 * 首次打开时由用户显式确认后才设为 `trusted`；`untrusted` 表示用户主动撤销信任。
 * 项目级可执行配置（Hooks、项目 Agent）必须受该状态门控。
 */
export const projectTrust: Migration = {
  version: 44,
  name: 'project-trust',
  up(db) {
    const columns = db.query<{ name: string }>('PRAGMA table_info(projects)')
    if (columns.some((column) => column.name === 'trust_state')) return
    db.exec(`
      ALTER TABLE projects ADD COLUMN trust_state TEXT NOT NULL DEFAULT 'unknown'
        CHECK (trust_state IN ('unknown', 'untrusted', 'trusted'));
    `)
  },
}
