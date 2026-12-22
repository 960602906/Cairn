import { withoutKey } from './helpers.js'

/** 非活跃且未受保护时，最多保留这么多条「最近打开」的会话投影。 */
export const RECENT_OPENED_VIEWS_MAX = 3

/** 把会话记为最近打开（MRU 靠前）。 */
export function touchRecentOpened(recent: readonly string[], sessionId: string): string[] {
  return [sessionId, ...recent.filter((id) => id !== sessionId)].slice(0, RECENT_OPENED_VIEWS_MAX)
}

export interface ViewCacheRetention {
  readonly activeSessionId: string | undefined
  readonly viewSessionIds: readonly string[]
  readonly recentOpened: readonly string[]
  /** 悬停预取的最新一条会话（至多保留一条，方便点击前瞬时切换）。 */
  readonly hoverPrefetchedSessionId: string | undefined
  readonly isSubscribed: (sessionId: string) => boolean
  readonly watchRefCount: (sessionId: string) => number
}

/** 计算应从 `views` 中驱逐的会话 id（保留活跃、旁观、仍订阅、以及最近打开的若干条）。 */
export function viewSessionIdsToEvict(retention: ViewCacheRetention): string[] {
  const keep = new Set<string>()
  if (retention.activeSessionId !== undefined) keep.add(retention.activeSessionId)
  for (const sessionId of retention.viewSessionIds) {
    if (retention.isSubscribed(sessionId)) keep.add(sessionId)
    if (retention.watchRefCount(sessionId) > 0) keep.add(sessionId)
  }
  for (const sessionId of retention.recentOpened.slice(0, RECENT_OPENED_VIEWS_MAX)) {
    keep.add(sessionId)
  }
  if (retention.hoverPrefetchedSessionId !== undefined) {
    keep.add(retention.hoverPrefetchedSessionId)
  }
  return retention.viewSessionIds.filter((sessionId) => !keep.has(sessionId))
}

export function evictViews<T extends Readonly<Record<string, unknown>>>(
  views: T,
  sessionIds: readonly string[],
): T {
  if (sessionIds.length === 0) return views
  let next = views
  for (const sessionId of sessionIds) {
    next = withoutKey(next, sessionId) as T
  }
  return next
}
