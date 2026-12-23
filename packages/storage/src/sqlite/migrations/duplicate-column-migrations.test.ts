import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import type { MigrationContext } from '../migrate.js'
import { sessionAutoHandleInbox } from './0042-session-auto-handle-inbox.js'
import { sessionWorkspaceReclaimed } from './0045-session-workspace-reclaimed.js'
import { sessionForkLineage } from './0049-session-fork-lineage.js'

function sessionsTable(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE sessions (
      session_id TEXT PRIMARY KEY,
      title TEXT NOT NULL
    )
  `)
  return db
}

function asMigrationContext(db: Database.Database): MigrationContext {
  return {
    exec: (sql) => void db.exec(sql),
    query: <T>(sql: string) => db.prepare(sql).all() as T[],
  }
}

describe('duplicate-column tolerant migrations', () => {
  it.each([
    ['session-auto-handle-inbox', sessionAutoHandleInbox, 'auto_handle_inbox'],
    ['session-workspace-reclaimed', sessionWorkspaceReclaimed, 'workspace_reclaimed'],
    ['session-fork-lineage', sessionForkLineage, 'forked_from_session_id'],
  ] as const)('%s ignores duplicate column errors', (_name, migration, column) => {
    const db = sessionsTable()
    db.exec(`ALTER TABLE sessions ADD COLUMN ${column} TEXT`)
    expect(() => migration.up(asMigrationContext(db))).not.toThrow()
    db.close()
  })

  it.each([
    ['session-auto-handle-inbox', sessionAutoHandleInbox],
    ['session-workspace-reclaimed', sessionWorkspaceReclaimed],
    ['session-fork-lineage', sessionForkLineage],
  ] as const)('%s rethrows non-duplicate failures', (_name, migration) => {
    const db = sessionsTable()
    const ctx = asMigrationContext(db)
    const exec = vi.spyOn(ctx, 'exec').mockImplementation(() => {
      throw new Error('disk full')
    })
    expect(() => migration.up(ctx)).toThrow('disk full')
    exec.mockRestore()
    db.close()
  })
})
