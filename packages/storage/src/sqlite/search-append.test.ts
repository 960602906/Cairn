import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from '../testing/store-contract.js'
import { openSqliteStorage } from './storage.js'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('SQLite 全文索引批量写入（M11-01）', () => {
  it('同一次 append 内按会话合并正文，后续 append 继续追加', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-search-append-'))
    dirs.push(dir)
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn.db') })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    for (const sessionId of ['s1', 's2']) {
      storage.sessions.create({
        sessionId,
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: sessionId,
      })
    }

    // 一次 append 里同一会话有多条消息，另有另一个会话：合并后分别写入各自会话。
    storage.events.append([
      userEvent('s1', 1, 'alpha bravo'),
      userEvent('s1', 2, 'charlie delta'),
      userEvent('s2', 1, 'echo foxtrot'),
    ])
    const ids = (query: string) => storage.sessions.searchText(query).map((hit) => hit.sessionId)
    expect(ids('alpha')).toEqual(['s1'])
    expect(ids('charlie')).toEqual(['s1'])
    expect(ids('echo')).toEqual(['s2'])

    // 后续 append 走已有的会话正文（upsert 追加），不会覆盖前面的内容。
    storage.events.append([userEvent('s1', 3, 'golf hotel')])
    expect(ids('golf')).toEqual(['s1'])
    expect(ids('alpha')).toEqual(['s1'])
    storage.close()
  })
})
