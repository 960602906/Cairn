/**
 * 会话的检查点位置（M1-12b，ADR-0008）：每个项目一个影子仓库（`<checkpoints>/<projectId>.git`），
 * 同一项目的会话共用对象，各用自己的引用 `refs/cairn/sessions/<sessionId>`。
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Storage } from '@cairn/storage'
import type { HostCheckpointLocation } from './host-supervisor.js'

/** id 只用于目录名与引用名：只保留安全字符，其他情况不创建检查点。 */
const SAFE_ID = /^[A-Za-z0-9_-]+$/

export function checkpointLocation(
  root: string,
  storage: Pick<Storage, 'sessions' | 'projectFolders'>,
  sessionId: string,
): HostCheckpointLocation | undefined {
  const session = storage.sessions.get(sessionId)
  if (!session || !SAFE_ID.test(session.projectId) || !SAFE_ID.test(sessionId)) return undefined
  const ref = `refs/cairn/sessions/${sessionId}`
  const secondary = storage.projectFolders.list(session.projectId).map((folder) => ({
    path: folder.path,
    gitDir: join(root, `${session.projectId}-folder-${folderCheckpointHash(folder.path)}.git`),
    ref,
  }))
  return {
    gitDir: join(root, `${session.projectId}.git`),
    ref,
    ...(secondary.length > 0 ? { secondary } : {}),
  }
}

/** 副目录影子仓库目录名：路径摘要，稳定且不依赖挂载顺序。 */
export function folderCheckpointHash(path: string): string {
  return createHash('sha256').update(path).digest('hex').slice(0, 16)
}
