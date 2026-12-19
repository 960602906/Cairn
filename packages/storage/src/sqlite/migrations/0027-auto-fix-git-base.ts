import type { Migration } from '../migrate.js'

/**
 * 纯 Git 自动修复底座：支持不绑定 PR 编号的分支监视（仅靠本地 Git 冲突检测、本地验证与推送），
 * 同时保留 `repo + pr_number` 的可选平台增强字段。
 */
export const autoFixGitBase: Migration = {
  version: 27,
  name: 'auto-fix-git-base',
  up(db) {
    db.exec(`
      CREATE TABLE pull_request_watches_new (
        watch_id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        pr_number INTEGER,
        branch TEXT,
        base_branch TEXT,
        verify_command TEXT,
        forge TEXT,
        remote_host TEXT,
        project_path TEXT NOT NULL,
        triggers TEXT NOT NULL,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        enabled INTEGER NOT NULL DEFAULT 1,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_signature TEXT,
        last_comment_id INTEGER,
        last_evaluated_at INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE (repo, pr_number),
        UNIQUE (project_path, branch)
      );

      INSERT INTO pull_request_watches_new (
        watch_id, repo, pr_number, project_path, triggers, max_attempts, enabled,
        attempts, last_signature, last_comment_id, last_evaluated_at, created_at
      )
      SELECT
        watch_id, repo, pr_number, project_path, triggers, max_attempts, enabled,
        attempts, last_signature, last_comment_id, last_evaluated_at, created_at
      FROM pull_request_watches;

      CREATE TABLE auto_fix_jobs_new (
        job_id TEXT PRIMARY KEY,
        watch_id TEXT NOT NULL,
        session_id TEXT,
        trigger TEXT NOT NULL,
        signature TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        detail TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (watch_id) REFERENCES pull_request_watches_new (watch_id) ON DELETE CASCADE
      );

      INSERT INTO auto_fix_jobs_new
      SELECT * FROM auto_fix_jobs;

      DROP TABLE auto_fix_jobs;
      DROP TABLE pull_request_watches;

      ALTER TABLE pull_request_watches_new RENAME TO pull_request_watches;
      ALTER TABLE auto_fix_jobs_new RENAME TO auto_fix_jobs;

      CREATE INDEX auto_fix_jobs_by_watch
        ON auto_fix_jobs (watch_id, created_at DESC);
      CREATE INDEX auto_fix_jobs_by_session
        ON auto_fix_jobs (session_id);
    `)
  },
}
