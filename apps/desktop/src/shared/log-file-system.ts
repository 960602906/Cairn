/**
 * core `createLogger` 的文件系统适配器（P2-7）：core 不依赖 Node，这里接上 node:fs。
 * 主进程写 `logs/main.log`，宿主进程写 `logs/host.log`，诊断包读的就是这两个文件。
 * 测试用 core 自带的内存实现，不用这个。
 */
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs'
import type { LogFileSystem } from '@cairn/core'

export const nodeLogFileSystem: LogFileSystem = {
  appendFile: (path, data) => appendFileSync(path, data),
  fileSize: (path) => (existsSync(path) ? statSync(path).size : 0),
  rename: (from, to) => {
    if (!existsSync(from)) return
    // 轮转语义是覆盖目标；Windows 上目标存在时 rename 会失败
    rmSync(to, { force: true })
    renameSync(from, to)
  },
  remove: (path) => {
    if (existsSync(path)) rmSync(path, { force: true })
  },
}
