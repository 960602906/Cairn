/**
 * 记忆嵌入向量持久化（ADR-0062 §3）：按 memory_id + model 缓存本地向量，
 * 切换嵌入模型时通过 model 字段区分，不比较不同模型的向量。
 */
import type { Migration } from '../migrate.js'

export const memoryVectors: Migration = {
  version: 40,
  name: 'memory-vectors',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_vectors (
        memory_id TEXT PRIMARY KEY REFERENCES memory_entries(memory_id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        vector TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_vectors_model ON memory_vectors(model);
    `)
  },
}
