// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  bindOpenDetail,
  extractReadableSummary,
  humanizeFieldKey,
  parseStructuredPayload,
  parseStructuredReview,
  readableCardText,
  sameReadableCardText,
  StructuredEnvelopeResult,
  StructuredPayloadDetail,
  StructuredPayloadInline,
  StructuredReviewResult,
} from './StructuredReviewResult.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

describe('bindOpenDetail', () => {
  it('无回调返回 undefined；有回调则携带载荷', () => {
    expect(
      bindOpenDetail(undefined, { kind: 'envelope', envelope: { summary: 'x' } }),
    ).toBeUndefined()
    const onOpen = vi.fn()
    const payload = {
      kind: 'review' as const,
      review: { verdict: 'pass' as const, findings: [] },
    }
    const open = bindOpenDetail(onOpen, payload)
    expect(open).toBeTypeOf('function')
    open?.()
    expect(onOpen).toHaveBeenCalledWith(payload)
  })
})

describe('parseStructuredReview', () => {
  it('解析判定与 findings', () => {
    const review = parseStructuredReview(
      JSON.stringify({
        verdict: 'pass',
        summary: '可以合并',
        findings: [{ severity: 'low', file: 'src/a.ts', line: 12, message: '命名可更清晰' }],
      }),
    )
    expect(review).toEqual({
      verdict: 'pass',
      summary: '可以合并',
      findings: [{ severity: 'low', file: 'src/a.ts', line: 12, message: '命名可更清晰' }],
    })
  })

  it('映射更多判定别名与分组 findings', () => {
    expect(
      parseStructuredReview(
        JSON.stringify({
          verdict: 'FAILED',
          findings: {
            critical: [{ message: '崩溃', file: 'a.ts' }],
            warning: [{ message: '警告', file: 'b.ts' }],
            note: [{ message: '提示', file: 'c.ts' }],
          },
        }),
      ),
    ).toEqual({
      verdict: 'revise',
      findings: [
        { severity: 'high', message: '崩溃', file: 'a.ts' },
        { severity: 'medium', message: '警告', file: 'b.ts' },
        { severity: 'info', message: '提示', file: 'c.ts' },
      ],
    })
    expect(parseStructuredReview(JSON.stringify({ verdict: 'approved', findings: [] }))).toEqual({
      verdict: 'pass',
      findings: [],
    })
  })

  it('从前置说明后的围栏或裸 JSON 抽出审查结果', () => {
    const fenced = parseStructuredReview(
      [
        '只读分析如下：',
        '```json',
        JSON.stringify({
          status: 'completed',
          summary: '探索完成',
          output: {
            verdict: 'pass_with_minor_gaps',
            findings: {
              blocking: [],
              important: [{ message: '命名偏弱', file: 'a.ts' }],
              suggestions: [{ message: '可补注释', file: 'b.ts' }],
            },
          },
        }),
        '```',
      ].join('\n'),
    )
    expect(fenced?.verdict).toBe('pass')
    expect(fenced?.summary).toBe('探索完成')
    expect(fenced?.findings).toEqual([
      { severity: 'medium', message: '命名偏弱', file: 'a.ts' },
      { severity: 'low', message: '可补注释', file: 'b.ts' },
    ])

    const bare = parseStructuredPayload(
      '审查完毕。以下是完整发现清单。\n' +
        JSON.stringify({
          status: 'completed',
          summary: '有阻塞',
          output: {
            verdict: 'revise',
            findings: { blocking: [{ problem: '缺边界', location: 'math.ts:3' }] },
          },
        }),
    )
    expect(bare).toMatchObject({
      kind: 'review',
      review: {
        verdict: 'revise',
        summary: '有阻塞',
        findings: [{ severity: 'high', message: '缺边界', file: 'math.ts', line: 3 }],
      },
    })
  })

  it('兼容 issues、problem/location、中文严重度、围栏 JSON 与委派信封', () => {
    const nested = parseStructuredReview(
      JSON.stringify({
        status: 'completed',
        summary: '审查完成',
        output: {
          verdict: 'revise',
          feedback: '补测试',
          issues: [{ severity: 'high', message: '缺少边界检查', file: 'math.ts' }],
        },
      }),
    )
    expect(nested?.verdict).toBe('revise')
    expect(nested?.summary).toBe('补测试')
    expect(nested?.findings).toEqual([
      { severity: 'high', message: '缺少边界检查', file: 'math.ts' },
    ])

    const aliases = parseStructuredReview(
      JSON.stringify({
        status: 'completed',
        summary: '外层摘要',
        output: {
          verdict: 'revise',
          issues: [
            { severity: '高', location: 'src/math.ts:10', problem: '浮点误差', impact: '结果不稳' },
            { severity: '中', path: 'src/index.ts', problem: '导入扩展名' },
          ],
          verified_accurate: ['加法正确'],
          conclusion: '需要修改',
        },
      }),
    )
    expect(aliases?.findings).toEqual([
      { severity: 'high', message: '浮点误差', file: 'src/math.ts', line: 10 },
      { severity: 'medium', message: '导入扩展名', file: 'src/index.ts' },
    ])
    expect(aliases?.verifiedAccurate).toEqual(['加法正确'])
    expect(aliases?.conclusion).toBe('需要修改')
    expect(aliases?.summary).toBe('外层摘要')

    const fenced = parseStructuredReview('```json\n{"verdict":"pass","findings":[]}\n```')
    expect(fenced).toEqual({ verdict: 'pass', findings: [] })

    const titled = parseStructuredReview(
      JSON.stringify({
        findings: [
          { title: '  标题问题  ', severity: 'info' },
          { description: '描述问题', file: '  ', severity: 'nope' },
          { severity: 'high' },
          { message: '   ' },
          null,
          'skip',
        ],
      }),
    )
    expect(titled).toEqual({
      findings: [{ severity: 'info', message: '标题问题' }, { message: '描述问题' }],
    })

    const bareIssues = parseStructuredReview(
      JSON.stringify([{ severity: '低', location: 'a.ts', problem: '缺测' }]),
    )
    expect(bareIssues?.findings).toEqual([{ severity: 'low', message: '缺测', file: 'a.ts' }])
  })

  it('普通文本与无关 JSON 回退', () => {
    expect(parseStructuredReview('普通说明')).toBeUndefined()
    expect(parseStructuredReview('')).toBeUndefined()
    expect(parseStructuredReview('{"status":"completed","summary":"ok"}')).toBeUndefined()
    expect(parseStructuredReview('[]')).toBeUndefined()
    expect(parseStructuredReview('{not json')).toBeUndefined()
    expect(parseStructuredReview('```\nnot-json\n```')).toBeUndefined()
    expect(parseStructuredReview('42')).toBeUndefined()
    // 空围栏正文、括号平衡但非法 JSON、截断数组片段
    expect(parseStructuredReview('```json\n\n```')).toBeUndefined()
    expect(parseStructuredReview('{not: valid}')).toBeUndefined()
    expect(parseStructuredReview('[{"severity":"low","message":"ok"}]\n</tag>trailing')).toEqual({
      findings: [{ severity: 'low', message: 'ok' }],
    })
  })
})

describe('parseStructuredPayload / readable helpers', () => {
  it('解析探索信封并抽出可读摘要', () => {
    const text = JSON.stringify({
      status: 'completed',
      summary: '已完成项目探索',
      output: { project_files: ['src/math.ts', 'test/math.test.ts'] },
      reads_only: true,
    })
    expect(parseStructuredPayload(text)).toEqual({
      kind: 'envelope',
      envelope: {
        status: 'completed',
        summary: '已完成项目探索',
        output: { project_files: ['src/math.ts', 'test/math.test.ts'] },
      },
    })
    expect(extractReadableSummary(text)).toBe('已完成项目探索')
    expect(readableCardText(text)).toBe('已完成项目探索')

    // 无 summary 的信封、仅有 output 且 status 非字符串、仅有 status 无 output
    expect(
      parseStructuredPayload(JSON.stringify({ status: 'completed', output: {} })),
    ).toBeUndefined()
    expect(
      parseStructuredPayload(JSON.stringify({ summary: '仅 output', output: null, status: 1 })),
    ).toEqual({
      kind: 'envelope',
      // output: null 不进入详情；非字符串 status 忽略
      envelope: { summary: '仅 output' },
    })
    expect(
      parseStructuredPayload(JSON.stringify({ status: 'completed', summary: '仅 status' })),
    ).toEqual({
      kind: 'envelope',
      envelope: { status: 'completed', summary: '仅 status' },
    })
    // 围栏内非对象 JSON → 解析成功但不当作审查结果
    expect(parseStructuredReview('```json\n42\n```')).toBeUndefined()
  })

  it('审查信封优先走 review kind', () => {
    const text = JSON.stringify({
      status: 'completed',
      summary: '审查完成',
      output: { verdict: 'pass', issues: [{ severity: 'low', message: '小问题', file: 'a.ts' }] },
    })
    const payload = parseStructuredPayload(text)
    expect(payload?.kind).toBe('review')
    if (payload?.kind === 'review') {
      expect(payload.review.verdict).toBe('pass')
      expect(payload.review.findings).toHaveLength(1)
    }
  })
})

describe('StructuredReviewResult', () => {
  it('渲染判定徽章与问题列表', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredReviewResult
          review={{
            verdict: 'pass',
            summary: '没有阻塞问题',
            findings: [{ severity: 'medium', file: 'test/a.ts', line: 3, message: '断言偏弱' }],
          }}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('structured-review-result')
    expect(card.textContent).toContain('通过')
    expect(card.textContent).toContain('没有阻塞问题')
    expect(card.textContent).toContain('中')
    expect(card.textContent).toContain('test/a.ts:3')
    expect(card.textContent).toContain('断言偏弱')
  })

  it('紧凑模式只展示前几条，并触发侧栏详情', () => {
    const onOpenDetail = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredReviewResult
          compact
          onOpenDetail={onOpenDetail}
          review={{
            verdict: 'revise',
            summary: '需要改',
            findings: [
              { severity: 'high', file: 'a.ts', message: '一' },
              { severity: 'medium', file: 'b.ts', message: '二' },
              { severity: 'low', file: 'c.ts', message: '三' },
              { severity: 'low', file: 'd.ts', message: '四' },
            ],
          }}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('structured-review-result')
    expect(card.getAttribute('data-compact')).toBe('true')
    expect(card.textContent).toContain('4 个问题')
    expect(card.textContent).toContain('一')
    expect(card.textContent).toContain('三')
    expect(card.textContent).not.toContain('四')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
  })

  it('渲染需要修改、仅行号、仅文件、无严重度的条目', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredReviewResult
          review={{
            verdict: 'revise',
            findings: [
              { line: 9, message: '只给了行号' },
              { file: 'only.ts', message: '只给了文件' },
              { message: '没有位置' },
            ],
          }}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('structured-review-result')
    expect(card.textContent).toContain('需要修改')
    expect(card.textContent).toContain(':9')
    expect(card.textContent).toContain('只给了行号')
    expect(card.textContent).toContain('only.ts')
    expect(card.textContent).toContain('只给了文件')
    expect(card.textContent).toContain('没有位置')
  })
})

describe('StructuredEnvelopeResult', () => {
  it('紧凑模式只显示摘要，详情进侧栏', () => {
    const onOpenDetail = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          compact
          onOpenDetail={onOpenDetail}
          envelope={{
            status: 'completed',
            summary: '已完成探索',
            output: { project_files: ['a.ts'] },
          }}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('structured-envelope-result')
    expect(card.textContent).toContain('已完成探索')
    expect(card.textContent).not.toContain('project_files')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
  })

  it('完整模式递归渲染嵌套结构、空集合与混合数组', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          envelope={{
            status: 'completed',
            summary: '摘要',
            output: {
              structure: {},
              residual_issues: [],
              snippets: [{ message: '片段问题', file: 's.ts' }, { not: 'finding' }],
              verdict: 'needs_changes',
              unknown_flag: false,
            },
          }}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('structured-envelope-result')
    expect(card.textContent).toContain('结构')
    expect(card.textContent).toContain('（空）')
    expect(card.textContent).toContain('残留问题')
    expect(card.textContent).toContain('（空列表）')
    expect(card.textContent).toContain('片段问题')
    expect(card.textContent).toContain('需要修改')
    expect(card.textContent).toContain('否')

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          envelope={{
            status: 'completed',
            summary: '摘要',
            output: { verdict: 'custom_unknown_verdict' },
          }}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain(
      'custom_unknown_verdict',
    )

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          envelope={{
            status: 'completed',
            summary: '摘要',
            output: {
              findings: [
                { severity: 'high', message: '全是 finding', file: 'a.ts' },
                { severity: 'low', message: '另一条', file: 'b.ts' },
              ],
              mixed: [1, 'x'],
              odd: 10n as unknown as number,
            },
          }}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('全是 finding')
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('另一条')
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('10')
  })

  it('完整模式按 output 类型渲染字符串、列表与对象', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          envelope={{ status: 'completed', summary: '摘要', output: '**只读**完成' }}
        />
      </I18nextProvider>,
    )
    expect(
      screen.getByTestId('structured-envelope-result').querySelector('strong')?.textContent,
    ).toBe('只读')

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          envelope={{ status: 'completed', summary: '摘要', output: ['a.ts', 'b.ts'] }}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('a.ts')
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('b.ts')

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          envelope={{
            status: 'completed',
            summary: '摘要',
            output: { count: 2, ok: true, nested: { x: 1 } },
          }}
        />
      </I18nextProvider>,
    )
    const objectCard = screen.getByTestId('structured-envelope-result')
    expect(objectCard.textContent).toContain('Count')
    expect(objectCard.textContent).toContain('2')
    expect(objectCard.textContent).toContain('X')
    expect(objectCard.textContent).toContain('1')
    expect(objectCard.textContent).not.toContain('"x": 1')

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult envelope={{ status: 'completed', summary: '摘要', output: 42 }} />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('42')

    // 空 / null output：不渲染预览，也不出侧栏入口
    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult
          compact
          onOpenDetail={() => undefined}
          envelope={{ status: 'completed', summary: '无详情', output: null }}
        />
      </I18nextProvider>,
    )
    expect(screen.queryByTestId('structured-detail-trigger')).toBeNull()
    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredEnvelopeResult envelope={{ summary: '空对象', output: {} }} />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('空对象')
  })
})

describe('StructuredPayloadInline / Detail / readableCardText', () => {
  it('内联组件渲染审查与信封，解析失败返回 null', () => {
    const onOpenDetail = vi.fn()
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadInline
          text={JSON.stringify({
            verdict: 'pass',
            findings: [{ severity: 'info', message: '提示项' }],
          })}
          onOpenDetail={onOpenDetail}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-review-result').textContent).toContain('提示项')

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadInline
          text={JSON.stringify({
            status: 'completed',
            summary: '信封摘要',
            output: { files: ['a.ts'] },
          })}
          onOpenDetail={onOpenDetail}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('信封摘要')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalled()

    // 无回调时信封不渲染侧栏入口
    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadInline
          text={JSON.stringify({
            status: 'completed',
            summary: '无回调信封',
            output: { files: ['a.ts'] },
          })}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('无回调信封')
    expect(screen.queryByTestId('structured-detail-trigger')).toBeNull()

    // 空 findings 的审查卡片：列表不渲染
    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredReviewResult review={{ verdict: 'pass', findings: [] }} />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-review-result').querySelector('ul')).toBeNull()

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadInline text="普通说明" />
      </I18nextProvider>,
    )
    expect(screen.queryByTestId('structured-review-result')).toBeNull()
    expect(screen.queryByTestId('structured-envelope-result')).toBeNull()
  })

  it('详情组件完整展示审查与信封', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadDetail
          payload={{
            kind: 'review',
            review: {
              verdict: 'revise',
              summary: '摘要',
              findings: [{ severity: 'low', message: '小问题' }],
              verifiedAccurate: ['已确认'],
              conclusion: '结论另述',
            },
          }}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-review-result').textContent).toContain('已核实准确')
    expect(screen.getByTestId('structured-review-result').textContent).toContain('结论另述')

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadDetail
          payload={{
            kind: 'envelope',
            envelope: { summary: '阶段结论', output: { path: 'src/a.ts' } },
          }}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-envelope-result').textContent).toContain('Path')
  })

  it('humanizeFieldKey 与 sameReadableCardText', () => {
    expect(humanizeFieldKey('structureMap')).toBe('Structure Map')
    expect(humanizeFieldKey('coverage_gaps')).toBe('Coverage Gaps')
    expect(sameReadableCardText('同一段', '同一段')).toBe(true)
    expect(
      sameReadableCardText(
        JSON.stringify({ status: 'completed', summary: '探索完成', output: { a: 1 } }),
        '探索完成',
      ),
    ).toBe(true)
    expect(sameReadableCardText('甲', '乙')).toBe(false)
  })

  it('容忍 question 为 null 的探索信封', () => {
    const payload = parseStructuredPayload(
      JSON.stringify({
        status: 'completed',
        summary: '结构探索完成',
        output: { structureMap: [{ path: 'src' }], importGraph: {} },
        question: null,
      }),
    )
    expect(payload).toMatchObject({
      kind: 'envelope',
      envelope: { summary: '结构探索完成', status: 'completed' },
    })
  })

  it('字符串化 output + partially_satisfies 解析为审查结果，外层 summary 优先', () => {
    const nested = {
      verdict: 'partially_satisfies',
      summary: '内层摘要（不应优先）',
      what_checks_out: ['加减法在位'],
      issues: [{ severity: 'Critical', file: 'a.ts', problem: '缺边界' }],
    }
    const payload = parseStructuredPayload(
      JSON.stringify({
        status: 'completed',
        summary: '外层结论摘要',
        output: JSON.stringify(nested),
        question: null,
      }),
    )
    expect(payload).toMatchObject({
      kind: 'review',
      review: {
        verdict: 'revise',
        summary: '外层结论摘要',
        findings: [{ severity: 'high', file: 'a.ts', message: '缺边界' }],
        verifiedAccurate: ['加减法在位'],
      },
    })
    expect(readableCardText('{"status":"completed","summary":"窥探","output":{')).toBe('窥探')
  })

  it('readableCardText 与截断 JSON 抢救', () => {
    expect(readableCardText('普通文本')).toBe('普通文本')
    expect(
      readableCardText(JSON.stringify({ status: 'completed', summary: '可读', output: { a: 1 } })),
    ).toBe('可读')
    expect(readableCardText(JSON.stringify({ verdict: 'pass', findings: [] }))).toBe(
      JSON.stringify({ verdict: 'pass', findings: [] }),
    )

    const truncated = parseStructuredReview(
      '{"verdict":"revise","issues":[{"severity":"提示","problem":"缺测","file":"a.ts"}]}\n</think>trailing',
    )
    expect(truncated?.verdict).toBe('revise')
    expect(truncated?.findings).toEqual([{ severity: 'info', message: '缺测', file: 'a.ts' }])

    expect(
      parseStructuredReview(JSON.stringify({ findings: [{ severity: '信息', issue: '说明项' }] })),
    ).toEqual({ findings: [{ severity: 'info', message: '说明项' }] })

    // 截断后括号不平衡：抢救失败，回退 undefined。
    expect(parseStructuredReview('{"verdict":"pass","findings":[')).toBeUndefined()
    // 非对象 JSON（数字）不当作结构化载荷。
    expect(parseStructuredPayload('42')).toBeUndefined()
    expect(parseStructuredPayload('{"summary":"only"}')).toBeUndefined()

    // verified_accurate 过滤空串；conclusion 与 summary 相同时不重复保留
    expect(
      parseStructuredReview(
        JSON.stringify({
          verdict: 'pass',
          summary: '同文',
          conclusion: '同文',
          verified_accurate: ['', '  ', 3, '保留'],
        }),
      ),
    ).toEqual({ verdict: 'pass', summary: '同文', findings: [], verifiedAccurate: ['保留'] })
  })

  it('内联审查在有详情回调时也可打开侧栏', () => {
    const onOpenDetail = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadInline
          text={JSON.stringify({
            verdict: 'revise',
            summary: '多项问题',
            findings: [
              { severity: 'high', message: 'a' },
              { severity: 'medium', message: 'b' },
              { severity: 'low', message: 'c' },
              { severity: 'low', message: 'd' },
            ],
          })}
          onOpenDetail={onOpenDetail}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
    expect(onOpenDetail.mock.calls[0]?.[0]).toMatchObject({ kind: 'review' })
  })

  it('仅有结论差异时紧凑审查也可打开侧栏；无回调时不渲染入口', () => {
    const onOpenDetail = vi.fn()
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <StructuredReviewResult
          compact
          onOpenDetail={onOpenDetail}
          review={{
            verdict: 'revise',
            summary: '摘要',
            findings: [],
            conclusion: '更详细的结论',
          }}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()

    rerender(
      <I18nextProvider i18n={i18n}>
        <StructuredPayloadInline
          text={JSON.stringify({
            verdict: 'revise',
            summary: '摘要',
            findings: [],
            conclusion: '更详细的结论',
          })}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('structured-review-result').textContent).toContain('摘要')
    expect(screen.queryByTestId('structured-detail-trigger')).toBeNull()
  })
})
