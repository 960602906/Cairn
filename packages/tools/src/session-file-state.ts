/**
 * 普通会话的文件内容指纹（参考 Claude Code 的写入前检查，但改用内容 SHA-256，
 * 避免 Windows 或编辑器自动保存导致的 mtime 误报）。
 *
 * 只在完整读取或成功写入后更新；按绝对路径记录最后一次看到的内容指纹。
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
}

export function createSessionFileState(): SessionFileState {
  const fingerprints = new Map<string, string>()
  const key = (absolutePath: string) => path.resolve(absolutePath)
  return {
    record(absolutePath, content) {
      fingerprints.set(key(absolutePath), fileContentFingerprint(content))
    },
    get(absolutePath) {
      return fingerprints.get(key(absolutePath))
    },
  }
}
