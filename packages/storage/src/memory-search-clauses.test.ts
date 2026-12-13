import { describe, expect, it } from 'vitest'
import {
  memoryQueryClauses,
  memorySearchRelevance,
  rankMemorySearchResults,
} from './memory-entries.js'
import type { MemoryEntryRecord } from './types.js'

describe('memoryQueryClauses', () => {
  it('expands unspaced Chinese questions so 仓鼠 can match 虚拟仓鼠', () => {
    const clauses = memoryQueryClauses('虚拟仓鼠平时吃什么')
    expect(clauses.some((group) => group.some((term) => term.includes('仓鼠')))).toBe(true)
    expect(memorySearchRelevance('虚拟仓鼠「月桂叶饼干」常吃种子混合粮', clauses)).toBeGreaterThan(
      0,
    )
  })

  it('matches when one significant term is at least four characters', () => {
    const clauses = memoryQueryClauses('完整检查流程')
    expect(memorySearchRelevance('部署前先跑完整检查流程', clauses)).toBeGreaterThan(0)
  })

  it('matches short pure-Chinese queries with any overlapping term', () => {
    const clauses = memoryQueryClauses('仓鼠')
    expect(memorySearchRelevance('虚拟仓鼠常备种子混合粮', clauses)).toBeGreaterThan(0)
  })

  it('does not match unrelated corrected notes on weak shared bigrams only', () => {
    const clauses = memoryQueryClauses('发布前检查')
    const corrected = stub('corrected', '发布流程已更新：先跑完整检查')
    expect(memorySearchRelevance(corrected.content, clauses)).toBeUndefined()
    const original = stub('target', '发布前检查：这是本项目确认过的约定，适用于所有会话。')
    expect(memorySearchRelevance(original.content, clauses)).toBeGreaterThan(0)
  })

  it('matches mixed Chinese and English with OR across script boundaries', () => {
    const clauses = memoryQueryClauses('仓鼠 hamster')
    expect(memorySearchRelevance('虚拟仓鼠月桂叶饼干', clauses)).toBeGreaterThan(0)
    expect(memorySearchRelevance('An English hamster care sheet', clauses)).toBeGreaterThan(0)
    expect(memorySearchRelevance('无关的兔子饲养说明', clauses)).toBeUndefined()
  })

  it('requires every English clause to match and ignores very short words', () => {
    const clauses = memoryQueryClauses('how do I install')
    const installNote = stub('install', 'Run pnpm install at the repository root before tests.')
    const unrelated = stub('noise', 'How to configure logging verbosity for local development.')
    const ranked = rankMemorySearchResults([unrelated, installNote], clauses, 5)
    expect(ranked.map((e) => e.memoryId)).toEqual(['install'])
  })
})

function stub(memoryId: string, content: string): MemoryEntryRecord {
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
  }
}
