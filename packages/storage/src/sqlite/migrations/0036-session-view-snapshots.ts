import type { Migration } from '../migrate.js'

/**
 * 会话投影快照（ADR-0064）：每个会话保留最新一份 `SessionView` 序列化结果，
 * 打开会话时从快照继续归约。快照只是缓存，删除不影响正确性。
 */
export const sessionViewSnapshots: Migration = {
  version: 36,
  name: 'session-view-snapshots',
  up(db) {
    db.exec(`
      CREATE TABLE session_view_snapshots (
        session_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        version INTEGER NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions (session_id) ON DELETE CASCADE
      );
    `)
  },
}
