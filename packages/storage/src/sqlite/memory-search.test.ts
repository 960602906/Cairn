import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openSqliteStorage } from './storage.js'

const dirs: string[] = []
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-memory-search-'))
  dirs.push(dir)
  return path.join(dir, 'cairn.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('SQLite 记忆检索（混合语种 recall）', () => {
  it('FTS 与 LIKE 路径都能在仅部分词项命中时召回中文条目', () => {
    const storage = openSqliteStorage({ file: tempFile() })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '召回',
    })

    storage.memories.create({
      memoryId: 'pet',
      scope: 'session',
      sessionId: 's1',
      content: '虚拟仓鼠「月桂叶饼干」（Nimbus-Copper-55）的日常：种子混合粮为主，少喂新鲜蔬菜。',
    })
    storage.memories.create({
      memoryId: 'noise',
      scope: 'session',
      sessionId: 's1',
      content: 'English hamster breeding article bookmark; not the user hamster memory.',
    })

    const search = (query: string) =>
      storage.memories
        .search({ query, projectId: 'p1', sessionId: 's1', scopes: ['session'] })
        .map((e) => e.memoryId)

    // 两字符「仓鼠」走 LIKE；与「hamster」组合时旧逻辑要求 AND 全命中导致漏召回。
    expect(search('仓鼠 hamster')[0]).toBe('pet')
    expect(search('虚拟仓鼠 饮食')).toEqual(['pet'])

    storage.close()
  })
})
