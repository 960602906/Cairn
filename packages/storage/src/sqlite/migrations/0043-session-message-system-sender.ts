import type { Migration } from '../migrate.js'

/**
 * 跨会话消息的系统来源（ADR-0067，S-06）：改动集合并冲突由“系统合并器”写入会话收件箱，
 * 没有发起方会话，因此 `from_session_id` 改为可空（外键对 NULL 不校验）。
 *
 * 重建表而不是 ALTER COLUMN（SQLite 不支持改列约束）；脚本对已迁移的库可重复执行
 * （合成夹具会带最新 schema 重放旧迁移）。
 */
export const sessionMessageSystemSender: Migration = {
  version: 43,
  name: 'session-message-system-sender',
  up(db) {
    db.exec(`
      DROP TABLE IF EXISTS session_messages_next;
      CREATE TABLE session_messages_next (
        message_id TEXT PRIMARY KEY,
        from_session_id TEXT,
        to_session_id TEXT NOT NULL,
        reply_to_message_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('note', 'request')),
        title TEXT,
        content TEXT NOT NULL CHECK (length(content) > 0),
        status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read')),
        created_at INTEGER NOT NULL,
        read_at INTEGER,
        FOREIGN KEY (from_session_id) REFERENCES sessions (session_id) ON DELETE CASCADE,
        FOREIGN KEY (to_session_id) REFERENCES sessions (session_id) ON DELETE CASCADE
      );
      INSERT INTO session_messages_next
        (message_id, from_session_id, to_session_id, reply_to_message_id, kind, title, content,
         status, created_at, read_at)
      SELECT message_id, from_session_id, to_session_id, reply_to_message_id, kind, title, content,
         status, created_at, read_at
      FROM session_messages;
      DROP TABLE session_messages;
      ALTER TABLE session_messages_next RENAME TO session_messages;
      CREATE INDEX IF NOT EXISTS session_messages_inbox
        ON session_messages (to_session_id, status, created_at, message_id);
      CREATE INDEX IF NOT EXISTS session_messages_sent
        ON session_messages (from_session_id, created_at, message_id);
    `)
  },
}
