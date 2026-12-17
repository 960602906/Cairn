import type { Migration } from '../migrate.js'

/**
 * 会话列表头投影（M12-07）：`events.append` 标脏，`session.list` 读干净投影，
 * 脏或缺失时用事件重建后写回。投影只是缓存，可随时清空重建。
 */
export const sessionListHeads: Migration = {
  version: 39,
  name: 'session-list-heads',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_list_heads (
        session_id TEXT PRIMARY KEY,
        dirty INTEGER NOT NULL DEFAULT 1,
        crash INTEGER NOT NULL DEFAULT 0,
        team TEXT,
        root_run_state TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions (session_id) ON DELETE CASCADE
      );
    `)
  },
}
