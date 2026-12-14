import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSqliteStorage } from '@cairn/storage'

let crashDumpsDir = ''
let downloadsDir = ''
let focusedWindow: unknown = undefined
let saveDialogResult: { canceled: boolean; filePath?: string } = { canceled: true }
const { showItemInFolder } = vi.hoisted(() => ({
  showItemInFolder: vi.fn(),
}))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'crashDumps') return crashDumpsDir
      if (name === 'downloads') return downloadsDir
      return os.tmpdir()
    },
    getAppMetrics: () => [],
  },
  BrowserWindow: {
    getFocusedWindow: () => focusedWindow,
    getAllWindows: () => [],
  },
  dialog: {
    showSaveDialog: async () => saveDialogResult,
  },
  shell: { showItemInFolder },
}))

import {
  collectDiagnosticsStorageStats,
  createAppDiagnostics,
  listLocalCrashDumps,
} from './app-diagnostics.js'

const tempDirs: string[] = []
function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const originalGetSystemVersion = (process as { getSystemVersion?: (() => string) | undefined })
  .getSystemVersion

afterEach(() => {
  ;(process as { getSystemVersion?: (() => string) | undefined }).getSystemVersion =
    originalGetSystemVersion
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('app-diagnostics helpers', () => {
  it('lists local crash dumps sorted newest first and ignores missing directories or subdirectories', () => {
    const dir = makeDir('cairn-dumps-')
    crashDumpsDir = path.join(dir, 'missing')
    expect(listLocalCrashDumps()).toEqual([])

    crashDumpsDir = dir
    mkdirSync(path.join(dir, 'nested-dir'))
    writeFileSync(path.join(dir, 'dump1.dmp'), 'abc')
    writeFileSync(path.join(dir, 'dump2.dmp'), 'abcdef')

    const dumps = listLocalCrashDumps()
    expect(dumps).toHaveLength(2)
    expect(dumps.map((d) => d.name).sort()).toEqual(['dump1.dmp', 'dump2.dmp'])
    expect(dumps.every((d) => d.sizeBytes > 0)).toBe(true)
  })

  it('collects storage stats including quickCheck, migration backups, and update backups', () => {
    const dir = makeDir('cairn-diag-stats-')
    const dbFile = path.join(dir, 'cairn.db')
    const updateBackupsDir = path.join(dir, 'backups')
    const storage = openSqliteStorage({ file: dbFile })

    // 创建一个迁移备份与两个更新备份（一个有效、一个缺少 cairn.db）
    const migBak = `${dbFile}.v1-1000.bak`
    storage.backup(migBak)
    const validUpdateDir = path.join(updateBackupsDir, 'update-0.2.0-to-0.2.1-2000')
    mkdirSync(validUpdateDir, { recursive: true })
    storage.backup(path.join(validUpdateDir, 'cairn.db'))
    mkdirSync(path.join(updateBackupsDir, 'update-0.2.0-to-0.2.1-1000'), { recursive: true })

    const stats = collectDiagnosticsStorageStats(storage, {
      database: dbFile,
      updateBackups: updateBackupsDir,
    })
    storage.close()

    expect(stats.quickCheck).toBe('ok')
    expect(stats.databaseBytes).toBeGreaterThan(0)
    expect(stats.migrationBackups).toHaveLength(1)
    expect(stats.migrationBackups?.[0]?.valid).toBe(true)
    expect(stats.updateBackups).toHaveLength(2)
    expect(stats.updateBackups?.map((u) => u.valid)).toEqual([true, false])
  })

  it('wires createAppDiagnostics export and reveal through mocked Electron dialogs', async () => {
    ;(process as { getSystemVersion?: () => string }).getSystemVersion = () => '15.0.0'
    const dir = makeDir('cairn-app-diag-')
    downloadsDir = dir
    crashDumpsDir = dir
    const outZip = path.join(dir, 'diag.zip')

    const commands = createAppDiagnostics({
      appInfo: {
        schemaVersion: 1,
        name: 'Cairn',
        appId: 'dev.cairn.desktop',
        copyright: 'Copyright Cairn',
        version: '0.2.1',
        channel: 'stable',
        commit: 'abc',
        buildTime: '2026-01-01T00:00:00Z',
        packaged: false,
        electronVersion: '35.0.0',
        nodeVersion: '24.11.0',
        databaseSchemaVersion: 1,
      },
      getSettings: () => ({
        locale: 'en-US',
        theme: 'system',
        permissionMode: 'full-access',
        shell: 'auto',
        sandboxProfile: 'danger-full-access',
        sandboxNetwork: 'internet',
        sandboxUnavailable: 'ask',
        sessionBrief: true,
        activityNotifications: true,
        updateAutoCheck: false,
        agentAutoMemory: false,
        generateFromChat: false,
        allowSensitiveMemory: false,
        gitGravatars: false,
        hardwareAcceleration: true,
        onboardingSeen: true,
        providers: [],
      }),
      getSandboxStatus: async () => ({
        platform: 'linux',
        mechanism: 'landlock',
        policy: { profile: 'danger-full-access', network: 'internet' },
        unavailable: 'ask',
        capability: {
          available: false,
          supported: false,
          mechanism: 'landlock',
          networkIsolated: false,
          checks: {
            restrictedToken: false,
            lowIntegrity: false,
            jobObject: false,
            appContainer: false,
          },
          reason: 'off',
        },
      }),
      listMcpServers: () => ({ servers: [] }),
      storageStats: () => ({
        sessionCount: 0,
        eventCount: 0,
        schemaVersion: 1,
        migrations: [],
      }),
      logsDir: dir,
      knownSecrets: () => [],
      hardwareAcceleration: true,
    })

    focusedWindow = undefined
    saveDialogResult = { canceled: true }
    expect(await commands.exportDiagnostics({ includeLogs: false })).toEqual({ cancelled: true })

    focusedWindow = {}
    saveDialogResult = { canceled: false, filePath: outZip }
    const exported = await commands.exportDiagnostics({ includeLogs: false })
    expect(exported).toMatchObject({ cancelled: false, path: outZip })
    await commands.revealDiagnostics()
    expect(showItemInFolder).toHaveBeenCalledWith(outZip)
  })
})
