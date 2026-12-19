/**
 * 内存存储的记忆向量实现（与 SQLite `memory_vectors` 对齐）。
 */
import type { MemoryDeps } from './memory-state.js'
import { StorageError, StorageErrorCode, type MemoryStore } from './types.js'

type VectorMethods = Pick<
  MemoryStore,
  'getVector' | 'upsertVector' | 'deleteVector' | 'countVectors' | 'listUnindexedMemoryIds'
>

export function createMemoryVectorsStore(deps: MemoryDeps): VectorMethods {
  return {
    getVector(memoryId) {
      const record = deps.live().memoryVectors.get(memoryId)
      return record ? deps.copy(record) : undefined
    },
    upsertVector(record) {
      const s = deps.live()
      if (!s.memories.has(record.memoryId)) {
        throw new StorageError(StorageErrorCode.NotFound, { memoryId: record.memoryId })
      }
      const next = { ...record, updatedAt: deps.now() }
      s.memoryVectors.set(record.memoryId, deps.copy(next))
      return deps.copy(next)
    },
    deleteVector(memoryId) {
      deps.live().memoryVectors.delete(memoryId)
    },
    countVectors(model) {
      const s = deps.live()
      let total = 0
      let indexed = 0
      for (const entry of s.memories.values()) {
        if (entry.status !== 'active' || entry.supersededBy !== undefined) continue
        total += 1
        const vec = s.memoryVectors.get(entry.memoryId)
        if (vec && vec.model === model) indexed += 1
      }
      return { indexed, total }
    },
    listUnindexedMemoryIds(model, limit = 20) {
      const s = deps.live()
      const capped = Math.max(1, Math.min(200, limit))
      const out: { memoryId: string; updatedAt: number }[] = []
      for (const entry of s.memories.values()) {
        if (entry.status !== 'active' || entry.supersededBy !== undefined) continue
        const vec = s.memoryVectors.get(entry.memoryId)
        if (!vec || vec.model !== model) {
          out.push({ memoryId: entry.memoryId, updatedAt: entry.updatedAt })
        }
      }
      return out
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, capped)
        .map((item) => item.memoryId)
    },
  }
}
