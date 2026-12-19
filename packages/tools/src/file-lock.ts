/**
 * 按文件绝对路径的跨进程短锁：用 `mkdir` 的原子性在系统临时目录创建锁目录，包住
 * 「检查内容指纹 + 写入」这一小段临界区。不持有跨轮次或长耗时操作；进程崩溃留下的
 * 锁目录在超过 `staleMs` 后被清理，等待超时则失败而不写入。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export class FileLockError extends Error {
  constructor(readonly target: string) {
    super(`Timed out waiting for another write to finish: ${target}`)
    this.name = 'FileLockError'
  }
}

export interface FileLockOptions {
  readonly timeoutMs?: number
  readonly staleMs?: number
  readonly pollMs?: number
  /** 测试用：替换锁目录根。 */
  readonly root?: string
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function lockRoot(options: FileLockOptions): string {
  if (options.root !== undefined) return options.root
  // 按用户主目录区分锁目录：不依赖平台特有的 uid API，也避免共享 /tmp 时跨用户撞锁。
  const user = createHash('sha256').update(os.homedir()).digest('hex').slice(0, 16)
  return path.join(os.tmpdir(), `cairn-file-locks-${user}`)
}

export async function withFileLock<T>(
  target: string,
  run: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 5_000
  const staleMs = options.staleMs ?? 30_000
  const pollMs = options.pollMs ?? 25
  const root = lockRoot(options)
  await fs.mkdir(root, { recursive: true })
  const key = createHash('sha256').update(path.resolve(target)).digest('hex')
  const lockDir = path.join(root, key)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await fs.mkdir(lockDir)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        const stat = await fs.stat(lockDir)
        if (Date.now() - stat.mtimeMs > staleMs) {
          await fs.rm(lockDir, { recursive: true, force: true })
          continue
        }
      } catch {
        // 锁刚被释放或已过期删除，立即重试。
        continue
      }
      if (Date.now() >= deadline) throw new FileLockError(target)
      await sleep(pollMs)
    }
  }
  try {
    return await run()
  } finally {
    await fs.rm(lockDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
