import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StorageError, StorageErrorCode } from '../types.js'
import {
  migrateDatabase,
  migrationId,
  readSchemaVersion,
  sortMigrations,
  type Migration,
} from './migrate.js'

const m1: Migration = {
  version: 1,
  name: 'notes',
  up: (db) => db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)'),
}
const m2: Migration = {
  version: 2,
  name: 'tags',
  up: (db) => db.exec('ALTER TABLE notes ADD COLUMN tag TEXT'),
}
const broken: Migration = {
  version: 2,
  name: 'broken',
  up: (db) => {
    db.exec('ALTER TABLE notes ADD COLUMN tag TEXT')
    db.exec('INSERT INTO notes (text) VALUES (NULL)') // 违反 NOT NULL
  },
}

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cairn-migrate-'))
  file = path.join(dir, 'cairn.db')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function query<T>(sql: string): T[] {
  const db = new Database(file, { readonly: true })
  try {
    return db.prepare(sql).all() as T[]
  } finally {
    db.close()
  }
}

function version(): number {
  const db = new Database(file, { readonly: true })
  try {
    return readSchemaVersion(db)
  } finally {
    db.close()
  }
}

function catchError(fn: () => unknown): StorageError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError)
    return error as StorageError
  }
  throw new Error('expected an error')
}

describe('migrateDatabase', () => {
  it('creates a new database and applies all migrations without a backup', () => {
    const result = migrateDatabase({ file, migrations: [m2, m1], now: () => 42 })
    expect(result).toEqual({ from: 0, to: 2, applied: ['0001_notes', '0002_tags'] })
    expect(version()).toBe(2)
    expect(query('SELECT version, updated_at FROM schema_meta')).toEqual([
      { version: 2, updated_at: 42 },
    ])
    expect(query<{ name: string }>('PRAGMA table_info(notes)').map((c) => c.name)).toEqual([
      'id',
      'text',
      'tag',
    ])
    expect(readdirSync(dir).filter((f) => f.endsWith('.bak'))).toEqual([])
  })

  it('does nothing when the database is up to date', () => {
    migrateDatabase({ file, migrations: [m1, m2] })
    const result = migrateDatabase({ file, migrations: [m1, m2] })
    expect(result).toEqual({ from: 2, to: 2, applied: [] })
    expect(readdirSync(dir).filter((f) => f.endsWith('.bak'))).toEqual([])
  })

  it('backs up an existing database before upgrading it', () => {
    migrateDatabase({ file, migrations: [m1] })
    const db = new Database(file)
    db.prepare("INSERT INTO notes (text) VALUES ('kept')").run()
    db.close()

    const result = migrateDatabase({ file, migrations: [m1, m2], now: () => 7 })
    expect(result).toEqual({
      from: 1,
      to: 2,
      applied: ['0002_tags'],
      backupFile: `${file}.v1-7.bak`,
    })
    expect(version()).toBe(2)
    expect(query('SELECT text, tag FROM notes')).toEqual([{ text: 'kept', tag: null }])

    const backup = new Database(`${file}.v1-7.bak`, { readonly: true })
    expect(readSchemaVersion(backup)).toBe(1)
    expect(backup.prepare('SELECT text FROM notes').all()).toEqual([{ text: 'kept' }])
    backup.close()
  })

  it('restores the database from the backup when a migration fails', () => {
    migrateDatabase({ file, migrations: [m1] })
    const db = new Database(file)
    db.pragma('journal_mode = WAL')
    db.prepare("INSERT INTO notes (text) VALUES ('kept')").run()
    db.close()

    const error = catchError(() =>
      migrateDatabase({ file, migrations: [m1, broken], now: () => 9 }),
    )
    expect(error.code).toBe(StorageErrorCode.MigrationFailed)
    expect(error.params).toMatchObject({ migration: '0002_broken', version: 1 })
    expect(error.cause).toBeInstanceOf(Error)

    expect(version()).toBe(1)
    expect(query<{ name: string }>('PRAGMA table_info(notes)').map((c) => c.name)).toEqual([
      'id',
      'text',
    ])
    expect(query('SELECT text FROM notes')).toEqual([{ text: 'kept' }])
    expect(existsSync(`${file}.v1-9.bak`)).toBe(true)

    // 修正迁移后可以正常升级
    expect(migrateDatabase({ file, migrations: [m1, m2] }).to).toBe(2)
  })

  it('removes a newly created database when its first migration fails', () => {
    const error = catchError(() =>
      migrateDatabase({ file, migrations: [{ ...broken, version: 1 }] }),
    )
    expect(error.params).toEqual({ migration: '0001_broken', version: 0 })
    expect(existsSync(file)).toBe(false)
  })

  it('treats an empty file as a new database', () => {
    writeFileSync(file, '')
    expect(migrateDatabase({ file, migrations: [m1] })).toEqual({
      from: 0,
      to: 1,
      applied: ['0001_notes'],
    })
  })

  it('reports schema_meta when the meta table cannot be created', () => {
    const db = new Database(file)
    db.exec('CREATE TABLE seed (id INTEGER)')
    db.exec('CREATE INDEX schema_meta ON seed (id)')
    db.close()

    const error = catchError(() => migrateDatabase({ file, migrations: [m1], now: () => 3 }))
    expect(error.code).toBe(StorageErrorCode.MigrationFailed)
    expect(error.params).toMatchObject({ migration: 'schema_meta', version: 0 })
    expect(error.cause).toBeInstanceOf(Error)

    // 失败后从备份恢复，原来的表和索引仍然存在。
    const restored = new Database(file, { readonly: true })
    expect(
      restored
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .all('schema_meta'),
    ).toEqual([{ name: 'schema_meta' }])
    restored.close()
  })

  it('refuses to open a database newer than the application', () => {
    migrateDatabase({ file, migrations: [m1, m2] })
    const error = catchError(() => migrateDatabase({ file, migrations: [m1] }))
    expect(error.code).toBe(StorageErrorCode.SchemaTooNew)
    expect(error.params).toEqual({ version: 2, supported: 1 })
    expect(version()).toBe(2)
    expect(readdirSync(dir).filter((f) => f.endsWith('.bak'))).toEqual([])
  })
})

describe('migration checksums (P2-8)', () => {
  it('records a stable v2 hash of every applied migration', () => {
    migrateDatabase({ file, migrations: [m1, m2] })
    const rows = query<{ version: number; name: string; hash: string }>(
      'SELECT version, name, hash FROM schema_migrations ORDER BY version',
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ version: 1, name: 'notes' })
    expect(rows[1]).toMatchObject({ version: 2, name: 'tags' })
    expect(rows[0]!.hash).toMatch(/^v2:[0-9a-f]{64}$/)
    expect(rows[0]!.hash).not.toBe(rows[1]!.hash)
  })

  it('opens when the compiled body changes but the id and name stay the same', () => {
    migrateDatabase({ file, migrations: [m1, m2] })
    // 迁移的 SQL 文本/函数源文本不属于 v2 摘要：打包器或格式化改变输出时不能锁库。
    const rewritten: Migration = {
      ...m1,
      up: (db) => db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT, extra INTEGER)'),
    }
    expect(() => migrateDatabase({ file, migrations: [rewritten, m2] })).not.toThrow()
  })

  it('accepts a v1 up.toString() hash without overwriting it', () => {
    migrateDatabase({ file, migrations: [m1] })
    const db = new Database(file)
    // 模拟 v1 记录：64 位十六进制、由旧构建的 up.toString() 算出。
    db.prepare('UPDATE schema_migrations SET hash = ? WHERE version = 1').run('a'.repeat(64))
    db.close()

    expect(() => migrateDatabase({ file, migrations: [m1] })).not.toThrow()
    // 保留旧值，降级回旧版本时仍能通过旧版校验。
    const [row] = query<{ hash: string }>('SELECT hash FROM schema_migrations WHERE version = 1')
    expect(row!.hash).toBe('a'.repeat(64))
  })

  it('rejects an empty or malformed legacy hash instead of silently accepting it', () => {
    migrateDatabase({ file, migrations: [m1] })
    const db = new Database(file)
    db.prepare('UPDATE schema_migrations SET hash = ? WHERE version = 1').run('broken')
    db.close()
    const error = catchError(() => migrateDatabase({ file, migrations: [m1] }))
    expect(error.code).toBe(StorageErrorCode.MigrationMismatch)
  })

  it('refuses to open when a v2 hash does not match', () => {
    migrateDatabase({ file, migrations: [m1, m2] })
    const db = new Database(file)
    db.prepare('UPDATE schema_migrations SET hash = ? WHERE version = 1').run(
      `v2:${'0'.repeat(64)}`,
    )
    db.close()
    const error = catchError(() => migrateDatabase({ file, migrations: [m1, m2] }))
    expect(error.code).toBe(StorageErrorCode.MigrationMismatch)
    expect(error.params).toEqual({ version: 1, name: 'notes' })
  })

  it('refuses to open when the database applied a migration this version does not ship', () => {
    migrateDatabase({ file, migrations: [m1] })
    // 模拟降级：库里记录了版本 2，但当前版本不包含这个迁移
    const db = new Database(file)
    db.prepare('INSERT INTO schema_migrations (version, name, hash) VALUES (2, ?, ?)').run(
      'ghost',
      'f'.repeat(64),
    )
    db.close()
    const error = catchError(() => migrateDatabase({ file, migrations: [m1] }))
    expect(error.code).toBe(StorageErrorCode.MigrationMismatch)
    // 记录的版本没有对应迁移：名字沿用记录里的值
    expect(error.params).toEqual({ version: 2, name: 'ghost' })
  })

  it('refuses to open when a recorded migration name does not match', () => {
    migrateDatabase({ file, migrations: [m1, m2] })
    const db = new Database(file)
    db.prepare('UPDATE schema_migrations SET name = ? WHERE version = 1').run('rewritten')
    db.close()
    const error = catchError(() => migrateDatabase({ file, migrations: [m1, m2] }))
    expect(error.code).toBe(StorageErrorCode.MigrationMismatch)
    expect(error.params).toEqual({ version: 1, name: 'notes' })
  })

  it('skips verification and backfills records for databases migrated before checksums existed', () => {
    migrateDatabase({ file, migrations: [m1] })
    // 模拟这一版之前的老库：没有 schema_migrations 表
    const db = new Database(file)
    db.exec('DROP TABLE schema_migrations')
    db.close()

    const result = migrateDatabase({ file, migrations: [m1, m2] })
    expect(result.applied).toEqual(['0002_tags'])
    expect(version()).toBe(2)
    // 只补记了新应用的迁移；老迁移无从校验，不假装能校验
    const rows = query<{ version: number; name: string; hash: string }>(
      'SELECT version, name, hash FROM schema_migrations ORDER BY version',
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ version: 2, name: 'tags' })
  })
})

describe('readSchemaVersion', () => {
  it('is 0 without schema_meta or without its row', () => {
    const db = new Database(':memory:')
    expect(readSchemaVersion(db)).toBe(0)
    db.exec(
      'CREATE TABLE schema_meta (id INTEGER PRIMARY KEY, version INTEGER, updated_at INTEGER)',
    )
    expect(readSchemaVersion(db)).toBe(0)
    db.close()
  })
})

describe('sortMigrations', () => {
  it('sorts and requires versions 1..n without gaps or duplicates', () => {
    expect(sortMigrations([m2, m1]).map(migrationId)).toEqual(['0001_notes', '0002_tags'])
    expect(sortMigrations([])).toEqual([])
    expect(() => sortMigrations([m2])).toThrow('0002_tags at #1')
    expect(() => sortMigrations([m1, { ...m1, name: 'again' }])).toThrow('0001_again at #2')
  })
})
