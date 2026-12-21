import { describe, expect, it } from 'vitest'
import {
  RECENT_OPENED_VIEWS_MAX,
  evictViews,
  touchRecentOpened,
  viewSessionIdsToEvict,
} from './view-cache.js'

describe('view-cache', () => {
  it('tracks recent opened sessions in MRU order with a fixed cap', () => {
    let recent: string[] = []
    recent = touchRecentOpened(recent, 'a')
    recent = touchRecentOpened(recent, 'b')
    recent = touchRecentOpened(recent, 'c')
    expect(recent).toEqual(['c', 'b', 'a'])
    recent = touchRecentOpened(recent, 'd')
    expect(recent).toHaveLength(RECENT_OPENED_VIEWS_MAX)
    expect(recent).toEqual(['d', 'c', 'b'])
    recent = touchRecentOpened(recent, 'b')
    expect(recent).toEqual(['b', 'd', 'c'])
  })

  it('evicts views outside active, watched, subscribed, and recent-open retention', () => {
    const retention = {
      activeSessionId: 'active',
      viewSessionIds: ['active', 'watched', 'subscribed', 'recent', 'hover', 'stale'],
      recentOpened: ['recent'],
      hoverPrefetchedSessionId: 'hover',
      isSubscribed: (id: string) => id === 'subscribed' || id === 'active',
      watchRefCount: (id: string) => (id === 'watched' ? 1 : 0),
    }
    expect(viewSessionIdsToEvict(retention).sort()).toEqual(['stale'])

    expect(
      viewSessionIdsToEvict({
        activeSessionId: undefined,
        viewSessionIds: ['hover-old', 'hover-new'],
        recentOpened: [],
        hoverPrefetchedSessionId: 'hover-new',
        isSubscribed: () => false,
        watchRefCount: () => 0,
      }),
    ).toEqual(['hover-old'])
  })

  it('removes evicted keys from the views record', () => {
    const next = evictViews({ a: { id: 1 }, b: { id: 2 }, c: { id: 3 } }, ['b', 'missing'])
    expect(next).toEqual({ a: { id: 1 }, c: { id: 3 } })
  })

  it('returns the original views when the eviction list is empty', () => {
    const views = { kept: { id: 1 } }
    expect(evictViews(views, [])).toBe(views)
  })

  it('evicts views with no active session, hover prefetch, or recent opens unless subscribed', () => {
    expect(
      viewSessionIdsToEvict({
        activeSessionId: undefined,
        viewSessionIds: ['subscribed', 'gone'],
        recentOpened: [],
        hoverPrefetchedSessionId: undefined,
        isSubscribed: (id) => id === 'subscribed',
        watchRefCount: () => 0,
      }),
    ).toEqual(['gone'])
  })

  it('only retains the first RECENT_OPENED_VIEWS_MAX recent sessions', () => {
    expect(
      viewSessionIdsToEvict({
        activeSessionId: undefined,
        viewSessionIds: ['r1', 'r2', 'r3', 'r4', 'extra'],
        recentOpened: ['r1', 'r2', 'r3', 'r4'],
        hoverPrefetchedSessionId: undefined,
        isSubscribed: () => false,
        watchRefCount: () => 0,
      }).sort(),
    ).toEqual(['extra', 'r4'])
  })

  it('skips watch-retention when the watch ref count is zero', () => {
    expect(
      viewSessionIdsToEvict({
        activeSessionId: undefined,
        viewSessionIds: ['idle'],
        recentOpened: [],
        hoverPrefetchedSessionId: undefined,
        isSubscribed: () => false,
        watchRefCount: () => 0,
      }),
    ).toEqual(['idle'])
  })
})
