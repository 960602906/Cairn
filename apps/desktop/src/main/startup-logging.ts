/**
 * 主进程日志与脱敏错误上报（从 `startup.ts` 拆出）。
 */
import { homedir } from 'node:os'
import { createLogger, redact, type Logger } from '@cairn/core'
import { nodeLogFileSystem } from '../shared/log-file-system.js'
import type {} from './services/window-state.js'

export function createStartupLogging(
  paths: { readonly logs: string },
  setInvalidEventReport: (report: (problem: string) => void) => void,
) {
  /** 已保存或解析过的 Key（凭据存储创建后接上），错误输出前按原文脱敏。 */
  let knownSecrets: () => readonly string[] = () => []
  /**
   * 主进程文件日志（P2-7）：诊断包读的 `logs/main.log` 由它产生。错误经 `reportError` 写入，
   * 与标准错误同步输出；写入失败只回标准错误，日志不能让业务失败。
   */
  const mainLog: Logger = createLogger({
    processName: 'main',
    dir: paths.logs,
    fs: nodeLogFileSystem,
    redact: (value) => redact(value, { homeDirs: [homedir()], secrets: knownSecrets() }),
    onWriteError: (error) => console.error('[cairn] log write failed:', error),
  })
  const reportError = (error: unknown) => {
    const redacted = redact(error, { homeDirs: [homedir()], secrets: knownSecrets() })
    console.error('[cairn]', redacted)
    mainLog.error('error', { error })
  }
  // P2-11：坏事件行的诊断与其余错误一起进主进程日志
  setInvalidEventReport((problem) => reportError(new Error(problem)))

  return {
    knownSecrets: () => knownSecrets(),
    setKnownSecrets: (value: () => readonly string[]) => {
      knownSecrets = value
    },
    mainLog,
    reportError,
  }
}
