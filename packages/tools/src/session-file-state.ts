/**
 * 普通会话的文件内容指纹（参考 Claude Code 的写入前检查，但改用内容 SHA-256，
 * 避免 Windows 或编辑器自动保存导致的 mtime 误报）。
 *
 * 只在完整读取或成功写入后更新；按绝对路径记录最后一次看到的内容指纹。
 * 大文件分段读取时，同一内容指纹下已读行范围合并覆盖整份文件后也算完整读取。
 */
import { createHash } from 'node:crypto'
import path from 'node:path'

export const fileContentFingerprint = (content: Uint8Array): string =>
  createHash('sha256').update(content).digest('hex')

export interface SessionFileState {
  /** 完整读取或成功写入后记录内容指纹。 */
  record(absolutePath: string, content: Buffer): void
  /** 该路径最后一次记录的指纹；没有记录时为 undefined。 */
  get(absolutePath: string): string | undefined
  /** 记录一次读取的行范围（含首尾）；同一指纹下覆盖整个文件后记为完整读取。 */
  recordRange(
    absolutePath: string,
    content: Buffer,
    firstLine: number,
    lastLine: number,
    totalLines: number,
  ): void
}

interface PartialRead {
  readonly fingerprint: string
  readonly totalLines: number
  ranges: Array<[number, number]>
}

export function createSessionFileState(): SessionFileState {
  const fingerprints = new Map<string, string>()
  const partial = new Map<string, PartialRead>()
  const key = (absolutePath: string) => path.resolve(absolutePath)
  const record = (absolutePath: string, content: Buffer) => {
    const resolved = key(absolutePath)
    fingerprints.set(resolved, fileContentFingerprint(content))
    partial.delete(resolved)
  }
  return {
    record,
    get(absolutePath) {
      return fingerprints.get(key(absolutePath))
    },
    recordRange(absolutePath, content, firstLine, lastLine, totalLines) {
      const resolved = key(absolutePath)
      const fingerprint = fileContentFingerprint(content)
      const previous = partial.get(resolved)
      const state: PartialRead =
        previous !== undefined &&
        previous.fingerprint === fingerprint &&
        previous.totalLines === totalLines
          ? previous
          : { fingerprint, totalLines, ranges: [] }
      state.ranges.push([firstLine, lastLine])
      state.ranges.sort((a, b) => a[0] - b[0])
      const merged: Array<[number, number]> = []
      for (const range of state.ranges) {
        const last = merged.at(-1)
        if (last !== undefined && range[0] <= last[1] + 1) {
          last[1] = Math.max(last[1], range[1])
        } else {
          merged.push([range[0], range[1]])
        }
      }
      state.ranges = merged
      if (merged.length === 1 && merged[0]![0] <= 1 && merged[0]![1] >= totalLines) {
        record(absolutePath, content)
      } else {
        partial.set(resolved, state)
      }
    },
  }
}
