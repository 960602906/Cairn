import type { Migration } from '../migrate.js'

/**
 * 项目副目录（多目录工作区）：一个项目可以挂载零个或多个额外目录。
 *
 * 主目录仍然是 `projects.path`；这里只保存副目录，不把它塞进主目录字段。
 * 同一个物理目录可以挂到不同项目，因此不对 path 做全局唯一约束。
 * 项目从列表移除时保留挂载关系；真正删除项目记录时由外键级联清掉。
 */
export const projectFolders: Migration = {
  version: 46,
  name: 'project-folders',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_folders (
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, path)
      )
    `)
    db.exec(
      'CREATE INDEX IF NOT EXISTS project_folders_by_project ON project_folders (project_id, created_at, path)',
    )
  },
}
