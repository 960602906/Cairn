import type { Migration } from '../migrate.js'

/**
 * 记忆生命周期字段（M10-01，ADR-0062，设计 §4）。
 *
 * - `importance`：0～1，参与注入排序；旧条目回填 0.5。
 * - `pinned`：钉选条目不因 FIFO 裁剪与衰减被去掉。
 * - `use_count` / `last_used_at`：最近使用情况，参与排序（M10-03 起累计）。
 * - `superseded_by`：指向取代它的新条目；被取代者不再查询与注入。自引用外键在删除新条目时置空，
 *   保留旧条目的审计记录。
 * - `source`：来源（`remember` / `extract` / `user` / `compaction_extract`），旧条目回填 `remember`。
 */
export const memoryCompletion: Migration = {
  version: 30,
  name: 'memory-completion',
  up(db) {
    db.exec(`
      ALTER TABLE memory_entries
        ADD COLUMN importance REAL NOT NULL DEFAULT 0.5
        CHECK (importance >= 0 AND importance <= 1);

      ALTER TABLE memory_entries
        ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0
        CHECK (pinned IN (0, 1));

      ALTER TABLE memory_entries
        ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0
        CHECK (use_count >= 0);

      ALTER TABLE memory_entries
        ADD COLUMN last_used_at INTEGER;

      ALTER TABLE memory_entries
        ADD COLUMN superseded_by TEXT
        REFERENCES memory_entries (memory_id) ON DELETE SET NULL;

      ALTER TABLE memory_entries
        ADD COLUMN source TEXT NOT NULL DEFAULT 'remember'
        CHECK (source IN ('remember', 'extract', 'user', 'compaction_extract'));

      CREATE INDEX memory_entries_active
        ON memory_entries (status, superseded_by);
    `)
  },
}
