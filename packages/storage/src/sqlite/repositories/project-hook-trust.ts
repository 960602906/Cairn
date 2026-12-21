/**
 * 项目级 Hooks 配置哈希信任仓储（M14 H-02）。
 */
import {
  StorageError,
  StorageErrorCode,
  type ProjectHookTrustRecord,
  type Storage,
} from '../../types.js'
import type { SqliteContext } from './context.js'

interface HookTrustRow {
  readonly project_id: string
  readonly config_rel_path: string
  readonly sha256: string
  readonly status: 'trusted' | 'untrusted'
  readonly decided_at: number
}

const toRecord = (row: HookTrustRow): ProjectHookTrustRecord => ({
  projectId: row.project_id,
  configRelPath: row.config_rel_path,
  sha256: row.sha256,
  status: row.status,
  decidedAt: row.decided_at,
})

export function createProjectHookTrustStore({
  db,
  now,
  projectExists,
}: SqliteContext): Pick<Storage, 'projectHookTrust'> {
  const q = {
    get: db.prepare<[string, string], HookTrustRow>(
      'SELECT * FROM project_hook_trust WHERE project_id = ? AND config_rel_path = ?',
    ),
    list: db.prepare<[string], HookTrustRow>(
      'SELECT * FROM project_hook_trust WHERE project_id = ? ORDER BY config_rel_path',
    ),
    upsert: db.prepare(
      `INSERT INTO project_hook_trust (project_id, config_rel_path, sha256, status, decided_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id, config_rel_path) DO UPDATE SET
         sha256 = excluded.sha256,
         status = excluded.status,
         decided_at = excluded.decided_at`,
    ),
    del: db.prepare('DELETE FROM project_hook_trust WHERE project_id = ? AND config_rel_path = ?'),
  }

  return {
    projectHookTrust: {
      get(projectId, configRelPath) {
        const row = q.get.get(projectId, configRelPath)
        return row === undefined ? undefined : toRecord(row)
      },
      set(input) {
        if (!projectExists(input.projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
        }
        const decidedAt = now()
        q.upsert.run(input.projectId, input.configRelPath, input.sha256, input.status, decidedAt)
        return {
          projectId: input.projectId,
          configRelPath: input.configRelPath,
          sha256: input.sha256,
          status: input.status,
          decidedAt,
        }
      },
      revoke(projectId, configRelPath) {
        q.del.run(projectId, configRelPath)
      },
      list(projectId) {
        return q.list.all(projectId).map(toRecord)
      },
    },
  }
}
