import type { Migration } from '../migrate.js'

function tryExec(db: Parameters<Migration['up']>[0], sql: string): void {
  try {
    db.exec(sql)
  } catch {
    // 降级测试夹具可能已带新列；真实 v36 升级不会命中这里。
  }
}

/**
 * 记忆提议扩展：更正/遗忘提议的目标 id，以及用户拒绝后的内容墓碑（避免重复提取同一提案）。
 */
export const memoryProposals: Migration = {
  version: 37,
  name: 'memory-proposals',
  up(db) {
    tryExec(db, 'ALTER TABLE memory_entries ADD COLUMN corrects_memory_id TEXT')
    tryExec(db, 'ALTER TABLE memory_entries ADD COLUMN proposal_kind TEXT')
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_rejection_tombstones (
        scope TEXT NOT NULL,
        session_id TEXT,
        project_id TEXT,
        content_hash TEXT NOT NULL,
        rejected_at INTEGER NOT NULL,
        PRIMARY KEY (scope, session_id, project_id, content_hash)
      )`)
  },
}
