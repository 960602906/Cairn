/**
 * 主工作区文件只读读取（ADR-0067 §6，S-06）：供宿主 `read_main_file` 工具读取冲突文件在主工作区
 * （会话所属项目根目录）的当前内容。
 *
 * 路径用 `createPathResolver(projectPath)` 校验，不能逃出项目；只读打开，超长截断，二进制拒绝。
 */
import fs from 'node:fs/promises'
import { RpcError } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import { createPathResolver, decodeFile } from '@cairn/tools'

export const MAIN_FILE_MAX_BYTES = 512 * 1024

export const MainFileErrorCode = {
  NotFound: 'main_file.not_found',
  IsDirectory: 'main_file.is_directory',
  OutsideWorkspace: 'main_file.outside_workspace',
  Binary: 'main_file.binary',
  Unreadable: 'main_file.unreadable',
} as const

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
  readonly storage: Pick<Storage, 'sessions'>
  readonly maxBytes?: number
}): MainWorkspaceFileReader {
  const maxBytes = options.maxBytes ?? MAIN_FILE_MAX_BYTES

  return async (sessionId, filePath) => {
    const session = options.storage.sessions.get(sessionId)
    if (!session) throw new RpcError('storage.not_found', { sessionId })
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
    return { content: decoded.text, size: stat.size, truncated }
  }
}
