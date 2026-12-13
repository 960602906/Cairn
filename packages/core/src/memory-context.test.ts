import { describe, expect, it } from 'vitest'
import {
  buildMemoryContext,
  MEMORY_CONTEXT_MAX_BYTES,
  MEMORY_SCOPE_ORDER,
  type MemoryContextEntry,
} from './memory-context.js'

const entry = (
  scope: MemoryContextEntry['scope'],
  content: string,
  updatedAt = 1,
): MemoryContextEntry => ({ scope, content, updatedAt })

describe('buildMemoryContext', () => {
  it('按会话 → 项目 → 全局排列', () => {
    expect(MEMORY_SCOPE_ORDER).toEqual(['session', 'project', 'global'])
    const built = buildMemoryContext([
      entry('global', '全局偏好'),
      entry('session', '本会话约定'),
      entry('project', '项目约定'),
    ])
    expect(built.text).toBe(
      [
        '## Session',
        '- 本会话约定',
        '',
        '## Project',
        '- 项目约定',
        '',
        '## Global',
        '- 全局偏好',
      ].join('\n'),
    )
    expect(built.included).toBe(3)
    expect(built.dropped).toBe(0)
    expect(built.truncated).toBe(false)
    expect(built.bytes).toBe(new TextEncoder().encode(built.text).length)
  })

  it('同一内容只保留最靠前的范围', () => {
    const built = buildMemoryContext([
      entry('session', '  用 pnpm  '),
      entry('project', '用   pnpm'),
      entry('global', '提交信息用中文'),
    ])
    expect(built.text).toContain('## Session\n- 用 pnpm')
    expect(built.text).not.toContain('## Project')
    expect(built.included).toBe(2)
    expect(built.dropped).toBe(0)
  })

  it('跳过空内容，没有可用条目时不产生正文', () => {
    expect(buildMemoryContext([])).toEqual({
      included: 0,
      dropped: 0,
      truncated: false,
      bytes: 0,
      memoryIds: [],
    })
    expect(buildMemoryContext([entry('session', '   ')])).toEqual({
      included: 0,
      dropped: 0,
      truncated: false,
      bytes: 0,
      memoryIds: [],
    })
  })

  it('超出上限时先裁掉最久没有更新的条目并注明条数', () => {
    const built = buildMemoryContext(
      [
        entry('session', 'a'.repeat(20), 10),
        entry('session', 'b'.repeat(20), 30),
        entry('project', 'c'.repeat(20), 20),
      ],
      { maxBytes: 70 },
    )
    // 两条子标题各 11 字节、每条正文 23 字节：只放得下最新的两条（b、c），最旧的 a 被裁掉。
    expect(built.included).toBe(2)
    expect(built.dropped).toBe(1)
    expect(built.truncated).toBe(true)
    expect(built.text).toContain('bbbb')
    expect(built.text).toContain('cccc')
    expect(built.text).not.toContain('aaaa')
    expect(
      built.text?.endsWith(
        '[Trimmed: 1 older memory entry was left out to fit the 70-byte memory limit.]',
      ),
    ).toBe(true)
  })

  it('一条都放不下时没有正文，但仍报告裁剪', () => {
    const built = buildMemoryContext([entry('session', 'x'.repeat(200))], { maxBytes: 10 })
    expect(built).toEqual({
      included: 0,
      dropped: 1,
      truncated: true,
      bytes: 0,
      memoryIds: [],
    })
  })

  it('按 UTF-8 计算两字节字符与代理对', () => {
    const built = buildMemoryContext([entry('session', 'é😀')])
    expect(built.text).toBe('## Session\n- é😀')
    expect(built.included).toBe(1)
    expect(built.bytes).toBe(new TextEncoder().encode(built.text).length)
    // 'é' 两字节 + '😀' 四字节：字节数大于 UTF-16 单元数
    expect((built.text ?? '').length).toBeLessThan(built.bytes)
  })

  it('字节数按 UTF-8 计算，中文不会按字符数少算', () => {
    const built = buildMemoryContext([entry('session', '中文')], { maxBytes: 4 })
    // "## Session\n- 中文\n" 共 21 字节：超过 4 字节上限，放不下。
    expect(built.included).toBe(0)
    expect(built.dropped).toBe(1)
  })

  it('默认上限是 6 KB', () => {
    expect(MEMORY_CONTEXT_MAX_BYTES).toBe(6 * 1024)
    const many = Array.from({ length: 400 }, (_, index) =>
      entry('session', `${index}`.padEnd(20, 'x'), index),
    )
    const built = buildMemoryContext(many)
    expect(built.truncated).toBe(true)
    expect(built.included).toBeGreaterThan(0)
    expect(built.bytes).toBeLessThanOrEqual(MEMORY_CONTEXT_MAX_BYTES + 120)
  })

  it('钉选条目先占预算，不因更新时间旧被裁掉（M10-01）', () => {
    const built = buildMemoryContext(
      [
        { scope: 'session', content: 'a'.repeat(20), updatedAt: 1, pinned: true },
        { scope: 'session', content: 'b'.repeat(20), updatedAt: 99 },
      ],
      { maxBytes: 40 },
    )
    // 上限只够放一条正文：钉选项保留，较新的非钉选项被裁掉。
    expect(built.included).toBe(1)
    expect(built.dropped).toBe(1)
    expect(built.text).toContain('aaaa')
    expect(built.text).not.toContain('bbbb')
  })

  it('同范围按 importance > useCount > lastUsedAt > updatedAt 排序（M10-01）', () => {
    const built = buildMemoryContext([
      { scope: 'session', content: 'low', updatedAt: 100, importance: 0.1 },
      { scope: 'session', content: 'high', updatedAt: 1, importance: 0.9 },
      { scope: 'session', content: 'used', updatedAt: 1, importance: 0.5, useCount: 5 },
      { scope: 'session', content: 'recent', updatedAt: 50, importance: 0.5 },
    ])
    expect(built.text).toBe(['## Session', '- high', '- used', '- recent', '- low'].join('\n'))
  })

  it('useCount 相同时看 lastUsedAt，最后看 updatedAt', () => {
    const built = buildMemoryContext([
      { scope: 'project', content: 'old-use', updatedAt: 10, useCount: 2, lastUsedAt: 20 },
      { scope: 'project', content: 'new-use', updatedAt: 1, useCount: 2, lastUsedAt: 30 },
      { scope: 'project', content: 'fresh', updatedAt: 40, useCount: 1 },
    ])
    expect(built.text).toBe(['## Project', '- new-use', '- old-use', '- fresh'].join('\n'))
  })

  it('core 用独立预算，recall 填满剩余空间（M10-03）', () => {
    const built = buildMemoryContext(
      [
        {
          memoryId: 'pinned',
          scope: 'session',
          content: 'a'.repeat(20),
          updatedAt: 1,
          pinned: true,
        },
        { memoryId: 'extra', scope: 'session', content: 'b'.repeat(20), updatedAt: 99 },
      ],
      {
        maxBytes: 90,
        coreMaxBytes: 45,
        recall: [{ memoryId: 'r1', scope: 'global', content: 'r'.repeat(20), updatedAt: 3 }],
      },
    )
    // core 只够钉选项；未钉选的 core 被裁掉，recall 仍可进入剩余预算。
    expect(built.text).toContain('aaaa')
    expect(built.text).not.toContain('bbbb')
    expect(built.text).toContain('rrrr')
    expect(built.memoryIds).toEqual(['pinned', 'r1'])
    expect(built.dropped).toBe(1)
  })

  it('钉选项跨 core 预算仍优先保留（M10-03）', () => {
    const built = buildMemoryContext(
      [
        { memoryId: 'p1', scope: 'session', content: 'a'.repeat(30), updatedAt: 1, pinned: true },
        { memoryId: 'p2', scope: 'project', content: 'b'.repeat(30), updatedAt: 2, pinned: true },
        { memoryId: 'normal', scope: 'session', content: 'c'.repeat(30), updatedAt: 3 },
      ],
      { maxBytes: 200, coreMaxBytes: 40 },
    )
    expect(built.memoryIds).toEqual(['p1', 'p2'])
    expect(built.text).toContain('aaaa')
    expect(built.text).toContain('bbbb')
    expect(built.text).not.toContain('cccc')
  })

  it('recall 与 core 重复时只保留 core（M10-03）', () => {
    const built = buildMemoryContext(
      [{ memoryId: 'core', scope: 'project', content: '共享约定', updatedAt: 1 }],
      {
        coreMaxBytes: 2_000,
        recall: [{ memoryId: 'dup', scope: 'global', content: '共享约定', updatedAt: 2 }],
      },
    )
    expect(built.text).toBe('## Project\n- 共享约定')
    expect(built.memoryIds).toEqual(['core'])
    expect(built.dropped).toBe(0)
  })

  it('注入前去掉已被同主题完成叙述盖住的旧「下一步」笔记', () => {
    const built = buildMemoryContext([
      { scope: 'project', content: '下一步：拆分 storage.ts', updatedAt: 1 },
      { scope: 'project', content: 'M11 已完成，storage.ts 拆分已落地。', updatedAt: 50 },
    ])
    expect(built.text).toContain('已完成')
    expect(built.text).not.toContain('下一步')
  })

  it('忽略已被取代的条目（M10-01）', () => {
    const built = buildMemoryContext([
      { scope: 'session', content: '旧约定', updatedAt: 10, supersededBy: 'new-id' },
      { scope: 'session', content: '新约定', updatedAt: 5 },
    ])
    expect(built.text).toBe('## Session\n- 新约定')
    expect(built.included).toBe(1)
    expect(built.dropped).toBe(0)
  })
})
