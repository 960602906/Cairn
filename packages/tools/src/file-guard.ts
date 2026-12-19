/**
 * 写类工具的会话指纹检查与文件短锁（跨会话协作跟进）。
 *
 * 检查与写入在同一文件的短临界区内完成：目标已存在且本会话没有完整读取记录，或被其他会话
 * 改过，都拒绝写入。只在进程内的临时目录锁上同步其他宿主进程，不做跨轮次长锁。
 */
import fs from 'node:fs/promises'
import { ToolError, type ToolContext } from '@cairn/core'
import { isArtifactVirtualPath } from '@cairn/protocol'
import { FileLockError, withFileLock } from './file-lock.js'
import { resolveWritableOrThrow } from './paths.js'
import { READ_FILE_MAX_BYTES } from './read-file.js'
import { fileContentFingerprint, type SessionFileState } from './session-file-state.js'

const fsError = (error: unknown) => (error as NodeJS.ErrnoException).code

/** 按会话记录的完整读取 / 写入指纹检查当前文件内容，避免覆盖其他会话的改动。 */
async function assertSessionFileFresh(
  absolute: string,
  relative: string,
  fileState: SessionFileState,
  codes: { NotRead: string; ChangedSinceRead: string },
  verb: 'written' | 'edited',
): Promise<void> {
  let current: Buffer | undefined
  try {
    const stat = await fs.stat(absolute)
    if (stat.isDirectory() || stat.size > READ_FILE_MAX_BYTES) return
    current = await fs.readFile(absolute)
  } catch (error) {
    const code = fsError(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') current = undefined
    else return // 让计划阶段报告具体读取错误
  }
  const expected = fileState.get(absolute)
  if (current === undefined) {
    if (expected !== undefined) {
      throw new ToolError(
        codes.ChangedSinceRead,
        `${relative} was changed by another session (it no longer exists), so it was not ${verb}. Read the file again and redo the change.`,
        { path: relative },
      )
    }
    // 不存在的文件：write_file 可新建；edit_file 由计划阶段报未找到。
    return
  }
  const currentHash = fileContentFingerprint(current)
  if (expected === undefined) {
    throw new ToolError(
      codes.NotRead,
      `${relative} has not been read in full in this session, so it was not ${verb}. Read the file with read_file first, then redo the change.`,
      { path: relative },
    )
  }
  if (currentHash !== expected) {
    throw new ToolError(
      codes.ChangedSinceRead,
      `${relative} was changed by another session after you last read or wrote it, so it was not ${verb}. Read the file again and redo the change.`,
      { path: relative },
    )
  }
}

/** 在文件短锁内做会话指纹检查；锁只覆盖一次检查与写入，不跨轮次持有。 */
export async function runGuardedWrite<T>(
  input: { path: string },
  ctx: ToolContext,
  fileState: SessionFileState | undefined,
  codes: { NotRead: string; ChangedSinceRead: string; Failed: string },
  verb: 'written' | 'edited',
  run: (absolute: string | undefined) => Promise<T>,
): Promise<T> {
  if (fileState === undefined) return run(undefined)
  const path = await resolveWritableOrThrow(ctx, input.path)
  if (isArtifactVirtualPath(path.relative)) return run(undefined)
  try {
    return await withFileLock(path.absolute, async () => {
      await assertSessionFileFresh(path.absolute, path.relative, fileState, codes, verb)
      return run(path.absolute)
    })
  } catch (error) {
    if (error instanceof FileLockError) {
      throw new ToolError(
        codes.Failed,
        `Cannot lock ${path.relative} for writing: another write is still in progress. Nothing was written.`,
        { path: path.relative },
      )
    }
    throw error
  }
}
