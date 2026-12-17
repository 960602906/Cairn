import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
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

  it('persists memory_vectors in SQLite, counts by model, and cascades on delete', () => {
    const storage = openSqliteStorage({ file: tempFile() })
    const entry = storage.memories.create({
      memoryId: 'm1',
      scope: 'global',
      content: 'Always run pnpm typecheck',
    })
    const proposed = storage.memories.propose({
      memoryId: 'm2',
      scope: 'global',
      content: 'Proposed memory should not be counted in active total',
    })
    void proposed

    expect(storage.memories.countVectors('openai:text-embedding-3-small')).toEqual({
      indexed: 0,
      total: 1,
    })
    expect(storage.memories.listUnindexedMemoryIds('openai:text-embedding-3-small')).toEqual(['m1'])

    storage.memories.upsertVector({
      memoryId: entry.memoryId,
      model: 'openai:text-embedding-3-small',
      dims: 3,
      vector: [0.1, 0.2, 0.3],
    })
    expect(storage.memories.getVector('m1')).toMatchObject({
      memoryId: 'm1',
      model: 'openai:text-embedding-3-small',
      dims: 3,
      vector: [0.1, 0.2, 0.3],
    })
    expect(storage.memories.countVectors('openai:text-embedding-3-small')).toEqual({
      indexed: 1,
      total: 1,
    })
    expect(storage.memories.countVectors('gemini:text-embedding-004')).toEqual({
      indexed: 0,
      total: 1,
    })

    // Deleting the memory entry cascades to memory_vectors.
    storage.memories.delete('m1')
    expect(storage.memories.getVector('m1')).toBeUndefined()
    storage.close()
  })

  it('handles malformed vector rows, missing memories, and explicit vector deletion', () => {
    const file = tempFile()
    const storage = openSqliteStorage({ file })
    const entry = storage.memories.create({
      memoryId: 'm1',
      scope: 'global',
      content: 'Keep vector payload valid',
    })
    expect(() =>
      storage.memories.upsertVector({ memoryId: 'missing', model: 'm', dims: 1, vector: [1] }),
    ).toThrow()
    storage.memories.upsertVector({ memoryId: entry.memoryId, model: 'm', dims: 2, vector: [1, 2] })

    const db = new Database(file)
    try {
      for (const invalid of ['not-json', '{"a":1}', '[1,"x"]']) {
        db.prepare('UPDATE memory_vectors SET vector = ? WHERE memory_id = ?').run(
          invalid,
          entry.memoryId,
        )
        expect(storage.memories.getVector(entry.memoryId)).toBeUndefined()
      }
    } finally {
      db.close()
    }

    storage.memories.upsertVector({ memoryId: entry.memoryId, model: 'm', dims: 1, vector: [1] })
    storage.memories.deleteVector(entry.memoryId)
    expect(storage.memories.getVector(entry.memoryId)).toBeUndefined()
    storage.close()
  })
})
