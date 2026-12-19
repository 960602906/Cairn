import type { Migration } from '../migrate.js'

/**
 * 记忆全文检索（M10-03，ADR-0062 §3）：用 FTS5 trigram 索引 `memory_entries.content`。
 *
 * trigram 不依赖空格分词，中文与中英混排都能按子串命中（≥3 个字符）；更短的查询由仓储层退回 LIKE。
 * 正文仍在 `memory_entries`，FTS 只是外部内容表；触发器保持同步。迁移时执行一次 `rebuild` 把旧条目灌入索引。
 */
export const memorySearch: Migration = {
  version: 31,
  name: 'memory-search',
  up(db) {
    db.exec(`
      CREATE VIRTUAL TABLE memory_search_fts USING fts5(
        content,
        content = 'memory_entries',
        content_rowid = 'rowid',
        tokenize = 'trigram'
      );

      CREATE TRIGGER memory_entries_search_ai AFTER INSERT ON memory_entries BEGIN
        INSERT INTO memory_search_fts (rowid, content) VALUES (new.rowid, new.content);
      END;

      CREATE TRIGGER memory_entries_search_ad AFTER DELETE ON memory_entries BEGIN
        INSERT INTO memory_search_fts (memory_search_fts, rowid, content)
        VALUES ('delete', old.rowid, old.content);
      END;

      CREATE TRIGGER memory_entries_search_au AFTER UPDATE OF content ON memory_entries BEGIN
        INSERT INTO memory_search_fts (memory_search_fts, rowid, content)
        VALUES ('delete', old.rowid, old.content);
        INSERT INTO memory_search_fts (rowid, content) VALUES (new.rowid, new.content);
      END;

      INSERT INTO memory_search_fts (memory_search_fts) VALUES ('rebuild');
    `)
  },
}
