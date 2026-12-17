import { describe, expect, it } from 'vitest'
import { createMemoryStorage } from './memory.js'
import { describeStorageContract, userEvent } from './testing/store-contract.js'

describeStorageContract('memory', (now) => createMemoryStorage({ now }))

describe('createMemoryStorage', () => {
  it('uses Date.now by default', () => {
    const storage = createMemoryStorage()
    const before = Date.now()
    const project = storage.projects.create({ projectId: 'p', name: 'P', path: '/p' })
    expect(project.createdAt).toBeGreaterThanOrEqual(before)
    expect(project.createdAt).toBeLessThanOrEqual(Date.now())
  })

  it('does not support database snapshots', () => {
    const storage = createMemoryStorage()
    expect(() => storage.backup('/unused.db')).toThrow('memory storage does not support backup')
    storage.close()
  })

  it('refuses to be used after close', () => {
    const storage = createMemoryStorage()
    storage.close()
    expect(() => storage.projects.list()).toThrow('storage is closed')
    expect(() => storage.events.append([userEvent('s', 1)])).toThrow('storage is closed')
  })

  it('stores vectors, rejects unknown memories, and skips inactive or superseded entries', () => {
    let now = 100
    const storage = createMemoryStorage({ now: () => now })
    const a = storage.memories.create({ memoryId: 'a', scope: 'global', content: 'A' })
    const b = storage.memories.create({ memoryId: 'b', scope: 'global', content: 'B' })
    now = 110
    storage.memories.create({ memoryId: 'c', scope: 'global', content: 'C' })
    now = 120
    const d = storage.memories.create({ memoryId: 'd', scope: 'global', content: 'D' })
    storage.memories.propose({ memoryId: 'p', scope: 'global', content: 'P' })
    storage.memories.supersede(b.memoryId, 'c')

    expect(() =>
      storage.memories.upsertVector({ memoryId: 'missing', model: 'm', dims: 1, vector: [1] }),
    ).toThrow()
    expect(storage.memories.getVector(a.memoryId)).toBeUndefined()
    expect(storage.memories.countVectors('m')).toEqual({ indexed: 0, total: 3 })
    expect(storage.memories.listUnindexedMemoryIds('m')).toEqual(['d', 'c', 'a'])
    storage.memories.upsertVector({ memoryId: a.memoryId, model: 'm', dims: 1, vector: [1] })
    expect(storage.memories.countVectors('m')).toEqual({ indexed: 1, total: 3 })
    expect(storage.memories.countVectors('other')).toEqual({ indexed: 0, total: 3 })
    expect(storage.memories.listUnindexedMemoryIds('m', 0)).toEqual(['d'])
    storage.memories.upsertVector({ memoryId: d.memoryId, model: 'm', dims: 1, vector: [2] })
    expect(storage.memories.listUnindexedMemoryIds('m')).toEqual(['c'])
    storage.memories.deleteVector(a.memoryId)
    expect(storage.memories.getVector(a.memoryId)).toBeUndefined()
  })
})
