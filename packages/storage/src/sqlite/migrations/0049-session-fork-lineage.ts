import type { Migration } from '../migrate.js'

function tryExec(db: Parameters<Migration['up']>[0], sql: string): void {
  try {
    db.exec(sql)
  } catch (error) {
    if (error instanceof Error && /duplicate column name/i.test(error.message)) return
    throw error
  }
}

/**
 * 会话分支（Session Fork）血缘字段（M15-05）：
 * 在 `sessions` 表新增可空列 `forked_from_session_id`（外键 `ON DELETE SET NULL`，删除父会话不破坏子分支独立性）、
 * `forked_from_seq` 与 `forked_from_turn_id`。
 */
export const sessionForkLineage: Migration = {
  version: 49,
  name: 'session-fork-lineage',
  up(db) {
    tryExec(
      db,
      'ALTER TABLE sessions ADD COLUMN forked_from_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL',
    )
    tryExec(db, 'ALTER TABLE sessions ADD COLUMN forked_from_seq INTEGER')
    tryExec(db, 'ALTER TABLE sessions ADD COLUMN forked_from_turn_id TEXT')
    db.exec('CREATE INDEX IF NOT EXISTS sessions_forked_from ON sessions (forked_from_session_id)')
  },
}
