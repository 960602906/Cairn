import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSqliteStorage, StorageError, StorageErrorCode } from '@cairn/storage'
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

  it('handles migration backup restore, choose-backup cancel/valid, quit, and rethrows non-recoverable errors', () => {
    const dir = makeDir('cairn-rec-more-')
    const dbFile = path.join(dir, 'cairn.db')
    const backupsDir = path.join(dir, 'backups')
    mkdirSync(backupsDir, { recursive: true })

    // 1. 非存储类错误直接透传
    expect(() =>
      openStorageWithRecovery({
        databaseFile: dbFile,
        updateBackupsDir: backupsDir,
        isHeadless: false,
        log: () => undefined,
        messages,
        dialog: {
          showMessageBoxSync: () => 0,
          showOpenDialogSync: () => undefined,
          showErrorBox: vi.fn(),
        },
        exit: vi.fn(),
        openStorage: () => {
          throw new Error('permission denied')
        },
      }),
    ).toThrow('permission denied')

    // 2. 选择备份取消后退出
    writeFileSync(dbFile, 'corrupt-again')
    const exit = vi.fn()
    const choices = [0, 2] // Choose Backup (取消) -> Quit
    expect(() =>
      openStorageWithRecovery({
        databaseFile: dbFile,
        updateBackupsDir: backupsDir,
        isHeadless: false,
        log: () => undefined,
        messages,
        dialog: {
          showMessageBoxSync: () => choices.shift() ?? 2,
          showOpenDialogSync: () => undefined,
          showErrorBox: vi.fn(),
        },
        exit,
      }),
    ).toThrow()
    expect(exit).toHaveBeenCalledWith(1)

    // 3. 手动选择有效备份恢复成功，且扫描到迁移备份
    const validManual = path.join(dir, 'manual-valid.db')
    const seed = openSqliteStorage({ file: validManual })
    seed.projects.create({ projectId: 'p2', name: 'ManualRestored', path: '/tmp/manual' })
    seed.close()
    const migBak = `${dbFile}.v1-1000.bak`
    const migSeed = openSqliteStorage({ file: migBak })
    migSeed.close()

    writeFileSync(dbFile, 'corrupt-third')
    const chooseChoices = [1] // Restore Latest (0), Choose Backup (1)
    const recovered = openStorageWithRecovery({
      databaseFile: dbFile,
      updateBackupsDir: backupsDir,
      isHeadless: false,
      log: () => undefined,
      messages,
      dialog: {
        showMessageBoxSync: () => chooseChoices.shift() ?? 3,
        showOpenDialogSync: () => [validManual],
        showErrorBox: vi.fn(),
      },
      exit: vi.fn(),
    })
    expect(recovered.projects.get('p2')?.name).toBe('ManualRestored')
    recovered.close()

    // 4. MigrationFailed 文案分支、最新备份损坏被拒绝以及恢复后重试失败分支
    // 同时在 backupsDir 放一个缺少 cairn.db 的 update-* 目录，覆盖 findValidBackups 的跳过分支
    mkdirSync(path.join(backupsDir, 'update-empty-dir-1000'), { recursive: true })
    const showErrorBox = vi.fn()
    let attempt = 0
    const migChoices = [0, 0, 1, 3] // Restore Latest (备份已损坏被拒) -> Restore Latest (open fails) -> Choose Backup (open fails) -> Quit
    expect(() =>
      openStorageWithRecovery({
        databaseFile: dbFile,
        updateBackupsDir: backupsDir,
        isHeadless: false,
        log: () => undefined,
        messages,
        dialog: {
          showMessageBoxSync: () => {
            const next = migChoices.shift() ?? 3
            if (migChoices.length === 3) {
              // findValidBackups 已扫描过 migBak，此时再破坏它以覆盖 Restore Latest 二次校验失败分支
              writeFileSync(migBak, 'corrupt-mig-bak')
            } else if (migChoices.length === 2) {
              rmSync(migBak, { force: true })
              const reseed = openSqliteStorage({ file: migBak })
              reseed.close()
            }
            return next
          },
          showOpenDialogSync: () => [validManual],
          showErrorBox,
        },
        exit: vi.fn(),
        openStorage: () => {
          attempt += 1
          throw new StorageError(StorageErrorCode.MigrationFailed, {
            migration: `000${attempt}_bad`,
            version: 1,
          })
        },
      }),
    ).toThrow()
    expect(showErrorBox).toHaveBeenCalledWith('Invalid Backup', 'Bad backup file')
    expect(attempt).toBe(3)

    // 5. schema_too_new（未隔离原库）直接恢复有效备份，覆盖 restoreBackupFile 删除已有目标库分支与 SQLITE_CORRUPT 文本错误分支
    const futureDb = path.join(dir, 'future.db')
    const fRaw = new Database(futureDb)
    fRaw.exec(
      'CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL);',
    )
    fRaw.exec('INSERT INTO schema_meta (id, version, updated_at) VALUES (1, 9999, 1);')
    fRaw.close()
    const restoredFromTooNew = openStorageWithRecovery({
      databaseFile: futureDb,
      updateBackupsDir: backupsDir,
      isHeadless: false,
      log: () => undefined,
      messages,
      dialog: {
        showMessageBoxSync: () => 0, // Choose Backup
        showOpenDialogSync: () => [validManual],
        showErrorBox: vi.fn(),
      },
      exit: vi.fn(),
    })
    expect(restoredFromTooNew.projects.get('p2')?.name).toBe('ManualRestored')
    restoredFromTooNew.close()

    // 非 StorageError 的 SQLITE_CORRUPT 错误同样进入恢复流程
    const plainExit = vi.fn()
    expect(() =>
      openStorageWithRecovery({
        databaseFile: path.join(dir, 'nonexist.db'),
        updateBackupsDir: backupsDir,
        isHeadless: true,
        log: () => undefined,
        messages,
        dialog: {
          showMessageBoxSync: () => 0,
          showOpenDialogSync: () => undefined,
          showErrorBox: vi.fn(),
        },
        exit: plainExit,
        openStorage: () => {
          throw new Error('SQLITE_CORRUPT: database disk image is malformed')
        },
      }),
    ).toThrow('SQLITE_CORRUPT')
    expect(plainExit).toHaveBeenCalledWith(1)

    // 6. 覆盖更新备份中的有效库与损坏库扫描，以及 SchemaTooNew 空参数、MigrationMismatch 与非 Error 字符串异常
    const validUpdDir = path.join(backupsDir, 'update-20260101-2000')
    mkdirSync(validUpdDir, { recursive: true })
    const updSeed = openSqliteStorage({ file: path.join(validUpdDir, 'cairn.db') })
    updSeed.projects.create({ projectId: 'p-upd', name: 'UpdRestored', path: '/tmp/upd' })
    updSeed.close()

    const badUpdDir = path.join(backupsDir, 'update-20260101-1500')
    mkdirSync(badUpdDir, { recursive: true })
    writeFileSync(path.join(badUpdDir, 'cairn.db'), 'not-a-db')

    const tooNewFallbackDb = path.join(dir, 'too-new-empty-params.db')
    let tooNewAttempt = 0
    const restoredTooNew = openStorageWithRecovery({
      databaseFile: tooNewFallbackDb,
      updateBackupsDir: backupsDir,
      isHeadless: false,
      log: () => undefined,
      messages,
      dialog: {
        showMessageBoxSync: () => 0, // Restore Latest (validUpdDir)
        showOpenDialogSync: () => undefined,
        showErrorBox: vi.fn(),
      },
      exit: vi.fn(),
      openStorage: (file) => {
        tooNewAttempt += 1
        if (tooNewAttempt === 1) {
          throw new StorageError(StorageErrorCode.SchemaTooNew, {})
        }
        return openSqliteStorage({ file })
      },
    })
    expect(restoredTooNew.projects.get('p-upd')?.name).toBe('UpdRestored')
    restoredTooNew.close()

    const mismatchExit = vi.fn()
    expect(() =>
      openStorageWithRecovery({
        databaseFile: path.join(dir, 'mismatch.db'),
        updateBackupsDir: backupsDir,
        isHeadless: true,
        log: () => undefined,
        messages,
        dialog: {
          showMessageBoxSync: () => 0,
          showOpenDialogSync: () => undefined,
          showErrorBox: vi.fn(),
        },
        exit: mismatchExit,
        openStorage: () => {
          throw new StorageError(StorageErrorCode.MigrationMismatch, {
            version: 1,
            name: '0001_init',
          })
        },
      }),
    ).toThrow()
    expect(mismatchExit).toHaveBeenCalledWith(1)

    const strExit = vi.fn()
    expect(() =>
      openStorageWithRecovery({
        databaseFile: path.join(dir, 'str-err.db'),
        updateBackupsDir: backupsDir,
        isHeadless: true,
        log: () => undefined,
        messages,
        dialog: {
          showMessageBoxSync: () => 0,
          showOpenDialogSync: () => undefined,
          showErrorBox: vi.fn(),
        },
        exit: strExit,
        openStorage: () => {
          throw 'SQLITE_NOTADB: file is not a database'
        },
      }),
    ).toThrow('SQLITE_NOTADB')
    expect(strExit).toHaveBeenCalledWith(1)
  })
})
