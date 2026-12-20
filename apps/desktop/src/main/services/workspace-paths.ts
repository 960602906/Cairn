/**
 * 隔离工作区的路径与元数据校验工具（从 `workspace-service.ts` 拆出，避免单文件超过行数门禁）。
 */
import type { Dirent } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WorkspaceError, WorkspaceErrorCode } from './workspace-errors.js'

export const SAFE_ID = /^[A-Za-z0-9_-]+$/
export const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
export const META_SUFFIX = '.workspace.json'
export const CHECKPOINT_SUFFIX = '.checkpoints.git'
export const DEFAULT_DEPENDENCY_DIRS: readonly string[] = ['node_modules', '.venv']

export const isNotFound = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT' ||
  (error as NodeJS.ErrnoException).code === 'ENOTDIR'

const isSafeSharedDir = (dir: string) =>
  dir.length > 0 &&
  !dir.includes('\\') &&
  !dir.includes(':') &&
  !path.isAbsolute(dir) &&
  dir.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

/** `target` 是否严格位于 `root` 之内（不含 root 本身）。 */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function requireId(value: string, field: string): string {
  if (!SAFE_ID.test(value)) {
    throw new WorkspaceError(WorkspaceErrorCode.Invalid, `invalid ${field}`, { field })
  }
  return value
}

export function requireAbsolute(value: string, field: string): string {
  if (!path.isAbsolute(value)) {
    throw new WorkspaceError(WorkspaceErrorCode.Invalid, `${field} must be absolute`, { field })
  }
  return path.resolve(value)
}

/** Git 的 `--prefix` 需要 `/` 分隔并以 `/` 结尾。 */
export const gitPrefix = (target: string) => `${target.split(path.sep).join('/')}/`

export function isSafeSharedDirEntry(dir: string): boolean {
  return isSafeSharedDir(dir)
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fsp.lstat(target)
    return true
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

/** 目录大小；不跟随符号链接（依赖目录不重复计入）。 */
export async function directorySize(root: string): Promise<number> {
  let total = 0
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()!
    let entries: Dirent[]
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch (error) {
      if (isNotFound(error)) continue
      throw error
    }
    for (const entry of entries) {
      const child = path.join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) stack.push(child)
      else if (entry.isFile()) {
        try {
          total += (await fsp.lstat(child)).size
        } catch (error) {
          if (!isNotFound(error)) throw error
        }
      }
    }
  }
  return total
}
