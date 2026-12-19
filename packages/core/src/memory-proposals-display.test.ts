import { describe, expect, it } from 'vitest'
import type { MemoryProposalView } from './session-view.js'
import { dedupeMemoryProposals, memoryProposalsForComposer } from './memory-proposals-display.js'

const proposal = (
  memoryId: string,
  content: string,
  createdAt = 10,
  scope: MemoryProposalView['scope'] = 'project',
): MemoryProposalView => ({
  memoryId,
  scope,
  content,
  sourceAgentId: 'builtin.coder',
  runId: 'r1',
  createdAt,
})

describe('dedupeMemoryProposals', () => {
  it('keeps the newer near-duplicate when an older duplicate appears later', () => {
    const deduped = dedupeMemoryProposals([
      proposal('m1', '提交信息用中文', 20),
      proposal('m2', '提交信息用中文。', 10),
    ])
    expect(deduped.map((item) => item.memoryId)).toEqual(['m1'])
  })

  it('drops near-duplicate content and keeps the newest proposal', () => {
    const deduped = dedupeMemoryProposals([
      proposal('m1', '提交信息用中文', 10),
      proposal('m2', '提交信息用中文。', 20),
      proposal('m3', '先修 worktree 泄漏', 30),
    ])
    expect(deduped.map((item) => item.memoryId)).toEqual(['m2', 'm3'])
  })

  it('preserves distinct proposals in order', () => {
    const input = [
      proposal('m1', '优先修 worktree 泄漏', 10),
      proposal('m2', '修好后补 CHANGELOG 说明', 20),
    ]
    expect(dedupeMemoryProposals(input)).toEqual(input)
  })
})

describe('memoryProposalsForComposer', () => {
  it('returns an empty list when there is nothing to confirm', () => {
    expect(memoryProposalsForComposer([])).toEqual([])
  })

  it('merges near-duplicates before rendering one confirmation card shell', () => {
    expect(
      memoryProposalsForComposer([
        proposal('m1', '用 pnpm', 10),
        proposal('m2', '用  pnpm', 20),
        proposal('m3', 'CHANGELOG 要更新', 30),
      ]).map((item) => item.memoryId),
    ).toEqual(['m2', 'm3'])
  })

  it('excludes silent proposals so background extractions only appear in the Memory Panel', () => {
    expect(
      memoryProposalsForComposer([
        { ...proposal('m1', '全局偏好：使用中文回复', 10), silent: true },
        proposal('m2', '提交前运行 pnpm lint', 20),
      ]).map((item) => item.memoryId),
    ).toEqual(['m2'])
  })
})
