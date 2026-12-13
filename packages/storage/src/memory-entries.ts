/** 两个存储实现共用的记忆条目检查（M7-01，ADR-0019）。 */
import type { MemoryScope } from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type MemoryRejectionKey,
  type ProposeMemoryInput,
} from './types.js'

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
export function memoryRejectionStorageKey(key: MemoryRejectionKey): string {
  return `${key.scope}\u0000${key.sessionId ?? ''}\u0000${key.projectId ?? ''}\u0000${key.contentHash}`
}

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

const SEARCH_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'do',
  'how',
  'i',
  'is',
  'it',
  'to',
  'we',
  'or',
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'what',
  'when',
  'where',
  'why',
  'which',
])

function expandClause(clause: string): string[] {
  const trimmed = clause.trim().toLowerCase()
  if (trimmed === '') return []
  const segments =
    trimmed.split(/(?<=[\u4e00-\u9fff])(?=[a-z0-9])|(?<=[a-z0-9])(?=[\u4e00-\u9fff])/u).length > 0
      ? trimmed.split(/(?<=[\u4e00-\u9fff])(?=[a-z0-9])|(?<=[a-z0-9])(?=[\u4e00-\u9fff])/u)
      : [trimmed]
  const terms = new Set<string>()
  for (const segment of segments) {
    if (/^[\u4e00-\u9fff]{4,}$/u.test(segment)) {
      terms.add(segment)
      for (let size = 2; size <= Math.min(3, segment.length); size += 1) {
        for (let index = 0; index <= segment.length - size; index += 1) {
          terms.add(segment.slice(index, index + size))
        }
      }
      continue
    }
    if (/^[\u4e00-\u9fff]+$/u.test(segment)) {
      terms.add(segment)
      continue
    }
    if (segment.length >= 2 && !SEARCH_STOP_WORDS.has(segment)) terms.add(segment)
  }
  return [...terms]
}

/**
 * 把查询拆成若干子句（按空白）；每个子句内部扩展中文片段。
 * 匹配时要求**每个**子句至少命中一个扩展词项（子句之间 AND）。
 */
export function memoryQueryClauses(query: string): readonly (readonly string[])[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((clause) => expandClause(clause))
    .filter((clause) => clause.length > 0)
}

/** @deprecated 使用 {@link memoryQueryClauses}；扁平词项仅供旧测试对照。 */
export function memoryQueryTerms(query: string): string[] {
  return memoryQueryClauses(query).flat()
}

function clauseMatches(haystack: string, clause: readonly string[]): boolean {
  return clause.some((term) => haystack.includes(term))
}

/** 较长中文子句：整句命中，或至少两个 ≥3 字词项，或一个 ≥4 字词项；短子句仍允许任意词项命中。 */
function cjkClauseMatches(haystack: string, clause: readonly string[]): boolean {
  if (clause.length === 0) return false
  const longestLen = Math.max(...clause.map((term) => term.length))
  if (longestLen >= 4) {
    const longest = [...clause].sort((a, b) => b.length - a.length)[0]!
    if (haystack.includes(longest)) return true
    const significant = clause.filter((term) => term.length >= 3 && haystack.includes(term))
    if (significant.length >= 2) return true
    return false
  }
  return clauseMatches(haystack, clause)
}

function clauseIsCjk(clause: readonly string[]): boolean {
  return clause.some((term) => /[\u4e00-\u9fff]/u.test(term))
}

/**
 * 中英混排：中文子句或英文子句任一命中即可（便于「仓鼠 hamster」召回只有中文的正文）；
 * 多中文子句同样 OR；纯英文则要求每个子句都命中，避免短词拉进无关结果。
 */
function contentMatchesClauses(haystack: string, clauses: readonly (readonly string[])[]): boolean {
  if (clauses.length === 0) return false
  const cjkClauses = clauses.filter((clause) => clauseIsCjk(clause))
  const latinClauses = clauses.filter((clause) => !clauseIsCjk(clause))
  if (cjkClauses.length > 0 && latinClauses.length > 0) {
    return (
      cjkClauses.some((clause) => cjkClauseMatches(haystack, clause)) ||
      latinClauses.every((clause) => clauseMatches(haystack, clause))
    )
  }
  if (cjkClauses.length > 0) {
    return cjkClauses.some((clause) => cjkClauseMatches(haystack, clause))
  }
  return latinClauses.every((clause) => clauseMatches(haystack, clause))
}

/** 每个子句都至少命中一个词项才计分；命中越多分数越高。 */
export function memorySearchRelevance(
  content: string,
  clauses: readonly (readonly string[])[],
): number | undefined {
  if (clauses.length === 0) return undefined
  const haystack = content.toLowerCase()
  if (!contentMatchesClauses(haystack, clauses)) return undefined
  let matchedCjkTerms = 0
  let occurrences = 0
  for (const clause of clauses) {
    for (const term of clause) {
      if (!haystack.includes(term)) continue
      if (/[\u4e00-\u9fff]/u.test(term)) matchedCjkTerms += 1
      let index = haystack.indexOf(term)
      while (index !== -1) {
        occurrences += 1
        index = haystack.indexOf(term, index + term.length)
      }
    }
  }
  return clauses.length * 10_000 + matchedCjkTerms * 1_000 + occurrences
}

/** @deprecated 使用 {@link memorySearchRelevance}；保留名称供旧调用点。 */
export function memoryMatchCount(content: string, terms: readonly string[]): number | undefined {
  const clauses = terms.map((term) => [term])
  return memorySearchRelevance(content, clauses)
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
  clauses: readonly (readonly string[])[],
  limit: number,
): T[] {
  return entries
    .map((entry) => ({ entry, score: memorySearchRelevance(entry.content, clauses) }))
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
