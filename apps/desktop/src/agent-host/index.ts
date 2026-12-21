/**
 * agent 宿主入口（ADR-0003，架构 §4）：由主进程通过 `utilityProcess.fork` 启动。
 *
 * 等待主进程经 `{ type: 'cairn.port' }` 消息转交的专用端口，在其上运行宿主协议（`host.ts`）。
 * 运行时由环境变量选择（`runtime-select.ts`：默认 FakeRuntime，`CAIRN_RUNTIME=pi` 时为 pi 适配器）。
 * 内置工具见 `builtin-tools.ts`。设置 `CAIRN_HOST_TRACE_FILE` 时记录收到的历史（端到端测试用，见 `history-trace.ts`）。
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openShadowRepo } from '@cairn/checkpoint'
import { caseInsensitiveFileSystem, createLogger, redact, type Logger } from '@cairn/core'
import type {} from 'electron'
import { HOST_PORT_MESSAGE, portChannel } from '../shared/host-port.js'
import { HOST_LOGS_DIR_ENV } from '../shared/host-trace.js'
import { nodeLogFileSystem } from '../shared/log-file-system.js'
import { createBuiltinTools } from './builtin-tools.js'
import { HOST_TRACE_ENV, traceHistory } from './history-trace.js'
import { createAgentHost } from './host.js'
import { preloadPiRuntime, selectHostRuntime } from './runtime-select.js'

const traceFile = process.env[HOST_TRACE_ENV]
const createHostRuntime = selectHostRuntime(process.env)
/** 与主进程入口在同一目录（`out/main`），打包的外部程序在 `out/bin`。 */
import type { FolderCheckpointLocation } from './checkpoints.js'

let secondaryRoots: readonly string[] = []
let secondaryCheckpoints: readonly FolderCheckpointLocation[] = []
const registerTools = createBuiltinTools({
  binDir: join(import.meta.dirname, '../bin'),
  getSecondaryRoots: () => secondaryRoots,
})
/** `host.init` 带来的 Key：错误输出前按原文脱敏。 */
const secrets: string[] = []
/**
 * 宿主文件日志（P2-7）：诊断包读的 `logs/host.log` 由它产生。主进程下发 `CAIRN_LOGS_DIR`
 * 时启用；测试等直接启动宿主、没有该环境变量的场景只写标准错误。
 */
const hostLog: Logger | undefined = (() => {
  const dir = process.env[HOST_LOGS_DIR_ENV]?.trim()
  if (!dir) return undefined
  return createLogger({
    processName: 'host',
    dir,
    fs: nodeLogFileSystem,
    redact: (value) => redact(value, { homeDirs: [homedir()], secrets }),
    onWriteError: (error) => console.error('[agent-host] log write failed:', error),
  })
})()
const reportError = (error: unknown) => {
  console.error('[agent-host]', redact(error, { homeDirs: [homedir()], secrets }))
  hostLog?.error('error', { error })
}

process.on('uncaughtException', (error) => {
  reportError(error)
  process.exit(1)
})
process.on('unhandledRejection', (reason) => {
  reportError(reason)
  process.exit(1)
})

process.parentPort.on('message', (event) => {
  const port = event.ports[0]
  if ((event.data as { type?: unknown } | null)?.type !== HOST_PORT_MESSAGE || !port) return
  port.start()
  createAgentHost({
    channel: portChannel(port),
    createRuntime: async (model, credential, modelConfig) => {
      if (credential) secrets.push(credential.apiKey)
      const host = await createHostRuntime(model, credential, modelConfig)
      if (!traceFile) return host
      const write = (line: string) => appendFileSync(traceFile, `${line}\n`)
      return { ...host, runtime: traceHistory(host.runtime, write) }
    },
    exit: (code) => process.exit(code),
    createId: randomUUID,
    caseInsensitive: caseInsensitiveFileSystem(process.platform),
    registerTools,
    openCheckpoints: openShadowRepo,
    setSecondaryRoots: (roots) => {
      secondaryRoots = roots
    },
    getSecondaryCheckpoints: () => secondaryCheckpoints,
    setSecondaryCheckpoints: (locations) => {
      secondaryCheckpoints = locations
    },
    onError: reportError,
    ...(hostLog ? { log: hostLog } : {}),
  })
  // 端口握手消息发出后再异步预热 pi 运行时，让热备进程在等待 host.init 期间完成模块解析。
  setTimeout(() => void preloadPiRuntime().catch(() => undefined), 0)
})
