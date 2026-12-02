import type { Migration } from '../migrate.js'

/**
 * 为按类型定向读取会话事件补上复合索引（`readTypes`）。
 *
 * `events` 是 `WITHOUT ROWID` 表，主键为 `(session_id, seq)`；没有类型索引时，
 * `session.list`、要点读取与启动恢复对每个会话调用 `readTypes` 会扫描全部消息与工具事件。
 */
export const eventsSessionTypeIndex: Migration = {
  version: 29,
  name: 'events-session-type-index',
  up(db) {
    db.exec(`
      CREATE INDEX events_by_session_type
        ON events (session_id, type, seq);
    `)
  },
}
