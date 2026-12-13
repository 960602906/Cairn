import { describe, expect, it } from 'vitest'
import { buildMemoryContext } from './memory-context.js'
import {
  dropOutdatedProgressEntries,
  memoryProgressTopics,
  relatedStaleMemoryIds,
  sharesProgressTopic,
  shouldSupersedeRelatedProgressNote,
} from './memory-staleness.js'

describe('memory progress staleness', () => {
  const progressNotes = [
    {
      memoryId: 'm11-01',
      content: 'M11-01 已完成，下一步是 M11-06 虚拟滚动与 storage.ts 拆分。',
      updatedAt: 10,
    },
    {
      memoryId: 'm11-02',
      content: '下一步：M11-02 message-list 虚拟滚动，然后拆分 storage.ts。',
      updatedAt: 11,
    },
    {
      memoryId: 'm11-06',
      content: 'M11-06 PR 已合并，还剩 6 个大文件待拆分，storage.ts 是下一项。',
      updatedAt: 12,
    },
    {
      memoryId: 'm11-release',
      content: 'M11 收尾：0.2.0 发布检查尚未完成。',
      updatedAt: 9,
    },
    {
      memoryId: 'unrelated',
      content: '用户偏好：提交信息用中文。',
      updatedAt: 100,
    },
  ]

  const completionUpdate =
    'M11 已在 #494 全线完成；0.2.1 随 #495 发布，storage.ts 拆分与虚拟滚动均已落地。'

  it('shares milestone and file topics across progress notes', () => {
    expect(sharesProgressTopic(progressNotes[0]!.content, progressNotes[1]!.content)).toBe(true)
    expect(sharesProgressTopic(progressNotes[2]!.content, progressNotes[1]!.content)).toBe(true)
    expect(sharesProgressTopic(progressNotes[3]!.content, progressNotes[0]!.content)).toBe(false)
  })

  it('returns no stale siblings when nothing else is active', () => {
    expect(relatedStaleMemoryIds([], 'm1', progressNotes[1]!.content, completionUpdate)).toEqual([])
  })

  it('supersedes related unfinished notes when correction marks work complete', () => {
    const staleIds = relatedStaleMemoryIds(
      progressNotes,
      'm11-02',
      progressNotes[1]!.content,
      completionUpdate,
    )
    expect(staleIds).toEqual(expect.arrayContaining(['m11-01', 'm11-06', 'm11-release']))
    expect(staleIds).not.toContain('unrelated')
  })

  it('returns no shared topic when either side has no progress keys', () => {
    expect(sharesProgressTopic('plain english note', 'also plain')).toBe(false)
    expect(sharesProgressTopic('M11-01 only left', 'english without milestone')).toBe(false)
  })

  it('extracts milestone, semver, and source file topics', () => {
    expect(memoryProgressTopics('Follow M11-06 and ship 0.2.1 via storage.ts')).toEqual(
      expect.arrayContaining(['M11-06', '0.2.1', 'storage.ts']),
    )
    expect(sharesProgressTopic('touch storage.ts next', 'refactor storage.ts later')).toBe(true)
    expect(sharesProgressTopic('only english notes', 'no shared tokens')).toBe(false)
  })

  it('supersedes near-duplicate notes left after the corrected line changes', () => {
    const previous = 'M11-02：下一步完成 message-list，并拆分 storage.ts。'
    const nearDuplicate = 'M11-02：下一步完成 message-list，并拆分 storage.ts'
    expect(shouldSupersedeRelatedProgressNote(nearDuplicate, previous, completionUpdate)).toBe(true)
  })

  it('does not drop unfinished notes when the completion note is about a different topic', () => {
    expect(
      dropOutdatedProgressEntries([
        { memoryId: 'u', content: '下一步 M11-06', updatedAt: 10 },
        { memoryId: 'c', content: 'M11-01 已完成', updatedAt: 50 },
      ]).map((entry) => entry.memoryId),
    ).toEqual(['u', 'c'])
  })

  it('supersedes near-duplicate of the corrected line when it no longer matches the update', () => {
    const previous = 'M11-02 下一步 virtual scroll storage.ts'
    const candidate = 'M11-02 下一步 virtual scroll storage.ts!'
    expect(shouldSupersedeRelatedProgressNote(candidate, previous, completionUpdate)).toBe(true)
  })

  it('keeps unfinished notes when completion is older than the note', () => {
    const kept = dropOutdatedProgressEntries([
      { memoryId: 'unfinished', content: '下一步 M11-06', updatedAt: 20 },
      { memoryId: 'old-done', content: 'M11-06 已完成', updatedAt: 5 },
    ])
    expect(kept.map((entry) => entry.memoryId)).toEqual(['unfinished', 'old-done'])
  })

  it('keeps non-progress notes when completions exist', () => {
    expect(
      dropOutdatedProgressEntries([
        { memoryId: 'pref', content: '提交信息用中文', updatedAt: 1 },
        { memoryId: 'done', content: 'M11 已完成', updatedAt: 50 },
      ]).map((entry) => entry.memoryId),
    ).toEqual(['pref', 'done'])
  })

  it('leaves entries unchanged when nothing reports completion', () => {
    const notes = [progressNotes[1]!, progressNotes[2]!]
    expect(dropOutdatedProgressEntries(notes).map((e) => e.memoryId)).toEqual(['m11-02', 'm11-06'])
  })

  it('does not supersede when topics match but the update is not a completion statement', () => {
    expect(
      shouldSupersedeRelatedProgressNote(
        'M11-06 下一步写测试',
        'M11-06 旧说明',
        'M11-06 继续开发，下一步写测试',
      ),
    ).toBe(false)
  })

  it('keeps related but still-in-progress notes when correction is not a completion', () => {
    expect(
      shouldSupersedeRelatedProgressNote(
        'M11-06 开发中，下一步写测试',
        progressNotes[1]!.content,
        'M11-06 继续 message-list，下一步写测试',
      ),
    ).toBe(false)
  })

  it('does not treat the updated text itself as a stale sibling', () => {
    const previous = progressNotes[1]!.content
    expect(shouldSupersedeRelatedProgressNote(completionUpdate, previous, completionUpdate)).toBe(
      false,
    )
  })

  it('does not supersede unrelated preferences', () => {
    expect(
      shouldSupersedeRelatedProgressNote(
        '用 pnpm 安装依赖',
        progressNotes[1]!.content,
        completionUpdate,
      ),
    ).toBe(false)
  })

  it('drops dominated unfinished notes from injection candidates', () => {
    const filtered = dropOutdatedProgressEntries([
      progressNotes[1]!,
      {
        memoryId: 'done',
        content: completionUpdate,
        updatedAt: 50,
      },
    ])
    expect(filtered.map((e) => e.memoryId)).toEqual(['done'])
  })

  it('keeps proposed completion corrections that also mention 待办 (no self-domination)', () => {
    const correction = {
      memoryId: 'corr-1',
      content:
        'M11 已全线完成，实际没有「M11-06 虚拟滚动与 storage.ts 拆分」这一待办，message-list 与 storage.ts 均已结束。',
      updatedAt: 100,
    }
    const correctionAlt = {
      memoryId: 'corr-2',
      content: 'M11 已全线完成，message-list 虚拟滚动和 storage.ts 拆分均已结束，没有待办。',
      updatedAt: 101,
    }
    const hamster = {
      memoryId: 'm-hamster',
      content: '虚拟仓鼠「月桂叶饼干」日常吃种子混合粮，少喂新鲜蔬菜。',
      updatedAt: 5,
    }
    const filtered = dropOutdatedProgressEntries([correction, correctionAlt, hamster])
    expect(filtered.map((e) => e.memoryId)).toEqual(
      expect.arrayContaining(['corr-1', 'corr-2', 'm-hamster']),
    )
    expect(filtered.some((e) => e.content.includes('M11 已全线完成'))).toBe(true)
  })

  it('still drops stale next-step notes when a separate completion note dominates them', () => {
    const stale = progressNotes[1]!
    const completion = {
      memoryId: 'done',
      content: 'M11 已全线完成，storage.ts 与虚拟滚动均已完成。',
      updatedAt: 50,
    }
    expect(dropOutdatedProgressEntries([stale, completion]).map((e) => e.memoryId)).toEqual([
      'done',
    ])
  })

  it('after one correction, injection must not surface leftover next-step notes as core context', () => {
    const previous = progressNotes[1]!.content
    const staleIds = new Set(
      relatedStaleMemoryIds(progressNotes, 'm11-02', previous, completionUpdate),
    )
    staleIds.add('m11-02')

    const stillActive = progressNotes
      .filter((note) => !staleIds.has(note.memoryId))
      .concat({
        memoryId: 'corrected',
        content: completionUpdate,
        updatedAt: 99,
      })

    const injection = dropOutdatedProgressEntries(stillActive)
    const ctx = buildMemoryContext(
      injection.map((note) => ({
        memoryId: note.memoryId,
        scope: 'project' as const,
        content: note.content,
        updatedAt: note.updatedAt,
      })),
    )
    const text = ctx.text ?? ''
    expect(text).toContain('M11 已在 #494')
    expect(text).not.toMatch(/下一步.*M11-02/)
    expect(text).not.toContain('storage.ts 是下一项')
    expect(text).not.toContain('M11-06 PR 已合并')
  })
})
