// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  extractReadableSummary,
  parseStructuredPayload,
  parseStructuredReview,
  readableCardText,
  StructuredEnvelopeResult,
  StructuredReviewResult,
} from './StructuredReviewResult.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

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
})
