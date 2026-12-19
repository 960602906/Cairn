import { describe, expect, it } from 'vitest'
import {
  memoryMatchCount,
  memoryQueryClauses,
  memoryQueryTerms,
  memorySearchRelevance,
  rankMemorySearchResults,
} from './memory-entries.js'
import type { MemoryEntryRecord } from './types.js'

describe('memoryQueryTerms', () => {
  it('splits on whitespace and lowercases', () => {
    expect(memoryQueryTerms('  仓鼠 HAMSTER  ')).toEqual(['仓鼠', 'hamster'])
  })

  it('drops one-letter Latin clauses and stop words', () => {
    expect(memoryQueryTerms('I do install')).toEqual(['install'])
  })
})

describe('memorySearchRelevance', () => {
  it('returns undefined for empty clauses', () => {
    expect(memorySearchRelevance('abc', [])).toBeUndefined()
    expect(memorySearchRelevance('abc', [[]])).toBeUndefined()
  })

  it('matches via a single four-or-more character CJK term', () => {
    expect(
      memorySearchRelevance('前缀工具链维护后缀', [['工具链维护', '工具链', '维护']]),
    ).toBeGreaterThan(0)
  })

  it('requires every Latin clause to match for multi-word English queries', () => {
    const clauses = memoryQueryClauses('foo bar')
    expect(memorySearchRelevance('foo only', clauses)).toBeUndefined()
    expect(memorySearchRelevance('foo then bar', clauses)).toBeGreaterThan(0)
  })

  it('returns undefined when no term matches', () => {
    expect(memorySearchRelevance('虚拟仓鼠月桂叶饼干', [['hamster'], ['rabbit']])).toBeUndefined()
  })

  it('scores partial overlap higher than fewer term hits', () => {
    const both = memorySearchRelevance('仓鼠 hamster 饲养笔记', [['仓鼠'], ['hamster']])
    const one = memorySearchRelevance('虚拟仓鼠月桂叶饼干', [['仓鼠'], ['hamster']])
    expect(both).toBeGreaterThan(one!)
  })

  it('matches substring terms in CJK text', () => {
    expect(memorySearchRelevance('用户养虚拟仓鼠月桂叶饼干', [['仓鼠']])).toBeGreaterThan(0)
  })
})

describe('memoryMatchCount', () => {
  it('delegates to memorySearchRelevance', () => {
    expect(memoryMatchCount('abc', ['ab'])).toBe(memorySearchRelevance('abc', [['ab']]))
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

describe('memoryQueryClauses integration', () => {
  it('splits mixed-script tokens without whitespace', () => {
    const clauses = memoryQueryClauses('虚拟仓鼠hamster')
    const ranked = rankMemorySearchResults(
      [stubEntry('a', '虚拟仓鼠爱吃种子'), stubEntry('b', 'only hamster in English')],
      clauses,
      5,
    )
    expect(ranked.map((entry) => entry.memoryId)).toEqual(expect.arrayContaining(['a', 'b']))
  })
})

describe('rankMemorySearchResults', () => {
  it('includes entries that match any query term and prefers more term hits', () => {
    const hamster = stubEntry('hamster', '虚拟仓鼠「月桂叶饼干」平时吃种子混合粮。')
    const english = stubEntry('english', 'English hamster care guide with no Chinese.')
    const ranked = rankMemorySearchResults(
      [english, hamster],
      memoryQueryTerms('仓鼠 hamster').map((term) => [term]),
      5,
    )
    expect(ranked[0]?.memoryId).toBe('hamster')
    expect(ranked.map((e) => e.memoryId)).toContain('english')
  })

  it('ranks better term coverage ahead of tie-break metadata', () => {
    const weaker = stubEntry('weak', 'hamster only', { pinned: true, importance: 1 })
    const stronger = stubEntry('strong', '虚拟仓鼠 hamster', { pinned: false, importance: 0 })
    const ranked = rankMemorySearchResults(
      [weaker, stronger],
      memoryQueryTerms('仓鼠 hamster').map((term) => [term]),
      5,
    )
    expect(ranked[0]?.memoryId).toBe('strong')
  })
})
