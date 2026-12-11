import { describe, expect, it } from 'vitest'
import type { FileChangeSummary } from '@cairn/protocol'
import { fileEntries, totals, turnEntries, turnFileCounts } from './file-changes.js'

let n = 0
const change = (over: Partial<FileChangeSummary>): FileChangeSummary => ({
  changeId: `c${++n}`,
  path: 'a.ts',
  kind: 'modify',
  status: 'pending',
  hunks: [],
  added: 1,
  removed: 1,
  createdAt: n,
  ...over,
})

describe('fileEntries', () => {
  it('同一文件的多次改动合成一项，按第一次改动的顺序', () => {
    const changes = [
      change({ changeId: 'a1', path: 'a.ts', kind: 'create', added: 3, removed: 0, turnId: 't1' }),
      change({ changeId: 'b1', path: 'b.ts', turnId: 't1' }),
      change({ changeId: 'a2', path: 'a.ts', added: 2, removed: 1, turnId: 't2' }),
    ]
    expect(fileEntries(changes)).toEqual([
      {
        path: 'a.ts',
        kind: 'create',
        changeIds: ['a1', 'a2'],
        added: 5,
        removed: 1,
        revertedHunks: 0,
        hunkCount: 0,
      },
      {
        path: 'b.ts',
        kind: 'modify',
        changeIds: ['b1'],
        added: 1,
        removed: 1,
        revertedHunks: 0,
        hunkCount: 0,
        hunks: [],
      },
    ])
    expect(turnEntries(changes, 't2')).toEqual([
      {
        path: 'a.ts',
        kind: 'modify',
        changeIds: ['a2'],
        added: 2,
        removed: 1,
        revertedHunks: 0,
        hunkCount: 0,
        hunks: [],
      },
    ])
    expect(totals(fileEntries(changes))).toEqual({ files: 2, added: 6, removed: 2 })
  })

  it('已撤销的改动与反向记录不算；新建后又删除的文件不显示；删除的文件', () => {
    const changes = [
      change({ changeId: 'x', status: 'reverted' }),
      change({ changeId: 'y', revertOf: 'x' }),
      change({ path: 'tmp.ts', kind: 'create' }),
      change({ path: 'tmp.ts', kind: 'delete' }),
      change({ changeId: 'old', path: 'old.ts', kind: 'delete', added: 0, removed: 4 }),
    ]
    expect(fileEntries(changes)).toEqual([
      {
        path: 'old.ts',
        kind: 'delete',
        changeIds: ['old'],
        added: 0,
        removed: 4,
        revertedHunks: 0,
        hunkCount: 0,
        hunks: [],
      },
    ])
    expect(totals([])).toEqual({ files: 0, added: 0, removed: 0 })
  })

  it('一条改动带上各块；部分撤销时记下已撤销的块数', () => {
    const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 }
    const [entry] = fileEntries([
      change({
        changeId: 'c1',
        hunks: [
          { ...hunk, status: 'reverted' },
          { ...hunk, oldStart: 8, newStart: 8 },
        ],
      }),
    ])
    expect(entry).toMatchObject({
      revertedHunks: 1,
      hunkCount: 2,
      hunks: [
        { index: 0, status: 'reverted' },
        { index: 1, status: 'pending' },
      ],
    })
  })

  it('turnFileCounts 按轮次单遍统计有效改动文件数', () => {
    expect(turnFileCounts(undefined).size).toBe(0)
    const counts = turnFileCounts([
      change({ path: 'a.ts', turnId: 't1' }),
      change({ path: 'a.ts', turnId: 't1' }),
      change({ path: 'b.ts', turnId: 't1' }),
      change({ path: 'temp.ts', kind: 'create', turnId: 't2' }),
      change({ path: 'temp.ts', kind: 'delete', turnId: 't2' }),
      change({ path: 'c.ts', status: 'reverted', turnId: 't3' }),
      change({ path: 'no-turn.ts' }),
    ])
    expect([...counts]).toEqual([['t1', 2]])
  })
})
