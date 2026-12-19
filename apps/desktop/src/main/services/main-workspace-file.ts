/**
 * 主工作区文件只读读取（ADR-0067 §6，S-06）：供宿主 `read_main_file` 工具读取冲突文件在主工作区
 * （会话所属项目根目录）的当前内容。
 *
 * 只允许读取会话自己的改动集里仍标记为 `conflict` 的路径，防止把 `read_main_file` 当成项目任意文件读取器。
 * 路径用 `createPathResolver(projectPath)` 校验，不能逃出项目；只读打开，超长截断，二进制拒绝。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { ChangeSetFileStatuses, MainFileErrorCode, RpcError } from '@cairn/protocol'
import { StorageErrorCode, type Storage } from '@cairn/storage'
import { createPathResolver, decodeFile } from '@cairn/tools'
import { sha256 } from './blob-store.js'
import {
  defaultChangeSetConflictState,
  type ChangeSetConflictState,
} from './change-set-conflict-state.js'

export const MAIN_FILE_MAX_BYTES = 512 * 1024

export interface MainWorkspaceFileResult {
  readonly content: string
  readonly size: number
  readonly truncated: boolean
}

export type MainWorkspaceFileReader = (
  sessionId: string,
  path: string,
) => Promise<MainWorkspaceFileResult>

const isNotFound = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function createMainWorkspaceFileReader(options: {
  readonly storage: Pick<Storage, 'sessions' | 'changeSets'>
  readonly conflicts?: ChangeSetConflictState
  readonly maxBytes?: number
}): MainWorkspaceFileReader {
  const maxBytes = options.maxBytes ?? MAIN_FILE_MAX_BYTES
  const conflicts = options.conflicts ?? defaultChangeSetConflictState
  const normalize = (value: string) =>
    path.posix.normalize(value.replace(/\\/g, '/')).replace(/^\.\//, '').toLowerCase()

  return async (sessionId, filePath) => {
    const session = options.storage.sessions.get(sessionId)
    if (!session) throw new RpcError(StorageErrorCode.NotFound, { sessionId })
    const requested = normalize(filePath)
    const conflicted = options.storage.changeSets
      .listBySession(sessionId)
      .some(
        (changeSet) =>
          (changeSet.runId === session.sessionId ? session.projectPath : session.workspacePath) ===
            session.projectPath &&
          options.storage.changeSets
            .listFiles(changeSet.changeSetId)
            .some(
              (file) =>
                file.status === ChangeSetFileStatuses.CONFLICT &&
                normalize(file.path) === requested,
            ),
      )
    if (!conflicted) {
      throw new RpcError(MainFileErrorCode.NotConflict, { path: filePath })
    }
    const resolve = createPathResolver(session.projectPath)
    const resolution = await resolve(filePath)
    if (!resolution.ok) {
      throw new RpcError(MainFileErrorCode.OutsideWorkspace, {
        path: filePath,
        reason: resolution.code,
      })
    }
    const absolute = resolution.path.absolute
    let stat
    try {
      stat = await fs.stat(absolute)
    } catch (error) {
      if (isNotFound(error)) throw new RpcError(MainFileErrorCode.NotFound, { path: filePath })
      throw new RpcError(MainFileErrorCode.Unreadable, { path: filePath })
    }
    if (stat.isDirectory()) {
      throw new RpcError(MainFileErrorCode.IsDirectory, { path: filePath })
    }
    if (!stat.isFile()) throw new RpcError(MainFileErrorCode.Unreadable, { path: filePath })
    const truncated = stat.size > maxBytes
    let buffer: Buffer
    try {
      if (truncated) {
        const handle = await fs.open(absolute, 'r')
        try {
          const chunk = Buffer.alloc(maxBytes)
          const { bytesRead } = await handle.read(chunk, 0, maxBytes, 0)
          buffer = chunk.subarray(0, bytesRead)
        } finally {
          await handle.close()
        }
      } else {
        buffer = await fs.readFile(absolute)
      }
    } catch {
      throw new RpcError(MainFileErrorCode.Unreadable, { path: filePath })
    }
    const decoded = decodeFile(buffer)
    if (decoded.binary) throw new RpcError(MainFileErrorCode.Binary, { path: filePath })
    // 只记录完整读取到的内容指纹，作为原改动集上“继续合并”的比较基准。
    if (!truncated) conflicts.recordRead(sessionId, resolution.path.relative, sha256(buffer))
    return { content: decoded.text, size: stat.size, truncated }
  }
}
