/**
 * 项目副目录仓储（多目录工作区）：只保存挂载关系，不触碰磁盘目录。
 */
import { StorageError, StorageErrorCode, type Storage } from '../../types.js'
import type { SqliteContext } from './context.js'

interface FolderRow {
  readonly project_id: string
  readonly path: string
  readonly created_at: number
}

const toFolder = (row: FolderRow) => ({
  projectId: row.project_id,
  path: row.path,
  createdAt: row.created_at,
})

export function createProjectFoldersStore({
  db,
  now,
  projectExists,
}: SqliteContext): Pick<Storage, 'projectFolders'> {
  const q = {
    list: db.prepare<[string], FolderRow>(
      'SELECT * FROM project_folders WHERE project_id = ? ORDER BY created_at, path',
    ),
    insert: db.prepare(
      'INSERT INTO project_folders (project_id, path, created_at) VALUES (?, ?, ?)',
    ),
    delete: db.prepare('DELETE FROM project_folders WHERE project_id = ? AND path = ?'),
    deleteAll: db.prepare('DELETE FROM project_folders WHERE project_id = ?'),
  }
  return {
    projectFolders: {
      list(projectId) {
        return q.list.all(projectId).map(toFolder)
      },
      add(projectId, path) {
        if (!projectExists(projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        const createdAt = now()
        try {
          q.insert.run(projectId, path, createdAt)
        } catch (error) {
          if (error instanceof Error && /UNIQUE|PRIMARY KEY/i.test(error.message)) {
            throw new StorageError(StorageErrorCode.Conflict, { projectId, path })
          }
          /* v8 ignore next -- 非唯一约束的 SQLite 错误原样抛出；测试夹具无法稳定构造 */
          throw error
        }
        return { projectId, path, createdAt }
      },
      remove(projectId, path) {
        q.delete.run(projectId, path)
      },
      removeForProject(projectId) {
        q.deleteAll.run(projectId)
      },
    },
  }
}
