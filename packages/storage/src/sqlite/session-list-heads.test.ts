import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { EventTypes, type PersistedEvent } from '@cairn/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { openSqliteStorage, type SqliteStorage } from './storage.js'

const opened: SqliteStorage[] = []
let dir: string | undefined

afterEach(() => {
  for (const storage of opened) {
    try {
      storage.close()
    } catch {
      // 用例里已经关闭过。
    }
  }
  opened.length = 0
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

function open(file: string): SqliteStorage {
  const storage = openSqliteStorage({ file })
  opened.push(storage)
  return storage
}

function setup(): { readonly file: string; readonly storage: SqliteStorage } {
  dir = mkdtempSync(path.join(tmpdir(), 'cairn-list-heads-'))
  const file = path.join(dir, 'cairn.db')
  const storage = open(file)
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: '/work/demo',
    title: 's1',
  })
  return { file, storage }
}

function userEvent(sessionId: string, seq: number): PersistedEvent {
  return {
    v: 1,
    sessionId,
    seq,
    runId: 'r1',
    ts: seq,
    type: EventTypes.MESSAGE_USER,
    payload: { messageId: `m${seq}`, content: [{ type: 'text', text: 'x' }] },
  }
}

describe('session list head projection (SQLite)', () => {
  it('persists a clean head and marks it dirty after reopen and append', () => {
    const { file, storage } = setup()
    const team = {
      teamId: 'team-1',
      name: { 'zh-CN': '团队' },
      version: 1,
      pattern: 'review-loop' as const,
    }
    storage.sessionListHeads.writeClean([
      { sessionId: 's1', crash: true, team, rootState: 'thinking' },
    ])
    storage.close()

    const reopened = open(file)
    expect(reopened.sessionListHeads.read(['s1'])).toEqual([
      { sessionId: 's1', dirty: false, crash: true, team, rootState: 'thinking' },
    ])
    reopened.events.append([userEvent('s1', 1)])
    expect(reopened.sessionListHeads.read(['s1'])[0]).toMatchObject({
      sessionId: 's1',
      dirty: true,
    })
  })

  it('treats corrupt projection rows as dirty instead of returning bad state', () => {
    const { file, storage } = setup()
    storage.sessionListHeads.writeClean([{ sessionId: 's1', crash: false }])
    storage.close()

    for (const [column, value] of [
      ['team', 'not-json'],
      ['team', '1'],
      ['root_run_state', 'bogus'],
    ] as const) {
      const db = new Database(file)
      db.prepare(
        'UPDATE session_list_heads SET team = NULL, root_run_state = NULL, dirty = 0 WHERE session_id = ?',
      ).run('s1')
      db.prepare(`UPDATE session_list_heads SET ${column} = ? WHERE session_id = ?`).run(
        value,
        's1',
      )
      db.close()
      const reopened = open(file)
      expect(reopened.sessionListHeads.read(['s1'])).toEqual([
        { sessionId: 's1', dirty: true, crash: false },
      ])
      reopened.close()
    }
  })

  it('handles empty reads and chunks beyond the SQLite variable limit', () => {
    const { storage } = setup()
    expect(storage.sessionListHeads.read([])).toEqual([])
    expect(() => storage.sessionListHeads.writeClean([])).not.toThrow()

    const ids = Array.from({ length: 1001 }, (_unused, index) => `missing-${index}`)
    const heads = storage.sessionListHeads.read(ids)
    expect(heads).toHaveLength(1001)
    expect(heads[0]).toEqual({ sessionId: 'missing-0', dirty: true, crash: false })
    expect(heads[1000]).toEqual({ sessionId: 'missing-1000', dirty: true, crash: false })
  })

  it('rolls back dirty marking when an append fails', () => {
    const { storage } = setup()
    storage.sessionListHeads.writeClean([{ sessionId: 's1', crash: false }])
    expect(() => storage.events.append([userEvent('s1', 1), userEvent('s1', 1)])).toThrow()
    expect(storage.sessionListHeads.read(['s1'])).toEqual([
      { sessionId: 's1', dirty: false, crash: false },
    ])
  })
})
