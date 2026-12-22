import type { Migration } from '../migrate.js'

/**
 * 本地优先消息通道配置表（ADR-0073，M16-02）：
 * 绝不在 SQLite 明文存密钥，仅存指向 `LocalKeyStore` 的 `secret_ref`。
 */
export const notificationChannels: Migration = {
  version: 51,
  name: 'notification-channels',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS notification_channels (
        channel_id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('webhook', 'telegram', 'slack', 'feishu')),
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        events_json TEXT NOT NULL,
        project_ids_json TEXT,
        endpoint_url TEXT,
        secret_ref TEXT,
        allowed_sender_ids_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
  },
}
