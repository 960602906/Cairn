/**
 * 主进程致命异常与启动失败兜底（M12-01）：
 * - 在加载 `startup.ts` 之前即可初始化最小文件日志（`<userData>/logs/main.log`）；
 * - 对同一错误签名去重，避免 `unhandledRejection` / `uncaughtException` 风暴连续弹出多个系统错误框；
 * - CI / 无桌面环境只写日志与标准错误，不调用阻塞式的 `dialog.showErrorBox`；
 * - 统一脱敏主目录与已知密钥后再落盘和展示。
 */
import { mkdirSync } from 'node:fs'
import { createLogger, redact, type Logger } from '@cairn/core'
import { nodeLogFileSystem } from '../shared/log-file-system.js'

export interface FatalEvent {
  readonly code: string
  readonly stage: string
  readonly error: unknown
}

export interface FatalHandlerOptions {
  readonly logsDir: string
  readonly dataDir: string
  readonly homeDir: string
  readonly knownSecrets?: () => readonly string[]
  readonly isHeadless?: boolean
  readonly showErrorBox?: (title: string, content: string) => void
  readonly exit?: (code: number) => void
  readonly onFatal?: () => void
  readonly logger?: Logger
}

export function isHeadlessEnvironment(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    env['CI'] === 'true' ||
    env['CI'] === '1' ||
    env['CAIRN_HEADLESS'] === '1' ||
    env['CAIRN_NO_ERROR_BOX'] === '1'
  )
}

function errorSummary(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

export function createMinimalMainLogger(
  logsDir: string,
  homeDir: string,
  knownSecrets: () => readonly string[] = () => [],
): Logger {
  try {
    mkdirSync(logsDir, { recursive: true })
  } catch {
    // 目录创建失败时退回控制台输出，不阻塞主进程启动
  }
  return createLogger({
    processName: 'main',
    dir: logsDir,
    fs: nodeLogFileSystem,
    redact: (value) => redact(value, { homeDirs: [homeDir], secrets: knownSecrets() }),
    onWriteError: (error) => console.error('[cairn] log write failed:', error),
  })
}

export function createFatalHandler(options: FatalHandlerOptions) {
  const knownSecrets = options.knownSecrets ?? (() => [])
  const headless = options.isHeadless ?? isHeadlessEnvironment(process.env)
  const logger =
    options.logger ?? createMinimalMainLogger(options.logsDir, options.homeDir, knownSecrets)
  const seenSignatures = new Set<string>()
  let handling = false

  const redactValue = (value: unknown) =>
    redact(value, { homeDirs: [options.homeDir], secrets: knownSecrets() })

  function handleFatal(
    event: FatalEvent,
    { exitAfter = true }: { readonly exitAfter?: boolean } = {},
  ): void {
    const signature = `${event.code}:${event.stage}:${errorSummary(event.error)}`
    if (seenSignatures.has(signature)) {
      if (exitAfter && !handling) options.exit?.(1)
      return
    }
    seenSignatures.add(signature)

    const redacted = redactValue(event.error)
    console.error(`[cairn][${event.code}][${event.stage}]`, redacted)
    try {
      logger.error('fatal', { code: event.code, stage: event.stage, error: event.error })
    } catch {
      // 日志写入失败不能二次抛出阻塞兜底流程
    }

    try {
      options.onFatal?.()
    } catch {
      // 崩溃计数落盘失败不阻塞兜底流程
    }

    if (!headless && options.showErrorBox) {
      const detail = typeof redacted === 'string' ? redacted : JSON.stringify(redacted)
      const body = [
        `Error Code: ${event.code}`,
        `Stage: ${event.stage}`,
        '',
        detail.slice(0, 600),
        '',
        `Logs: ${options.logsDir}`,
        `Data: ${options.dataDir}`,
      ].join('\n')
      try {
        options.showErrorBox('Cairn — Fatal Error', body)
      } catch {
        // dialog 不可用时退回日志
      }
    }

    if (exitAfter && !handling) {
      handling = true
      options.exit?.(1)
    }
  }

  return {
    logger,
    handleFatal,
  }
}

export interface ProcessErrorEmitter {
  on(event: 'uncaughtException', listener: (error: unknown) => void): unknown
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown
}

export function installGlobalErrorHandlers(
  handler: ReturnType<typeof createFatalHandler>,
  proc: ProcessErrorEmitter = process,
): () => void {
  const onUncaught = (error: unknown) => {
    handler.handleFatal({ code: 'CAIRN_MAIN_UNCAUGHT', stage: 'uncaughtException', error })
  }
  const onRejection = (reason: unknown) => {
    handler.handleFatal({
      code: 'CAIRN_MAIN_REJECTION',
      stage: 'unhandledRejection',
      error: reason,
    })
  }
  proc.on('uncaughtException', onUncaught)
  proc.on('unhandledRejection', onRejection)
  return () => {
    proc.removeListener?.('uncaughtException', onUncaught as (...args: unknown[]) => void)
    proc.removeListener?.('unhandledRejection', onRejection as (...args: unknown[]) => void)
  }
}
