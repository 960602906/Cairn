// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { parseStructuredReview, StructuredReviewResult } from './StructuredReviewResult.js'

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

  it('兼容 issues、title/description、围栏 JSON 与委派信封', () => {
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
