import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSqliteStorage } from '@cairn/storage'

let crashDumpsDir = ''
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'crashDumps') return crashDumpsDir
      return os.tmpdir()
    },
  },
  BrowserWindow: {
    getFocusedWindow: () => undefined,
    getAllWindows: () => [],
  },
  dialog: { showSaveDialog: async () => ({ canceled: true }) },
  shell: { showItemInFolder: () => undefined },
}))

import { collectDiagnosticsStorageStats, listLocalCrashDumps } from './app-diagnostics.js'

const tempDirs: string[] = []
function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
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
})
