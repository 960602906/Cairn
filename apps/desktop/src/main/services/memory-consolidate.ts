/**
 * 记忆空闲巩固（M10-04）：合并近似重复条目并给长期未用的低分条目降权。
 */
import { isNearDuplicate } from '@cairn/core'
import { EventTypes, type MemoryEntry } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'

export function runMemoryConsolidation(deps: {
  readonly memories: Pick<Storage['memories'], 'listAll' | 'supersede' | 'pin' | 'setImportance'>
  readonly events: Pick<SessionEventService, 'publish'>
  readonly now: number
  readonly sessionId?: string | undefined
  readonly idleBeforeMs?: number | undefined
  readonly decayStep?: number | undefined
}): { readonly merged: number; readonly decayed: number } {
  const at = deps.now
  const idleBefore = deps.idleBeforeMs ?? 90 * 24 * 60 * 60 * 1000
  const decayStep = deps.decayStep ?? 0.1
  const score = (entry: MemoryEntry): readonly number[] => [
    Number(entry.pinned),
    entry.importance,
    entry.useCount,
    entry.lastUsedAt ?? 0,
    entry.updatedAt,
  ]
  const better = (left: MemoryEntry, right: MemoryEntry): number => {
    const a = score(left)
    const b = score(right)
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) return b[index]! - a[index]!
    }
    return 0
  }

  const groups = new Map<string, MemoryEntry[]>()
  for (const entry of deps.memories.listAll({ status: 'active' })) {
    const key = `${entry.scope}\u0000${entry.sessionId ?? ''}\u0000${entry.projectId ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }

  let merged = 0
  for (const group of groups.values()) {
    const kept: MemoryEntry[] = []
    for (const entry of [...group].sort(better)) {
      const index = kept.findIndex((keeper) => isNearDuplicate(keeper.content, entry.content))
      if (index === -1) {
        kept.push(entry)
        continue
      }
      let keeper = kept[index]!
      deps.memories.supersede(entry.memoryId, keeper.memoryId)
      if (entry.pinned && !keeper.pinned) {
        keeper = deps.memories.pin(keeper.memoryId, true)
      }
      if (entry.importance > keeper.importance) {
        keeper = deps.memories.setImportance(keeper.memoryId, entry.importance)
      }
      kept[index] = keeper
      merged += 1
      const eventSession = keeper.sessionId ?? entry.sessionId ?? deps.sessionId
      if (eventSession !== undefined) {
        deps.events.publish([
          {
            v: 1,
            sessionId: eventSession,
            runId: deps.sessionId ?? eventSession,
            ts: at,
            type: EventTypes.MEMORY_MERGED,
            payload: { memoryId: entry.memoryId, mergedInto: keeper.memoryId },
          },
        ])
      }
    }
  }

  let decayed = 0
  for (const entry of deps.memories.listAll({ status: 'active' })) {
    if (entry.pinned || entry.importance <= 0.1) continue
    const lastTouched = entry.lastUsedAt ?? entry.updatedAt
    if (lastTouched >= at - idleBefore) continue
    const next = Math.max(0.1, Math.round((entry.importance - decayStep) * 100) / 100)
    if (next >= entry.importance) continue
    deps.memories.setImportance(entry.memoryId, next)
    decayed += 1
  }

  return { merged, decayed }
}
