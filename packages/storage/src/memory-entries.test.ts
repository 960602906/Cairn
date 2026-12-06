import { describe, expect, it } from 'vitest'
import {
  memoryMatchCount,
  memoryQueryTerms,
  memorySearchRelevance,
  rankMemorySearchResults,
} from './memory-entries.js'
import type { MemoryEntryRecord } from './types.js'

describe('memoryQueryTerms', () => {
  it('splits on whitespace and lowercases', () => {
    expect(memoryQueryTerms('  仓鼠 HAMSTER  ')).toEqual(['仓鼠', 'hamster'])
  })
})

describe('memorySearchRelevance', () => {
  it('returns undefined when no term matches', () => {
    expect(memorySearchRelevance('虚拟仓鼠月桂叶饼干', ['hamster', 'rabbit'])).toBeUndefined()
  })

  it('scores partial overlap higher than fewer term hits', () => {
    const both = memorySearchRelevance('仓鼠 hamster 饲养笔记', ['仓鼠', 'hamster'])
    const one = memorySearchRelevance('虚拟仓鼠月桂叶饼干', ['仓鼠', 'hamster'])
    expect(both).toBeGreaterThan(one!)
  })

  it('matches substring terms in CJK text', () => {
    expect(memorySearchRelevance('用户养虚拟仓鼠月桂叶饼干', ['仓鼠'])).toBeGreaterThan(0)
  })
})

describe('memoryMatchCount', () => {
  it('delegates to memorySearchRelevance', () => {
    expect(memoryMatchCount('abc', ['ab'])).toBe(memorySearchRelevance('abc', ['ab']))
  })
})

function stubEntry(
  memoryId: string,
  content: string,
  patch: Partial<MemoryEntryRecord> = {},
): MemoryEntryRecord {
  return {
    memoryId,
    scope: 'global',
    content,
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

describe('rankMemorySearchResults', () => {
  it('includes entries that match any query term and prefers more term hits', () => {
    const hamster = stubEntry('hamster', '虚拟仓鼠「月桂叶饼干」平时吃种子混合粮。')
    const english = stubEntry('english', 'English hamster care guide with no Chinese.')
    const ranked = rankMemorySearchResults([english, hamster], memoryQueryTerms('仓鼠 hamster'), 5)
    expect(ranked[0]?.memoryId).toBe('hamster')
    expect(ranked.map((e) => e.memoryId)).toContain('english')
  })

  it('ranks better term coverage ahead of tie-break metadata', () => {
    const weaker = stubEntry('weak', 'hamster only', { pinned: true, importance: 1 })
    const stronger = stubEntry('strong', '虚拟仓鼠 hamster', { pinned: false, importance: 0 })
    const ranked = rankMemorySearchResults([weaker, stronger], memoryQueryTerms('仓鼠 hamster'), 5)
    expect(ranked[0]?.memoryId).toBe('strong')
  })
})
