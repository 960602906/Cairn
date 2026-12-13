/**
 * 记忆读取（M7-02，ADR-0019）：按 Agent 声明的范围，取当前会话可读的 `active` 条目。
 *
 * 查询层就带会话与项目：会话记忆只属于这个会话，项目记忆只属于这个会话所在的项目，全局记忆谁都能读，
 * 其他项目或其他会话的条目根本查不到。普通 `proposed` 创建不进入模型请求；`correct` 提议会立即取代陈旧条目且正文可注入。
 */
import { buildMemoryContext, MEMORY_CORE_MAX_BYTES } from '@cairn/core'
import type { MemoryScope } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'

export interface SessionMemory {
  readonly text: string
  readonly entries: number
  readonly dropped: number
  readonly truncated: boolean
  /** 实际进入正文的条目 id（M10-04），供运行检查器溯源。 */
  readonly memoryIds: readonly string[]
  /** 与 `memoryIds` 同序的条目摘要（M10 视觉打磨）。 */
  readonly memoryItems: readonly {
    readonly memoryId: string
    readonly scope: MemoryScope
    readonly content: string
  }[]
}

/**
 * 没有声明范围、会话不存在或没有可读条目时返回 undefined。
 *
 * M10-03：给出 `query`（本轮用户消息）时，先从 `active` 条目里选 core（约 2 KB），再用检索命中的
 * 条目填满剩余预算（总计约 6 KB）；没有查询时保持原来的“全部候选按 6 KB 裁剪”。实际进入上下文的
 * 条目会累计 `useCount` / `lastUsedAt`。
 */
export function loadSessionMemory(
  storage: Pick<Storage, 'sessions' | 'memories'>,
  sessionId: string,
  scopes: readonly MemoryScope[],
  query?: string,
): SessionMemory | undefined {
  if (scopes.length === 0) return undefined
  const session = storage.sessions.get(sessionId)
  if (!session) return undefined
  const entries = [
    ...storage.memories.list({ sessionId, projectId: session.projectId, status: 'active' }),
    ...storage.memories
      .list({ sessionId, projectId: session.projectId, status: 'proposed' })
      .filter((entry) => entry.proposalKind === 'correct'),
  ].filter((entry) => scopes.includes(entry.scope))
  const recall =
    query === undefined || query.trim() === ''
      ? undefined
      : storage.memories.search({ query, sessionId, projectId: session.projectId, scopes })
  const built = buildMemoryContext(
    entries,
    recall === undefined ? {} : { coreMaxBytes: MEMORY_CORE_MAX_BYTES, recall },
  )
  if (built.text === undefined) return undefined
  storage.memories.touchUsage(built.memoryIds, Date.now())
  const byId = new Map(
    [...entries, ...(recall ?? [])].flatMap((entry) =>
      entry.memoryId === undefined ? [] : [[entry.memoryId, entry] as const],
    ),
  )
  return {
    text: built.text,
    entries: built.included,
    dropped: built.dropped,
    truncated: built.truncated,
    memoryIds: built.memoryIds,
    memoryItems: built.memoryIds.flatMap((memoryId) => {
      const entry = byId.get(memoryId)
      return entry === undefined ? [] : [{ memoryId, scope: entry.scope, content: entry.content }]
    }),
  }
}
