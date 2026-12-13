/**
 * 记忆进度过时检测（M10 延伸）：更正一条进度类记忆时，一并取代仍描述旧「下一步」的关联条目；
 * 注入前去掉已被同主题「已完成」叙述覆盖的未完成笔记。
 */
import { isNearDuplicate } from './memory-extract.js'

const MILESTONE = /\bM\d{1,3}(?:-\d{1,3})?\b/gi
const SEMVER = /\b\d+\.\d+(?:\.\d+)?\b/g
const SOURCE_FILE = /\b[\w./-]+\.(?:ts|tsx|js|jsx|md)\b/gi

const UNFINISHED_PROGRESS =
  /下一步|下一项|下一|待完成|未完成|剩余|还剩|进行中的|接下来|next step|remaining|todo|pending|待办|尚未/i
const COMPLETE_PROGRESS =
  /已完成|已经完成|做完了|完结了|全线完成|marked complete|complete\b|released|published|发布了|已发布|合并了|merged|收尾/i

export interface MemoryProgressEntry {
  readonly memoryId: string
  readonly content: string
  readonly updatedAt?: number
}

/** 从正文中抽取里程碑、版本号、文件名等进度主题键。 */
export function memoryProgressTopics(content: string): readonly string[] {
  const topics = new Set<string>()
  for (const match of content.matchAll(MILESTONE)) topics.add(match[0].toUpperCase())
  for (const match of content.matchAll(SEMVER)) topics.add(match[0])
  for (const match of content.matchAll(SOURCE_FILE)) topics.add(match[0].toLowerCase())
  return [...topics]
}

export function sharesProgressTopic(left: string, right: string): boolean {
  const a = memoryProgressTopics(left)
  if (a.length === 0) return false
  const b = new Set(memoryProgressTopics(right))
  return a.some((topic) => b.has(topic))
}

function looksUnfinishedProgress(content: string): boolean {
  return UNFINISHED_PROGRESS.test(content)
}

function looksCompleteProgress(content: string): boolean {
  return COMPLETE_PROGRESS.test(content)
}

/**
 * 更正后是否应取代另一条活跃记忆：与旧/新叙述共享进度主题，且仍描述已被新内容废止的未完成状态，
 * 或与被更正的旧条文近重复。
 */
export function shouldSupersedeRelatedProgressNote(
  candidateContent: string,
  previousContent: string,
  updatedContent: string,
): boolean {
  const related =
    sharesProgressTopic(candidateContent, previousContent) ||
    sharesProgressTopic(candidateContent, updatedContent)
  if (!related) return false

  if (
    isNearDuplicate(candidateContent, previousContent) &&
    !isNearDuplicate(candidateContent, updatedContent)
  ) {
    return true
  }

  if (looksCompleteProgress(updatedContent) && looksUnfinishedProgress(candidateContent)) {
    return true
  }

  return false
}

/** 给定一次更正，列出同归属下应被新条目取代的其它活跃记忆 id（不含本次直接更正的那条）。 */
export function relatedStaleMemoryIds(
  activeEntries: readonly MemoryProgressEntry[],
  correctedMemoryId: string,
  previousContent: string,
  updatedContent: string,
): readonly string[] {
  return activeEntries
    .filter((entry) => entry.memoryId !== correctedMemoryId)
    .filter((entry) =>
      shouldSupersedeRelatedProgressNote(entry.content, previousContent, updatedContent),
    )
    .map((entry) => entry.memoryId)
}

/** 注入前：若同主题已有更新的「已完成」叙述，则丢弃仍写未完成/下一步的旧条目。 */
export function dropOutdatedProgressEntries<
  T extends MemoryProgressEntry & { readonly updatedAt: number },
>(entries: readonly T[]): T[] {
  const completing = entries.filter((entry) => looksCompleteProgress(entry.content))
  if (completing.length === 0) return [...entries]

  return entries.filter((entry) => {
    // 更正叙述常同时写「全线完成」与「没有待办」；按完成保留，且不得被自己的完成标记丢掉。
    if (looksCompleteProgress(entry.content)) return true
    if (!looksUnfinishedProgress(entry.content)) return true
    const dominated = completing.some((keeper) => {
      if (keeper.memoryId === entry.memoryId) return false
      if (!sharesProgressTopic(keeper.content, entry.content)) return false
      return (keeper.updatedAt ?? 0) >= (entry.updatedAt ?? 0)
    })
    return !dominated
  })
}
