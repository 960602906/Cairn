/**
 * 把诊断包服务接到 Electron（M11-08）：保存对话框、下载目录与「打开所在文件夹」。
 *
 * 纯服务在 `services/diagnostics-service.ts`；这里只组装运行时依赖，避免 `startup.ts` 继续膨胀。
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, app, dialog, shell } from 'electron'
import type { AppInfo, McpServerSummary, SandboxStatus, Settings } from '@cairn/protocol'
import type { DiagnosticsStorageStats } from './services/diagnostics-service.js'
import { createDiagnosticsService } from './services/diagnostics-service.js'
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
