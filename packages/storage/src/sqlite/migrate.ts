/**
 * SQLite 迁移框架（ADR-0006，架构 §14.3）。
 *
 * - `schema_meta` 记录 schema 版本；表由框架在第一个迁移的同一事务中创建。
 * - 迁移按编号从 1 起连续，待执行的迁移在一个事务中依次执行，版本随之更新。
 * - 已有数据库在执行前用 `VACUUM INTO` 备份；任何一步失败都回滚并用备份恢复数据库文件，
 *   新建的数据库则删除，下次启动重新开始。
 * - 数据库版本高于应用支持的版本时拒绝打开（`storage.schema_too_new`）。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, rmSync, statSync } from 'node:fs'
import Database from 'better-sqlite3'
import { StorageError, StorageErrorCode } from '../types.js'
import { pruneMigrationBackups, quarantineDatabaseFiles } from './integrity.js'

/** 迁移中可用的数据库操作。 */
export interface MigrationContext {
  exec(sql: string): void
  query<T = unknown>(sql: string): T[]
}

export interface Migration {
  /** 从 1 起连续的编号。 */
  readonly version: number
  /** 如 `init`，用于日志与错误信息。 */
  readonly name: string
  up(db: MigrationContext): void
}

export interface MigrateOptions {
  /** 数据库文件路径。 */
  readonly file: string
  readonly migrations: readonly Migration[]
  readonly now?: () => number
}

export interface MigrateResult {
  readonly from: number
  readonly to: number
  /** 本次执行的迁移，如 `0001_init`。 */
  readonly applied: readonly string[]
  /** 执行前的备份文件；没有执行迁移或数据库是新建的时为空。 */
  readonly backupFile?: string
}

const META_DDL = `CREATE TABLE IF NOT EXISTS schema_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  hash TEXT NOT NULL
)`

/** 迁移的显示名，如 `0001_init`。 */
export function migrationId(migration: Migration): string {
  return `${String(migration.version).padStart(4, '0')}_${migration.name}`
}

/**
 * 迁移哈希的格式版本。v1 曾把 `up.toString()` 一起摘要，结果依赖打包器/格式化的输出文本；
 * v2 只摘要编号与名字，保证跨构建、跨平台稳定。
 */
const MIGRATION_HASH_VERSION = 'v2:'

/**
 * 迁移的稳定标识哈希（P2-8）：只对编号与名字摘要。
 *
 * 不能再对 `up.toString()` 求哈希：`@cairn/storage` 会被打进主进程产物，Rollup/esbuild 的
 * 缩进、压缩策略或 TypeScript 版本变化都会改变函数源文本，让老库在启动时被
 * `storage.migration_mismatch` 拒绝打开。编号与名字仍能发现迁移被改名、删除或错位；
 * 迁移体内容改写不再自动发现——这是为避免构建产物锁库而接受的取舍。
 */
export function migrationHash(migration: Migration): string {
  return `${MIGRATION_HASH_VERSION}${createHash('sha256')
    .update(migrationId(migration))
    .digest('hex')}`
}

/** 是否为 v1 的旧哈希（64 位十六进制，摘要了 `up.toString()`）。 */
function isLegacyMigrationHash(hash: string): boolean {
  return /^[0-9a-f]{64}$/.test(hash)
}

/**
 * 校验已应用的迁移与应用当前的定义一致（P2-8）：名字或 v2 哈希对不上就拒绝打开。
 *
 * v1 记录（64 位十六进制）无法用当前构建重新计算，直接接受但**不覆盖**：保留原值，
 * 降级回旧版本时仍能通过旧版校验；新应用的迁移写 v2。空值、损坏值或未知格式不会被
 * 当作旧哈希静默接受。没有 `schema_migrations` 表或某版本没有记录时跳过——无法校验
 * 就不假装能校验。
 */
export function verifyAppliedMigrations(
  db: Database.Database,
  migrations: readonly Migration[],
): void {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get()
  if (!table) return
  const expected = new Map(migrations.map((migration) => [migration.version, migration]))
  const rows = db
    .prepare('SELECT version, name, hash FROM schema_migrations ORDER BY version')
    .all() as { version: number; name: string; hash: string }[]
  for (const row of rows) {
    const migration = expected.get(row.version)
    if (!migration || migration.name !== row.name) {
      throw new StorageError(StorageErrorCode.MigrationMismatch, {
        version: row.version,
        name: migration?.name ?? row.name,
      })
    }
    if (row.hash === migrationHash(migration) || isLegacyMigrationHash(row.hash)) continue
    throw new StorageError(StorageErrorCode.MigrationMismatch, {
      version: row.version,
      name: migration.name,
    })
  }
}

/** 校验迁移列表：编号从 1 起连续。返回按编号排序的副本。 */
export function sortMigrations(migrations: readonly Migration[]): Migration[] {
  const sorted = [...migrations].sort((a, b) => a.version - b.version)
  sorted.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `migrations must be numbered 1..n without gaps; found ${migrationId(migration)} at #${index + 1}`,
      )
    }
  })
  return sorted
}

/** 读取 schema 版本；没有 `schema_meta` 时为 0。 */
export function readSchemaVersion(db: Database.Database): number {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .get()
  if (!table) return 0
  const row = db.prepare('SELECT version FROM schema_meta WHERE id = 1').get() as
    { version: number } | undefined
  return row?.version ?? 0
}

function removeDatabaseFiles(file: string): void {
  for (const path of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`])
    rmSync(path, { force: true })
}

/** 把数据库升级到最新版本。 */
export function migrateDatabase(options: MigrateOptions): MigrateResult {
  const { file } = options
  const now = options.now ?? Date.now
  const migrations = sortMigrations(options.migrations)
  const latest = migrations.length
  const existed = existsSync(file) && statSync(file).size > 0

  let db: Database.Database | undefined = new Database(file)
  let backupFile: string | undefined
  const applied: string[] = []

  try {
    const current = readSchemaVersion(db)
    if (current > latest) {
      throw new StorageError(StorageErrorCode.SchemaTooNew, { version: current, supported: latest })
    }
    // P2-8：打开已有库时先校验已应用的迁移没有被改写；新库没有记录，跳过。
    if (current > 0) verifyAppliedMigrations(db, migrations)
    if (current === latest) return { from: current, to: current, applied }

    if (existed) {
      backupFile = `${file}.v${current}-${now()}.bak`
      db.prepare('VACUUM INTO ?').run(backupFile)
    }

    const pending = migrations.slice(current)
    const conn = db
    const context: MigrationContext = {
      exec: (sql) => void conn.exec(sql),
      query: <T>(sql: string) => conn.prepare(sql).all() as T[],
    }
    let running: Migration | undefined
    try {
      conn.transaction(() => {
        conn.exec(META_DDL)
        for (const migration of pending) {
          running = migration
          migration.up(context)
          conn
            .prepare(
              `INSERT INTO schema_meta (id, version, updated_at) VALUES (1, ?, ?)
               ON CONFLICT (id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
            )
            .run(migration.version, now())
          // P2-8：记录迁移名与内容哈希，启动时校验已发布迁移有没有被改写
          conn
            .prepare(
              `INSERT INTO schema_migrations (version, name, hash) VALUES (?, ?, ?)
               ON CONFLICT (version) DO UPDATE SET name = excluded.name, hash = excluded.hash`,
            )
            .run(migration.version, migration.name, migrationHash(migration))
          applied.push(migrationId(migration))
        }
      })()
    } catch (cause) {
      const failed = running ? migrationId(running) : 'schema_meta'
      throw new StorageError(
        StorageErrorCode.MigrationFailed,
        {
          migration: failed,
          version: current,
          ...(backupFile ? { backupFile } : {}),
        },
        cause,
      )
    }

    pruneMigrationBackups(file, { now })
    return { from: current, to: latest, applied, ...(backupFile ? { backupFile } : {}) }
  } catch (error) {
    db.close()
    db = undefined
    if (error instanceof StorageError && error.code === StorageErrorCode.MigrationFailed) {
      // 事务已回滚；先把失败现场保留为 .failed-<ts>，再用备份恢复数据库，确保不静默删除任何文件。
      if (existed) {
        quarantineDatabaseFiles(file, 'failed', now)
      } else {
        removeDatabaseFiles(file)
      }
      if (backupFile) copyFileSync(backupFile, file)
    }
    throw error
  } finally {
    db?.close()
  }
}
