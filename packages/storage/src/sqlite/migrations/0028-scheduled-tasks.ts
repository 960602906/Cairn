import type { Migration } from '../migrate.js'

/**
 * 定时任务（ADR-0053）。
 *
 * - `scheduled_tasks`：任务定义、计划、权限模式与调度状态；`next_run_at` 供调度器取最早任务；
 * - `scheduled_task_runs`：每次触发（含跳过与失败）的记录，随任务一起删除；
 * - 一次触发创建 `kind = 'scheduled'` 的会话，会话表沿用既有 `kind` 字段，不需要再改结构。
 */
export const scheduledTasks: Migration = {
  version: 28,
  name: 'scheduled-tasks',
  up(db) {
    db.exec(`
      CREATE TABLE scheduled_tasks (
        task_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        project_path TEXT NOT NULL,
        prompt TEXT NOT NULL,
        agent_id TEXT,
        agent_version INTEGER,
        model_provider_id TEXT,
        model_id TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'read-only',
        schedule_kind TEXT NOT NULL,
        schedule_expr TEXT NOT NULL,
        timezone TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT,
        last_session_id TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX scheduled_tasks_by_next
        ON scheduled_tasks (enabled, next_run_at);

      CREATE TABLE scheduled_task_runs (
        run_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        scheduled_for INTEGER NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL,
        detail TEXT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        FOREIGN KEY (task_id) REFERENCES scheduled_tasks (task_id) ON DELETE CASCADE
      );

      CREATE INDEX scheduled_task_runs_by_task
        ON scheduled_task_runs (task_id, started_at DESC);
    `)
  },
}
