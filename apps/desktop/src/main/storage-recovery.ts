/**
 * 主进程启动时的存储完整性检查与恢复对话流（M12-03，ADR-0006）：
 * - 打开数据库遇到损坏（`storage.database_corrupt`）、schema 过新（`storage.schema_too_new`）、
 *   迁移失败或迁移校验不匹配时，不静默退出也不静默删库；
 * - 损坏库先重命名隔离为 `.corrupt-<时间戳>`，再扫描迁移备份与更新备份中通过 `quick_check`
 *   且 schema 版本不高于当前应用的最新有效备份；
 * - 交互桌面模式下弹出原生恢复对话框（从最新有效备份恢复 / 选择备份文件 / 新建空库（二次确认）/ 退出）；
 *   CI / 无桌面环境下只写日志并按非零退出码受控退出。
 */
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkSqliteIntegrity,
  listMigrationBackups,
  MIGRATIONS,
  openSqliteStorage,
  quarantineDatabaseFiles,
  StorageError,
  StorageErrorCode,
  type SqliteStorage,
} from '@cairn/storage'
import { listUpdateBackups } from './services/update-backup.js'
import { isHeadlessEnvironment } from './fatal-handler.js'

export interface ValidBackupCandidate {
  readonly kind: 'migration' | 'update'
  readonly file: string
  readonly createdAt: number
}

export interface StorageRecoveryDialogAdapter {
  showMessageBoxSync(options: {
    readonly type: 'error' | 'warning'
    readonly title: string
    readonly message: string
    readonly detail: string
    readonly buttons: readonly string[]
    readonly defaultId?: number
    readonly cancelId?: number
    readonly noLink?: boolean
  }): number
  showOpenDialogSync(options: {
    readonly title: string
    readonly defaultPath?: string
    readonly properties: readonly 'openFile'[]
  }): string[] | undefined
  showErrorBox(title: string, content: string): void
}

export interface StorageRecoveryMessages {
  readonly title: string
  readonly corruptMessage: string
  readonly schemaTooNewMessage: (version: number, supported: number) => string
  readonly migrationFailedMessage: string
  readonly detail: (params: {
    dbPath: string
    quarantinePath: string
    backupInfo: string
  }) => string
  readonly noBackup: string
  readonly restoreLatest: string
  readonly chooseBackup: string
  readonly resetEmpty: string
  readonly quit: string
  readonly confirmResetTitle: string
  readonly confirmResetDetail: (quarantinePath: string) => string
  readonly confirmResetOk: string
  readonly cancel: string
  readonly invalidBackupTitle: string
  readonly invalidBackupDetail: string
}

export interface OpenStorageWithRecoveryOptions {
  readonly databaseFile: string
  readonly updateBackupsDir: string
  readonly maxSchemaVersion?: number
  readonly onInvalidEvent?: (sessionId: string, seq: number, problem: string) => void
  readonly log: (message: string) => void
  readonly isHeadless?: boolean
  readonly dialog: StorageRecoveryDialogAdapter
  readonly messages: StorageRecoveryMessages
  readonly exit: (code: number) => never | void
  readonly now?: () => number
  readonly openStorage?: (file: string) => SqliteStorage
}

export function findValidBackups(
  databaseFile: string,
  updateBackupsDir: string,
  maxSchemaVersion: number,
): ValidBackupCandidate[] {
  const candidates: ValidBackupCandidate[] = []
  for (const item of listMigrationBackups(databaseFile)) {
    const check = checkSqliteIntegrity(item.path, { maxSchemaVersion })
    if (check.ok && check.status === 'ok') {
      candidates.push({ kind: 'migration', file: item.path, createdAt: item.createdAt })
    }
  }
  for (const item of listUpdateBackups(updateBackupsDir)) {
    const dbFile = join(item.path, 'cairn.db')
    if (!existsSync(dbFile)) continue
    const check = checkSqliteIntegrity(dbFile, { maxSchemaVersion })
    if (check.ok && check.status === 'ok') {
      candidates.push({ kind: 'update', file: dbFile, createdAt: item.createdAt })
    }
  }
  return candidates.sort((a, b) => b.createdAt - a.createdAt || a.file.localeCompare(b.file))
}

function removeWalFiles(databaseFile: string): void {
  for (const sidecar of [`${databaseFile}-wal`, `${databaseFile}-shm`, `${databaseFile}-journal`]) {
    rmSync(sidecar, { force: true })
  }
}

function restoreBackupFile(
  sourceFile: string,
  databaseFile: string,
  maxSchemaVersion: number,
): boolean {
  const check = checkSqliteIntegrity(sourceFile, { maxSchemaVersion })
  if (!check.ok || check.status !== 'ok') return false
  removeWalFiles(databaseFile)
  if (existsSync(databaseFile)) {
    rmSync(databaseFile, { force: true })
  }
  copyFileSync(sourceFile, databaseFile)
  return true
}

function isRecoverableStorageError(error: unknown): boolean {
  if (error instanceof StorageError) {
    return (
      error.code === StorageErrorCode.DatabaseCorrupt ||
      error.code === StorageErrorCode.SchemaTooNew ||
      error.code === StorageErrorCode.MigrationFailed ||
      error.code === StorageErrorCode.MigrationMismatch
    )
  }
  const msg = error instanceof Error ? error.message : String(error)
  return (
    msg.includes('SQLITE_CORRUPT') ||
    msg.includes('SQLITE_NOTADB') ||
    msg.includes('not a database')
  )
}

export function openStorageWithRecovery(options: OpenStorageWithRecoveryOptions): SqliteStorage {
  const maxSchemaVersion = options.maxSchemaVersion ?? MIGRATIONS.length
  const now = options.now ?? Date.now
  const headless = options.isHeadless ?? isHeadlessEnvironment(process.env)
  const open =
    options.openStorage ??
    ((file: string) =>
      openSqliteStorage({
        file,
        ...(options.onInvalidEvent ? { onInvalidEvent: options.onInvalidEvent } : {}),
      }))

  let lastError: unknown
  try {
    return open(options.databaseFile)
  } catch (error) {
    if (!isRecoverableStorageError(error)) throw error
    lastError = error
  }

  let preservedPath = options.databaseFile
  const shouldQuarantine =
    (lastError instanceof StorageError && lastError.code === StorageErrorCode.DatabaseCorrupt) ||
    !(lastError instanceof StorageError)
  if (shouldQuarantine && existsSync(options.databaseFile)) {
    const moved = quarantineDatabaseFiles(options.databaseFile, 'corrupt', now)
    if (moved[0]) preservedPath = moved[0]
  }

  const validBackups = findValidBackups(
    options.databaseFile,
    options.updateBackupsDir,
    maxSchemaVersion,
  )
  options.log(
    `storage open failed (${lastError instanceof Error ? lastError.message : String(lastError)}); preserved=${preservedPath}; validBackups=${validBackups.length}`,
  )

  if (headless) {
    options.exit(1)
    throw lastError
  }

  for (;;) {
    const latest = validBackups[0]
    const message =
      lastError instanceof StorageError && lastError.code === StorageErrorCode.SchemaTooNew
        ? options.messages.schemaTooNewMessage(
            Number(lastError.params['version'] ?? 0),
            Number(lastError.params['supported'] ?? maxSchemaVersion),
          )
        : lastError instanceof StorageError && lastError.code === StorageErrorCode.MigrationFailed
          ? options.messages.migrationFailedMessage
          : options.messages.corruptMessage

    const detail = options.messages.detail({
      dbPath: options.databaseFile,
      quarantinePath: preservedPath,
      backupInfo: latest ? latest.file : options.messages.noBackup,
    })

    const buttons: string[] = []
    if (latest) buttons.push(options.messages.restoreLatest)
    buttons.push(options.messages.chooseBackup)
    buttons.push(options.messages.resetEmpty)
    buttons.push(options.messages.quit)

    const choice = options.dialog.showMessageBoxSync({
      type: 'error',
      title: options.messages.title,
      message,
      detail,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    })

    const selected = buttons[choice]
    if (selected === options.messages.restoreLatest && latest) {
      if (restoreBackupFile(latest.file, options.databaseFile, maxSchemaVersion)) {
        try {
          return open(options.databaseFile)
        } catch (retryError) {
          lastError = retryError
          continue
        }
      }
      options.dialog.showErrorBox(
        options.messages.invalidBackupTitle,
        options.messages.invalidBackupDetail,
      )
      continue
    }

    if (selected === options.messages.chooseBackup) {
      const picked = options.dialog.showOpenDialogSync({
        title: options.messages.chooseBackup,
        defaultPath: options.updateBackupsDir,
        properties: ['openFile'],
      })
      const file = picked?.[0]
      if (!file) continue
      if (!restoreBackupFile(file, options.databaseFile, maxSchemaVersion)) {
        options.dialog.showErrorBox(
          options.messages.invalidBackupTitle,
          options.messages.invalidBackupDetail,
        )
        continue
      }
      try {
        return open(options.databaseFile)
      } catch (retryError) {
        lastError = retryError
        continue
      }
    }

    if (selected === options.messages.resetEmpty) {
      const confirm = options.dialog.showMessageBoxSync({
        type: 'warning',
        title: options.messages.confirmResetTitle,
        message: options.messages.confirmResetTitle,
        detail: options.messages.confirmResetDetail(preservedPath),
        buttons: [options.messages.confirmResetOk, options.messages.cancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      if (confirm !== 0) continue
      if (existsSync(options.databaseFile)) {
        quarantineDatabaseFiles(options.databaseFile, 'corrupt', now)
      }
      removeWalFiles(options.databaseFile)
      return open(options.databaseFile)
    }

    options.exit(1)
    throw lastError
  }
}
