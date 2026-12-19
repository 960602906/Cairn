/**
 * 把诊断包服务接到 Electron（M11-08）：保存对话框、下载目录与「打开所在文件夹」。
 *
 * 纯服务在 `services/diagnostics-service.ts`；这里只组装运行时依赖，避免 `startup.ts` 继续膨胀。
 */
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkSqliteIntegrity,
  listMigrationBackups,
  MIGRATIONS,
  type SqliteStorage,
} from '@cairn/storage'
import { BrowserWindow, app, dialog, shell } from 'electron'
import type {
  AppInfo,
  McpServerSummary,
  SafeModeStatus,
  SandboxStatus,
  Settings,
  UpdateStatus,
} from '@cairn/protocol'
import {
  createDiagnosticsService,
  databaseSize,
  type DiagnosticsCrashDump,
  type DiagnosticsStorageStats,
} from './services/diagnostics-service.js'
import { listUpdateBackups } from './services/update-backup.js'
import { collectRuntimeSnapshot } from './runtime-metrics.js'
import { homedir } from 'node:os'

export interface AppDiagnosticsOptions {
  readonly appInfo: AppInfo
  readonly getSettings: () => Settings
  readonly getSandboxStatus: () => Promise<SandboxStatus>
  readonly listMcpServers: () => { readonly servers: readonly McpServerSummary[] }
  readonly storageStats: () => DiagnosticsStorageStats
  readonly logsDir: string
  readonly knownSecrets: () => readonly string[]
  readonly hardwareAcceleration: boolean
  readonly safeMode?: () => SafeModeStatus
  readonly getUpdateStatus?: () => UpdateStatus
}

export function listLocalCrashDumps(): DiagnosticsCrashDump[] {
  try {
    const dir = app.getPath('crashDumps')
    if (!existsSync(dir)) return []
    const dumps: DiagnosticsCrashDump[] = []
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      try {
        const stat = statSync(full)
        if (!stat.isFile()) continue
        dumps.push({ name, sizeBytes: stat.size, mtimeMs: stat.mtimeMs })
      } catch {
        // 忽略并发消失的文件
      }
    }
    return dumps.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 20)
  } catch {
    return []
  }
}

export function collectDiagnosticsStorageStats(
  storage: SqliteStorage,
  paths: { readonly database: string; readonly updateBackups: string },
): DiagnosticsStorageStats {
  const databaseBytes = databaseSize(paths.database)
  const maxSchemaVersion = MIGRATIONS.at(-1)?.version ?? 0
  const integrity = checkSqliteIntegrity(paths.database, { maxSchemaVersion })
  const migrationBackups = listMigrationBackups(paths.database).map((item) => ({
    path: item.path,
    sizeBytes: item.sizeBytes,
    valid: checkSqliteIntegrity(item.path, { maxSchemaVersion }).ok,
  }))
  const updateBackups = listUpdateBackups(paths.updateBackups).map((item) => {
    const dbFile = join(item.path, 'cairn.db')
    return {
      path: item.path,
      createdAt: item.createdAt,
      valid: existsSync(dbFile) && checkSqliteIntegrity(dbFile, { maxSchemaVersion }).ok,
    }
  })
  return {
    sessionCount: storage.sessions.list({
      includeArchived: true,
      includeTrial: true,
      includeAutoFix: true,
    }).length,
    eventCount: storage.events.count(),
    ...(databaseBytes === undefined ? {} : { databaseBytes }),
    schemaVersion: storage.migration.to,
    migrations: storage.schemaMigrations(),
    quickCheck: integrity.ok ? integrity.status : integrity.reason,
    migrationBackups,
    updateBackups,
  }
}

export function createAppDiagnostics(options: AppDiagnosticsOptions) {
  return createDiagnosticsService({
    getAppInfo: () => options.appInfo,
    getSettings: options.getSettings,
    getSandboxStatus: options.getSandboxStatus,
    listMcpServers: options.listMcpServers,
    storageStats: options.storageStats,
    logsDir: options.logsDir,
    homeDir: homedir(),
    knownSecrets: options.knownSecrets,
    runtimeSnapshot: () => collectRuntimeSnapshot(),
    platform: process.platform,
    arch: process.arch,
    osVersion: process.getSystemVersion(),
    chromiumVersion: process.versions.chrome ?? '',
    hardwareAcceleration: options.hardwareAcceleration,
    ...(options.safeMode ? { safeMode: options.safeMode } : {}),
    ...(options.getUpdateStatus ? { getUpdateStatus: options.getUpdateStatus } : {}),
    crashDumps: listLocalCrashDumps,
    showSaveDialog: async (defaultName) => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const saveOptions: Electron.SaveDialogOptions = {
        defaultPath: join(app.getPath('downloads'), defaultName),
        filters: [{ name: 'Zip', extensions: ['zip'] }],
      }
      const result = parent
        ? await dialog.showSaveDialog(parent, saveOptions)
        : await dialog.showSaveDialog(saveOptions)
      return result.canceled ? undefined : result.filePath
    },
    writeFile: (path, data) => writeFileSync(path, data),
    revealPath: (path) => shell.showItemInFolder(path),
  })
}
