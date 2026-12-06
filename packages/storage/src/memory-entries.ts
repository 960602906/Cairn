/** 两个存储实现共用的记忆条目检查（M7-01，ADR-0019）。 */
import type { MemoryScope } from '@cairn/protocol'
import { StorageError, StorageErrorCode, type ProposeMemoryInput } from './types.js'

/**
 * 范围与归属必须一一对应：会话记忆属于一个会话，项目记忆属于一个项目，全局记忆不属于任何一方。
 * 内容不能为空（只含空白字符也不行），避免写入一条读不出任何信息的记忆。
 */
export function checkMemoryOwner(input: ProposeMemoryInput): void {
  const { scope, projectId, sessionId, content } = input
  const consistent =
    scope === 'global'
      ? projectId === undefined && sessionId === undefined
      : scope === 'project'
        ? projectId !== undefined && sessionId === undefined
        : sessionId !== undefined && projectId === undefined
  if (!consistent || content.trim().length === 0) {
    throw new StorageError(StorageErrorCode.InvalidRecord, { memoryId: input.memoryId, scope })
  }
}

/** 编辑内容时的检查；编辑不改变范围与归属。 */
export function checkMemoryContent(content: string): void {
  if (content.trim().length === 0) {
    throw new StorageError(StorageErrorCode.InvalidRecord, { field: 'content' })
  }
}

/** 重要性必须在 0～1 之间（M10-01）；省略时由调用方填默认值。 */
export function checkMemoryImportance(importance: number): void {
  if (!Number.isFinite(importance) || importance < 0 || importance > 1) {
    throw new StorageError(StorageErrorCode.InvalidRecord, { field: 'importance' })
  }
}

/** 列表顺序：会话、项目、全局（M7-02 的上下文组装按这个顺序追加）。 */
export const MEMORY_SCOPE_ORDER: Readonly<Record<MemoryScope, number>> = {
  session: 0,
  project: 1,
  global: 2,
}

/** 查询是否能在当前会话/项目里读到这条记忆（M10-03：检索与 list 使用同一套隔离规则）。 */
export function memoryVisibleTo(
  entry: Pick<ProposeMemoryInput, 'scope' | 'sessionId' | 'projectId'>,
  sessionId: string | undefined,
  projectId: string | undefined,
): boolean {
  if (entry.scope === 'global') return true
  if (entry.scope === 'project') {
    return projectId !== undefined && entry.projectId === projectId
  }
  return sessionId !== undefined && entry.sessionId === sessionId
}

/** 把查询拆成小写词项；空白查询没有词项。 */
export function memoryQueryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '')
}

/** 至少一个词项在正文中出现才计分；命中词项越多、出现次数越多分数越高。 */
export function memorySearchRelevance(
  content: string,
  terms: readonly string[],
): number | undefined {
  if (terms.length === 0) return undefined
  const haystack = content.toLowerCase()
  let matchedTerms = 0
  let matchedCjkTerms = 0
  let occurrences = 0
  for (const term of terms) {
    if (!haystack.includes(term)) continue
    matchedTerms += 1
    if (/[\u4e00-\u9fff]/u.test(term)) matchedCjkTerms += 1
    let index = haystack.indexOf(term)
    while (index !== -1) {
      occurrences += 1
      index = haystack.indexOf(term, index + term.length)
    }
  }
  if (matchedTerms === 0) return undefined
  return matchedTerms * 10_000 + matchedCjkTerms * 1_000 + occurrences
}

/** @deprecated 使用 {@link memorySearchRelevance}；保留名称供旧调用点。 */
export function memoryMatchCount(content: string, terms: readonly string[]): number | undefined {
  return memorySearchRelevance(content, terms)
}

type MemorySearchRankable = Readonly<{
  content: string
  pinned: boolean
  importance: number
  useCount: number
  lastUsedAt?: number
  updatedAt: number
}>

/** 按相关度与 M10-03 元数据排序，截断到 `limit`。 */
export function rankMemorySearchResults<T extends MemorySearchRankable>(
  entries: readonly T[],
  terms: readonly string[],
  limit: number,
): T[] {
  return entries
    .map((entry) => ({ entry, score: memorySearchRelevance(entry.content, terms) }))
    .filter((item): item is { entry: T; score: number } => item.score !== undefined)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.entry.pinned) - Number(a.entry.pinned) ||
        b.entry.importance - a.entry.importance ||
        b.entry.useCount - a.entry.useCount ||
        (b.entry.lastUsedAt ?? 0) - (a.entry.lastUsedAt ?? 0) ||
        b.entry.updatedAt - a.entry.updatedAt,
    )
    .slice(0, limit)
    .map((item) => item.entry)
}
