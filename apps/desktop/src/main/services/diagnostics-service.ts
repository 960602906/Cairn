/**
 * 诊断包导出（M11-08）：把版本、沙箱、设置摘要、MCP 状态、日志、运行时采样与存储统计
 * 打成一个只在本地生成的 zip，供用户附到 issue 里。
 *
 * 采用白名单式组装：只放入下面列出的字段，绝不直接 dump 设置、凭据或会话内容。
 * 所有文本最后统一经过 `createRedactor`（已知密钥、常见令牌格式、主目录）。
 */
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { createRedactor } from '@cairn/core'
import type {
  AppInfo,
  McpServerSummary,
  SafeModeStatus,
  SandboxStatus,
  Settings,
  UpdateStatus,
} from '@cairn/protocol'

const LOG_TAIL_BYTES = 2 * 1024 * 1024

export interface DiagnosticsStorageStats {
  readonly sessionCount: number
  readonly eventCount: number
  readonly databaseBytes?: number
  readonly schemaVersion: number
  readonly migrations: readonly { readonly version: number; readonly name: string }[]
  readonly quickCheck?: string
  readonly migrationBackups?: readonly {
    readonly path: string
    readonly sizeBytes: number
    readonly valid: boolean
  }[]
  readonly updateBackups?: readonly {
    readonly path: string
    readonly createdAt: number
    readonly valid: boolean
  }[]
}

export interface DiagnosticsCrashDump {
  readonly name: string
  readonly sizeBytes: number
  readonly mtimeMs: number
}

export interface DiagnosticsServiceOptions {
  readonly getAppInfo: () => AppInfo
  readonly getSettings: () => Settings
  readonly getSandboxStatus: () => Promise<SandboxStatus>
  readonly listMcpServers: () => { readonly servers: readonly McpServerSummary[] }
  readonly storageStats: () => DiagnosticsStorageStats
  readonly logsDir: string
  readonly homeDir: string
  readonly knownSecrets: () => readonly string[]
  readonly runtimeSnapshot: () => unknown
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly osVersion: string
  readonly chromiumVersion: string
  readonly hardwareAcceleration: boolean
  readonly safeMode?: () => SafeModeStatus
  readonly getUpdateStatus?: () => UpdateStatus
  readonly crashDumps?: () => readonly DiagnosticsCrashDump[]
  readonly showSaveDialog: (defaultName: string) => Promise<string | undefined>
  readonly writeFile: (path: string, data: Uint8Array) => void
  readonly revealPath: (path: string) => void
  readonly now?: () => number
}

export interface DiagnosticsExportInput {
  /** 是否包含日志（默认包含）；用户在弹窗里取消勾选时为 false。 */
  readonly includeLogs?: boolean | undefined
}

export interface DiagnosticsExportResult {
  readonly cancelled: boolean
  readonly path?: string | undefined
  readonly bytes?: number | undefined
}

export interface DiagnosticsCommands {
  readonly exportDiagnostics: (params: DiagnosticsExportInput) => Promise<DiagnosticsExportResult>
  /** 打开最近一次导出所在的文件夹（不接收路径，避免信任渲染层）。 */
  readonly revealDiagnostics: () => Promise<Record<string, never>>
}

/** 读取文件末尾最多 `maxBytes`，从第一个完整行开始，避免返回被截断的半行。 */
export function readLogTail(
  file: string,
  maxBytes: number = LOG_TAIL_BYTES,
  read: (file: string, length: number) => string = defaultReadTail,
): string | undefined {
  try {
    const text = read(file, maxBytes)
    if (text === '') return ''
    const newline = text.indexOf('\n')
    return newline === -1 ? text : text.slice(newline + 1)
  } catch {
    return undefined
  }
}

function defaultReadTail(file: string, maxBytes: number): string {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const length = Math.min(size, maxBytes)
    if (length === 0) return ''
    const buffer = Buffer.alloc(length)
    const offset = size - length
    let read = 0
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, offset + read)
      /* v8 ignore next -- 文件在 fstat 与 read 之间缩短时才会返回 0；正常路径不会触发 */
      if (count === 0) break
      read += count
    }
    return buffer.subarray(0, read).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

const dayStamp = (now: number): string => {
  const date = new Date(now)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function createDiagnosticsService(options: DiagnosticsServiceOptions): DiagnosticsCommands {
  const now = options.now ?? Date.now
  let lastPath: string | undefined

  const redact = createRedactor({
    homeDirs: [options.homeDir],
    secrets: options.knownSecrets(),
  })

  const json = (value: unknown): Uint8Array =>
    strToU8(`${JSON.stringify(redact(value), null, 2)}\n`)

  const appJson = (info: AppInfo) => ({
    name: info.name,
    appId: info.appId,
    version: info.version,
    channel: info.channel,
    commit: info.commit,
    buildTime: info.buildTime,
    packaged: info.packaged,
    electronVersion: info.electronVersion,
    chromiumVersion: options.chromiumVersion,
    nodeVersion: info.nodeVersion,
    databaseSchemaVersion: info.databaseSchemaVersion,
    platform: options.platform,
    arch: options.arch,
    osVersion: options.osVersion,
    locale: options.getSettings().locale,
    hardwareAcceleration: options.hardwareAcceleration,
    ...(options.safeMode ? { safeMode: options.safeMode() } : {}),
    ...(options.crashDumps ? { crashDumps: options.crashDumps() } : {}),
    ...(info.git === undefined ? {} : { git: info.git }),
  })

  /** 设置只保留非敏感字段；提供方只有 id / 类型 / 模型名，不含 baseUrl 与凭据引用。 */
  const settingsJson = (settings: Settings) => ({
    locale: settings.locale,
    theme: settings.theme,
    permissionMode: settings.permissionMode,
    shell: settings.shell,
    defaultModel: settings.defaultModel,
    sandboxProfile: settings.sandboxProfile,
    sandboxNetwork: settings.sandboxNetwork,
    sandboxUnavailable: settings.sandboxUnavailable,
    sessionBrief: settings.sessionBrief,
    activityNotifications: settings.activityNotifications,
    updateAutoCheck: settings.updateAutoCheck,
    agentAutoMemory: settings.agentAutoMemory,
    generateFromChat: settings.generateFromChat,
    allowSensitiveMemory: settings.allowSensitiveMemory,
    gitGravatars: settings.gitGravatars,
    hardwareAcceleration: settings.hardwareAcceleration,
    onboardingSeen: settings.onboardingSeen,
    providers: settings.providers.map((provider) => ({
      id: provider.id,
      kind: provider.kind,
      models: provider.models.map((model) => model.id),
    })),
  })

  const mcpJson = () => ({
    servers: options.listMcpServers().servers.map((server) => ({
      serverId: server.serverId,
      name: server.name,
      kind: server.kind,
      enabled: server.enabled,
      status: server.status,
      toolCount: server.toolCount,
    })),
  })

  const updateJson = (status: UpdateStatus) => ({
    currentVersion: status.currentVersion,
    channel: status.channel,
    phase: status.phase,
    enabled: status.enabled,
    autoCheck: status.autoCheck,
    installable: status.installable,
    signatureVerified: status.signatureVerified,
    requiresRestart: status.requiresRestart,
    ...(status.lastCheckedAt === undefined ? {} : { lastCheckedAt: status.lastCheckedAt }),
    ...(status.availableVersion === undefined ? {} : { availableVersion: status.availableVersion }),
    ...(status.disabledReason === undefined ? {} : { disabledReason: status.disabledReason }),
    ...(status.blockedReason === undefined ? {} : { blockedReason: status.blockedReason }),
    ...(status.backupPath === undefined ? {} : { backupPath: status.backupPath }),
    ...(status.error === undefined ? {} : { error: status.error }),
  })

  return {
    async exportDiagnostics(params) {
      const info = options.getAppInfo()
      const entries: Record<string, Uint8Array> = {
        'app.json': json(appJson(info)),
        'sandbox.json': json(await options.getSandboxStatus()),
        'settings.json': json(settingsJson(options.getSettings())),
        'mcp.json': json(mcpJson()),
        'runtime.json': json(options.runtimeSnapshot()),
        'storage.json': json(options.storageStats()),
        ...(options.getUpdateStatus
          ? { 'update.json': json(updateJson(options.getUpdateStatus())) }
          : {}),
      }
      if (params.includeLogs !== false) {
        for (const [name, file] of [
          ['main.log', join(options.logsDir, 'main.log')],
          ['host.log', join(options.logsDir, 'host.log')],
        ] as const) {
          const text = readLogTail(file)
          // 日志写出前已经脱敏；导出时再按当前已知密钥与主目录过一遍。
          if (text !== undefined) entries[`logs/${name}`] = strToU8(redact(text))
        }
      }
      const path = await options.showSaveDialog(
        `cairn-diagnostics-${info.version}-${dayStamp(now())}.zip`,
      )
      if (path === undefined) return { cancelled: true }
      const data = zipSync(entries, { level: 6 })
      options.writeFile(path, data)
      lastPath = path
      return { cancelled: false, path, bytes: data.byteLength }
    },

    async revealDiagnostics() {
      if (lastPath !== undefined) options.revealPath(lastPath)
      return {}
    },
  }
}

/** 数据库文件大小；读取失败时省略。 */
export function databaseSize(file: string): number | undefined {
  try {
    return statSync(file).size
  } catch {
    return undefined
  }
}
