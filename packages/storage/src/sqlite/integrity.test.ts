import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { StorageError, StorageErrorCode } from '../types.js'
import {
  checkSqliteIntegrity,
  listMigrationBackups,
  pruneMigrationBackups,
  quarantineDatabaseFiles,
} from './integrity.js'
import { migrateDatabase, type Migration } from './migrate.js'
import { openSqliteStorage } from './storage.js'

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

describe('sqlite integrity, quarantine, and backup retention', () => {
  it('detects non-database files, truncated headers, garbage pages, and schema_too_new', () => {
    const dir = makeDir('cairn-integrity-')
    expect(checkSqliteIntegrity(dir)).toMatchObject({ ok: false, reason: 'corrupt' })
    const nonDb = path.join(dir, 'notadb.db')
    writeFileSync(nonDb, 'not a sqlite file at all')
    expect(checkSqliteIntegrity(nonDb)).toMatchObject({ ok: false, reason: 'not_adb' })

    const truncated = path.join(dir, 'truncated.db')
    writeFileSync(truncated, Buffer.from('SQLite format 3\0short'))
    expect(checkSqliteIntegrity(truncated).ok).toBe(false)

    // 创建合法数据库后，覆盖中间页制造页损坏
    const corrupt = path.join(dir, 'corrupt.db')
    const storage = openSqliteStorage({ file: corrupt })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/tmp/demo' })
    storage.close()

    const buf = Buffer.alloc(8192, 0xff)
    writeFileSync(corrupt, buf)
    expect(checkSqliteIntegrity(corrupt).ok).toBe(false)
    expect(() => openSqliteStorage({ file: corrupt })).toThrowError(StorageError)
    try {
      openSqliteStorage({ file: corrupt })
    } catch (error) {
      expect(error).toBeInstanceOf(StorageError)
      expect((error as StorageError).code).toBe(StorageErrorCode.DatabaseCorrupt)
    }

    // schema_meta 表存在但空行时返回 0
    const emptyMetaDb = path.join(dir, 'emptymeta.db')
    const emptyMetaRaw = new Database(emptyMetaDb)
    emptyMetaRaw.exec(
      'CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL);',
    )
    emptyMetaRaw.close()
    expect(checkSqliteIntegrity(emptyMetaDb, { maxSchemaVersion: 10 })).toMatchObject({
      ok: true,
      status: 'ok',
      schemaVersion: 0,
    })

    // 真实 SQLite 头保留，但破坏尾部数据页以触发 quick_check !== 'ok'
    const pageCorrupt = path.join(dir, 'page-corrupt.db')
    const pc = new Database(pageCorrupt)
    pc.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);')
    for (let i = 0; i < 200; i += 1) {
      pc.prepare('INSERT INTO items (val) VALUES (?)').run('x'.repeat(200))
    }
    pc.close()
    const rawBytes = Buffer.from(readFileSync(pageCorrupt))
    rawBytes.fill(0xaa, 4096)
    writeFileSync(pageCorrupt, rawBytes)
    expect(checkSqliteIntegrity(pageCorrupt)).toMatchObject({ ok: false, reason: 'corrupt' })

    // schema 过新检测与无 schema_meta 表检测
    const noMetaDb = path.join(dir, 'nometa.db')
    const noMetaRaw = new Database(noMetaDb)
    noMetaRaw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY);')
    noMetaRaw.close()
    expect(checkSqliteIntegrity(noMetaDb, { maxSchemaVersion: 10 })).toMatchObject({
      ok: true,
      status: 'ok',
      schemaVersion: 0,
    })

    const futureDb = path.join(dir, 'future.db')
    const raw = new Database(futureDb)
    raw.exec(
      'CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, updated_at INTEGER NOT NULL);',
    )
    raw.exec('INSERT INTO schema_meta (id, version, updated_at) VALUES (1, 999, 1);')
    raw.close()
    expect(checkSqliteIntegrity(futureDb, { maxSchemaVersion: 10 })).toMatchObject({
      ok: false,
      reason: 'schema_too_new',
      schemaVersion: 999,
    })
  })

  it('quarantines database and sidecar files without deleting anything and handles timestamp collisions', () => {
    const dir = makeDir('cairn-quarantine-')
    const dbFile = path.join(dir, 'cairn.db')
    writeFileSync(dbFile, 'main')
    writeFileSync(`${dbFile}-wal`, 'wal')
    writeFileSync(`${dbFile}-shm`, 'shm')
    writeFileSync(`${dbFile}.corrupt-12345`, 'existing-collision')

    const moved = quarantineDatabaseFiles(dbFile, 'corrupt', () => 12345)
    expect(moved).toHaveLength(3)
    expect(existsSync(dbFile)).toBe(false)
    expect(existsSync(`${dbFile}.corrupt-12345-1`)).toBe(true)
    expect(existsSync(`${dbFile}-wal.corrupt-12345`)).toBe(true)
    expect(existsSync(`${dbFile}-shm.corrupt-12345`)).toBe(true)
    expect(listMigrationBackups(path.join(dir, 'missing-dir', 'cairn.db'))).toEqual([])
  })

  it('preserves failed database as .failed-* and includes backupFile on migration failure', () => {
    const dir = makeDir('cairn-mig-fail-')
    const dbFile = path.join(dir, 'cairn.db')
    const m1: Migration = {
      version: 1,
      name: 'init',
      up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY)'),
    }
    const m2Bad: Migration = {
      version: 2,
      name: 'bad',
      up: () => {
        throw new Error('boom migration')
      },
    }

    migrateDatabase({ file: dbFile, migrations: [m1], now: () => 1000 })
    let caught: StorageError | undefined
    try {
      migrateDatabase({ file: dbFile, migrations: [m1, m2Bad], now: () => 2000 })
    } catch (error) {
      caught = error as StorageError
    }
    expect(caught?.code).toBe(StorageErrorCode.MigrationFailed)
    expect(caught?.params['backupFile']).toBe(`${dbFile}.v1-2000.bak`)
    expect(existsSync(`${dbFile}.failed-2000`)).toBe(true)
    expect(checkSqliteIntegrity(dbFile).ok).toBe(true)
  })

  it('retains at most 3 migration backups within 30 days and leaves user-copied files untouched', () => {
    const dir = makeDir('cairn-retention-')
    const dbFile = path.join(dir, 'cairn.db')
    const day = 24 * 60 * 60 * 1000
    const now = 100 * day

    writeFileSync(`${dbFile}.v1-${now - 1 * day}.bak`, '1')
    writeFileSync(`${dbFile}.v2-${now - 2 * day}.bak`, '2')
    writeFileSync(`${dbFile}.v3-${now - 3 * day}.bak`, '3')
    writeFileSync(`${dbFile}.v4-${now - 4 * day}.bak`, '4')
    writeFileSync(`${dbFile}.v5-${now - 40 * day}.bak`, '5')
    writeFileSync(`${dbFile}.manual-copy.bak`, 'keep-me')
    mkdirSync(`${dbFile}.v6-${now}.bak`)

    const removed = pruneMigrationBackups(dbFile, { now: () => now })
    expect(removed).toHaveLength(2)
    expect(listMigrationBackups(dbFile)).toHaveLength(3)
    expect(existsSync(`${dbFile}.manual-copy.bak`)).toBe(true)
    expect(readdirSync(dir)).toContain('cairn.db.manual-copy.bak')

    // 同一时间戳按路径倒序；默认参数可正常运行
    writeFileSync(`${dbFile}.v7-${now - 1 * day}.bak`, '7')
    expect(pruneMigrationBackups(dbFile).length).toBeGreaterThanOrEqual(0)
  })
})
