import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSqliteStorage } from '@cairn/storage'
import { openStorageWithRecovery, type StorageRecoveryMessages } from './storage-recovery.js'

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

const messages: StorageRecoveryMessages = {
  title: 'Database Error',
  corruptMessage: 'Corrupt',
  schemaTooNewMessage: (v, s) => `Too new ${v}>${s}`,
  migrationFailedMessage: 'Migration failed',
  detail: ({ dbPath, quarantinePath, backupInfo }) => `${dbPath}|${quarantinePath}|${backupInfo}`,
  noBackup: 'none',
  restoreLatest: 'Restore Latest',
  chooseBackup: 'Choose Backup',
  resetEmpty: 'Reset Empty',
  quit: 'Quit',
  confirmResetTitle: 'Confirm Reset',
  confirmResetDetail: (q) => `Confirm ${q}`,
  confirmResetOk: 'Confirm Reset Ok',
  cancel: 'Cancel',
  invalidBackupTitle: 'Invalid Backup',
  invalidBackupDetail: 'Bad backup file',
}

describe('openStorageWithRecovery', () => {
  it('quarantines corrupt database and restores from latest valid update backup', () => {
    const dir = makeDir('cairn-rec-restore-')
    const dbFile = path.join(dir, 'cairn.db')
    const backupsDir = path.join(dir, 'backups')
    const updateDir = path.join(backupsDir, 'update-0.2.0-to-0.2.1-5000')
    mkdirSync(updateDir, { recursive: true })

    // 创建有效备份，写入一个项目
    const validBackupDb = path.join(updateDir, 'cairn.db')
    const seed = openSqliteStorage({ file: validBackupDb })
    seed.projects.create({ projectId: 'p1', name: 'RestoredProject', path: '/tmp/restored' })
    seed.close()

    // 写入损坏的主库
    writeFileSync(dbFile, 'not-a-sqlite-db')

    const logs: string[] = []
    const recovered = openStorageWithRecovery({
      databaseFile: dbFile,
      updateBackupsDir: backupsDir,
      isHeadless: false,
      log: (m) => logs.push(m),
      messages,
      dialog: {
        showMessageBoxSync: () => 0, // Restore Latest
        showOpenDialogSync: () => undefined,
        showErrorBox: vi.fn(),
      },
      exit: () => {
        throw new Error('unexpected exit')
      },
      now: () => 9999,
    })

    expect(recovered.projects.get('p1')?.name).toBe('RestoredProject')
    recovered.close()
    expect(existsSync(`${dbFile}.corrupt-9999`)).toBe(true)
    expect(logs[0]).toContain('validBackups=1')
  })

  it('rejects invalid user-selected backup and requires second confirmation before resetting empty DB', () => {
    const dir = makeDir('cairn-rec-confirm-')
    const dbFile = path.join(dir, 'cairn.db')
    const backupsDir = path.join(dir, 'backups')
    mkdirSync(backupsDir, { recursive: true })

    const badBackup = path.join(dir, 'bad-backup.db')
    writeFileSync(badBackup, 'corrupt-backup')

    // 构造 schema 过新的库
    const raw = new Database(dbFile)
    raw.exec(
      'CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL);',
    )
    raw.exec('INSERT INTO schema_meta (id, version, updated_at) VALUES (1, 9999, 1);')
    raw.close()

    const showErrorBox = vi.fn()
    const choices = [
      0, // Choose Backup（无有效自动备份时第 0 个按钮即 Choose Backup）
      1, // Reset Empty
      1, // 二次确认选择 Cancel
      1, // 再次选择 Reset Empty
      0, // 二次确认选择 Confirm Reset Ok
    ]
    const storage = openStorageWithRecovery({
      databaseFile: dbFile,
      updateBackupsDir: backupsDir,
      isHeadless: false,
      log: () => undefined,
      messages,
      dialog: {
        showMessageBoxSync: () => choices.shift() ?? 2,
        showOpenDialogSync: () => [badBackup],
        showErrorBox,
      },
      exit: () => {
        throw new Error('unexpected exit')
      },
      now: () => 8888,
    })

    expect(showErrorBox).toHaveBeenCalledWith('Invalid Backup', 'Bad backup file')
    expect(storage.projects.list()).toEqual([])
    storage.close()
    expect(existsSync(`${dbFile}.corrupt-8888`)).toBe(true)
  })

  it('logs and exits non-zero in headless mode without calling dialog', () => {
    const dir = makeDir('cairn-rec-headless-')
    const dbFile = path.join(dir, 'cairn.db')
    writeFileSync(dbFile, 'corrupt')

    const showMessageBoxSync = vi.fn()
    const exit = vi.fn()
    const logs: string[] = []

    expect(() =>
      openStorageWithRecovery({
        databaseFile: dbFile,
        updateBackupsDir: path.join(dir, 'backups'),
        isHeadless: true,
        log: (m) => logs.push(m),
        messages,
        dialog: {
          showMessageBoxSync,
          showOpenDialogSync: () => undefined,
          showErrorBox: vi.fn(),
        },
        exit,
      }),
    ).toThrow()

    expect(showMessageBoxSync).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(1)
    expect(logs).toHaveLength(1)
  })
})
