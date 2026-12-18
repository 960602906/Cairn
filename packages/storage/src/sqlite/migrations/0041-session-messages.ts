/**
 * 跨会话消息信箱（ADR-0067）：同项目内的会话可以异步互发消息，字段与协议 `SessionMessage` 一致。
 * `status` 只保存未读/已读；发送方与接收方都存在（删除会话时消息随之级联删除）。
 */
import type { Migration } from '../migrate.js'

export const sessionMessages: Migration = {
  version: 41,
  name: 'session-messages',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_messages (
        message_id TEXT PRIMARY KEY,
        from_session_id TEXT NOT NULL,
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

      CREATE INDEX IF NOT EXISTS session_messages_inbox
        ON session_messages (to_session_id, status, created_at, message_id);
      CREATE INDEX IF NOT EXISTS session_messages_sent
        ON session_messages (from_session_id, created_at, message_id);
    `)
  },
}
