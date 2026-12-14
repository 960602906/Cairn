/**
 * SQLite 启动完整性检查、损坏库隔离与迁移备份保留策略（M12-03，ADR-0006）：
 * - 打开数据库前执行 `PRAGMA quick_check` 并捕获 `SQLITE_NOTADB` / `SQLITE_CORRUPT`；
 * - 损坏或失败的数据库文件（含 `-wal`/`-shm`/`-journal`）只重命名隔离为 `.corrupt-<时间戳>` / `.failed-<时间戳>`，绝不静默删除；
 * - 迁移备份保留最近 3 份或 30 天（取先到者），且只清理匹配已知命名格式的文件。
 */
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import Database from 'better-sqlite3'

export const MIGRATION_BACKUP_KEEP_COUNT = 3
export const MIGRATION_BACKUP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export type IntegrityCheckResult =
  | { readonly ok: true; readonly status: 'new' | 'ok'; readonly schemaVersion?: number }
  | {
      readonly ok: false
      readonly reason: 'corrupt' | 'not_adb' | 'schema_too_new'
      readonly detail: string
      readonly schemaVersion?: number
    }

function readSchemaVersionSafe(db: Database.Database): number | undefined {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .get()
  if (!table) return 0
  const row = db.prepare('SELECT version FROM schema_meta WHERE id = 1').get() as
    { version: number } | undefined
  return row?.version ?? 0
}

export function checkSqliteIntegrity(
  file: string,
  options: { readonly maxSchemaVersion?: number } = {},
): IntegrityCheckResult {
  if (!existsSync(file) || statSync(file).size === 0) {
    return { ok: true, status: 'new' }
  }

  let db: Database.Database | undefined
  try {
    db = new Database(file, { readonly: true, fileMustExist: true })
    const result = db.pragma('quick_check', { simple: true })
    if (result !== 'ok') {
      return {
        ok: false,
        reason: 'corrupt',
        detail: String(result),
      }
    }
    const schemaVersion = readSchemaVersionSafe(db)
    if (
      options.maxSchemaVersion !== undefined &&
      schemaVersion !== undefined &&
      schemaVersion > options.maxSchemaVersion
    ) {
      return {
        ok: false,
        reason: 'schema_too_new',
        detail: `schema v${schemaVersion} > supported v${options.maxSchemaVersion}`,
        schemaVersion,
      }
    }
    return { ok: true, status: 'ok', ...(schemaVersion !== undefined ? { schemaVersion } : {}) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = (error as { code?: unknown } | null)?.code
    const isNotAdb = code === 'SQLITE_NOTADB' || message.includes('file is not a database')
    return {
      ok: false,
      reason: isNotAdb ? 'not_adb' : 'corrupt',
      detail: message,
    }
  } finally {
    try {
      db?.close()
    } catch {
      // 关闭失败不覆盖原始校验结果
    }
  }
}

export function quarantineDatabaseFiles(
  file: string,
  label: 'corrupt' | 'failed' = 'corrupt',
  now: () => number = Date.now,
): string[] {
  const stamp = now()
  const moved: string[] = []
  for (const candidate of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) {
    if (!existsSync(candidate)) continue
    let target = `${candidate}.${label}-${stamp}`
    let seq = 1
    while (existsSync(target)) {
      target = `${candidate}.${label}-${stamp}-${seq}`
      seq += 1
    }
    renameSync(candidate, target)
    moved.push(target)
  }
  return moved
}

export interface MigrationBackupEntry {
  readonly path: string
  readonly version: number
  readonly createdAt: number
  readonly sizeBytes: number
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function listMigrationBackups(file: string): MigrationBackupEntry[] {
  const dir = dirname(file)
  if (!existsSync(dir)) return []
  const base = basename(file)
  const pattern = new RegExp(`^${escapeRegExp(base)}\\.v(\\d+)-(\\d+)\\.bak$`)
  const entries: MigrationBackupEntry[] = []

  for (const name of readdirSync(dir)) {
    const match = pattern.exec(name)
    if (!match) continue
    const fullPath = join(dir, name)
    try {
      const stat = statSync(fullPath)
      if (!stat.isFile()) continue
      entries.push({
        path: fullPath,
        version: Number.parseInt(match[1]!, 10),
        createdAt: Number.parseInt(match[2]!, 10),
        sizeBytes: stat.size,
      })
    } catch {
      // 忽略并发消失的文件
    }
  }

  return entries.sort((a, b) => b.createdAt - a.createdAt || b.path.localeCompare(a.path))
}

/**
 * 清理超出保留策略的迁移备份：保留最近 `keepCount`（默认 3）份，且不超过 `maxAgeMs`（默认 30 天），取先到者。
 * 只删除匹配 `<db>.v<ver>-<ts>.bak` 的文件，不碰用户手动复制的备份。
 */
export function pruneMigrationBackups(
  file: string,
  options: {
    readonly keepCount?: number
    readonly maxAgeMs?: number
    readonly now?: () => number
  } = {},
): string[] {
  const keepCount = options.keepCount ?? MIGRATION_BACKUP_KEEP_COUNT
  const maxAgeMs = options.maxAgeMs ?? MIGRATION_BACKUP_MAX_AGE_MS
  const now = (options.now ?? Date.now)()
  const entries = listMigrationBackups(file)
  const removed: string[] = []

  entries.forEach((entry, index) => {
    const tooMany = index >= keepCount
    const tooOld = now - entry.createdAt > maxAgeMs
    if (!tooMany && !tooOld) return
    try {
      rmSync(entry.path, { force: true })
      removed.push(entry.path)
    } catch {
      // 清理失败不影响正常启动
    }
  })

  return removed
}
