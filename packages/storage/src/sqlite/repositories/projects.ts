/**
 * 项目仓储（M11-06）：项目 CRUD、软删除与恢复。
 *
 * 从 `storage.ts` 原样搬出；语句在创建时准备，错误语义不变。
 */
import { StorageError, StorageErrorCode, type Storage } from '../../types.js'
import type { SqliteContext } from './context.js'
import { toProject, type ProjectRow } from './row-mappers.js'

/** 项目（公开签名见 `Storage`）。 */
export function createProjectsStore({ db, now }: SqliteContext): Pick<Storage, 'projects'> {
  const q = {
    projectById: db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE project_id = ?'),
    projectByPath: db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE path = ?'),
    projects: db.prepare<[], ProjectRow>(
      'SELECT * FROM projects WHERE removed_at IS NULL ORDER BY created_at DESC, project_id',
    ),
    insertProject: db.prepare(
      `INSERT INTO projects
         (project_id, name, path, created_at, read_agents_md, enable_project_skills, read_scoped_rules, claude_compat_mode)
       VALUES (@projectId, @name, @path, @createdAt, 1, 1, 1, 'fallback')`,
    ),
    updateProject: db.prepare(
      `UPDATE projects SET
         name = coalesce(@name, name),
         read_agents_md = coalesce(@readAgentsMd, read_agents_md),
         enable_project_skills = coalesce(@enableSkills, enable_project_skills),
         read_scoped_rules = coalesce(@readScopedRules, read_scoped_rules),
         claude_compat_mode = coalesce(@claudeCompatMode, claude_compat_mode),
         pinned_at = CASE WHEN @pinChanged = 1 THEN @pinnedAt ELSE pinned_at END,
         archived_at = CASE WHEN @archiveChanged = 1 THEN @archivedAt ELSE archived_at END
       WHERE project_id = @projectId AND removed_at IS NULL`,
    ),
    removeProject: db.prepare(
      'UPDATE projects SET removed_at = @at WHERE project_id = @projectId AND removed_at IS NULL',
    ),
    restoreProject: db.prepare(
      'UPDATE projects SET removed_at = NULL WHERE project_id = @projectId',
    ),
  }

  return {
    projects: {
      create(input) {
        if (q.projectById.get(input.projectId)) {
          throw new StorageError(StorageErrorCode.Conflict, { projectId: input.projectId })
        }
        if (q.projectByPath.get(input.path)) {
          throw new StorageError(StorageErrorCode.Conflict, { path: input.path })
        }
        q.insertProject.run({ ...input, createdAt: now() })
        return toProject(q.projectById.get(input.projectId)!)
      },
      get(projectId) {
        const row = q.projectById.get(projectId)
        return row && toProject(row)
      },
      getByPath(path) {
        const row = q.projectByPath.get(path)
        return row && toProject(row)
      },
      list: () => q.projects.all().map(toProject),
      update(projectId, patch) {
        const at = now()
        const info = q.updateProject.run({
          projectId,
          name: patch.name ?? null,
          readAgentsMd: patch.readAgentsMd === undefined ? null : patch.readAgentsMd ? 1 : 0,
          enableSkills:
            patch.enableProjectSkills === undefined ? null : patch.enableProjectSkills ? 1 : 0,
          readScopedRules:
            patch.readScopedRules === undefined ? null : patch.readScopedRules ? 1 : 0,
          claudeCompatMode: patch.claudeCompatMode ?? null,
          pinChanged: patch.pinned === undefined ? 0 : 1,
          pinnedAt: patch.pinned ? at : null,
          archiveChanged: patch.archived === undefined ? 0 : 1,
          archivedAt: patch.archived ? at : null,
        })
        if (info.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { projectId })
        return toProject(q.projectById.get(projectId)!)
      },
      remove(projectId) {
        const info = q.removeProject.run({ projectId, at: now() })
        if (info.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { projectId })
        return toProject(q.projectById.get(projectId)!)
      },
      restore(projectId) {
        if (!q.projectById.get(projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        q.restoreProject.run({ projectId })
        return toProject(q.projectById.get(projectId)!)
      },
    },
  }
}
