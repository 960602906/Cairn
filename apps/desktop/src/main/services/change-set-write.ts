/**
 * 改动集写主工作区的底层操作：把子运行 blob 或自动合并结果写入目标工作区，
 * 按实际大小写删除，统一做路径校验与错误码转换。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { ChangeSetErrorCode, ChangeSetFileKinds, RpcError } from '@cairn/protocol'
import type { ChangeSetFileRecord } from '@cairn/storage'
import { createPathResolver } from '@cairn/tools'
import type { BlobStore } from './blob-store.js'

const isNotFound = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT' ||
  (error as NodeJS.ErrnoException).code === 'ENOTDIR'

/**
 * 按目录里的实际大小写删除：大小写不敏感的文件系统上，旧路径 `a.ts` 可能已经被子运行改名为
 * `A.ts`，这时不能把新文件一起删掉。
 */
async function removeExact(absolute: string): Promise<void> {
  let entries: string[]
  try {
    entries = await fs.readdir(path.dirname(absolute))
  } catch (error) {
    if (isNotFound(error)) return
    throw error
  }
  if (!entries.includes(path.basename(absolute))) return
  await fs.rm(absolute, { force: true })
}

/** 把子运行版本写进主工作区（删除文件时直接删）。 */
export async function writeToWorkspace(
  workspacePath: string,
  file: ChangeSetFileRecord,
  blobs: BlobStore,
): Promise<void> {
  const resolution = await createPathResolver(workspacePath)(file.path)
  if (!resolution.ok) throw new RpcError(resolution.code, { path: file.path })
  const { absolute } = resolution.path
  try {
    if (file.kind === ChangeSetFileKinds.REMOVED) {
      await removeExact(absolute)
      return
    }
    if (file.contentHash === undefined) {
      throw new RpcError(ChangeSetErrorCode.BlobMissing, { path: file.path })
    }
    const content = await blobs.get(file.contentHash)
    if (!content) throw new RpcError(ChangeSetErrorCode.BlobMissing, { path: file.path })
    await fs.mkdir(path.dirname(absolute), { recursive: true })
    await fs.writeFile(absolute, content)
  } catch (error) {
    if (error instanceof RpcError) throw error
    throw new RpcError(ChangeSetErrorCode.Failed, {
      path: file.path,
      cause: (error as NodeJS.ErrnoException).code ?? 'unknown',
    })
  }
}

/** 把已经合并好的内容写入目标工作区（不读 blob）。 */
export async function writeContent(
  workspacePath: string,
  filePath: string,
  content: Buffer,
): Promise<void> {
  const resolution = await createPathResolver(workspacePath)(filePath)
  if (!resolution.ok) throw new RpcError(resolution.code, { path: filePath })
  try {
    await fs.mkdir(path.dirname(resolution.path.absolute), { recursive: true })
    await fs.writeFile(resolution.path.absolute, content)
  } catch (error) {
    throw new RpcError(ChangeSetErrorCode.Failed, {
      path: filePath,
      cause: (error as NodeJS.ErrnoException).code ?? 'unknown',
    })
  }
}
