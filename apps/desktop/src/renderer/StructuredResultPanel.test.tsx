// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { StructuredResultPanel } from './StructuredResultPanel.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

describe('StructuredResultPanel', () => {
  it('无载荷时显示空状态', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredResultPanel payload={undefined} />
      </I18nextProvider>,
    )
    expect(screen.getByText('还没有打开结果详情。')).toBeTruthy()
    expect(screen.getByText(/在对话里点击/)).toBeTruthy()
  })

  it('渲染完整审查详情', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredResultPanel
          payload={{
            kind: 'review',
            review: {
              verdict: 'revise',
              summary: '需要补测',
              findings: [{ severity: 'high', file: 'a.ts', message: '缺边界' }],
              verifiedAccurate: ['加法正确'],
              conclusion: '先修高优先级',
            },
          }}
        />
      </I18nextProvider>,
    )
    const panel = screen.getByTestId('structured-result-panel')
    expect(panel.textContent).toContain('需要补测')
    expect(panel.textContent).toContain('缺边界')
    expect(panel.textContent).toContain('已核实准确')
    expect(panel.textContent).toContain('加法正确')
    expect(panel.textContent).toContain('先修高优先级')
  })

  it('渲染探索信封完整 output', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredResultPanel
          payload={{
            kind: 'envelope',
            envelope: {
              status: 'completed',
              summary: '探索完成',
              output: {
                structure: { src: ['a.ts'], test: ['a.test.ts'] },
                verdict: 'pass_with_minor_gaps',
                goal_satisfied: true,
                residual_issues: ['小缺口'],
              },
            },
          }}
        />
      </I18nextProvider>,
    )
    const panel = screen.getByTestId('structured-result-panel')
    expect(panel.textContent).toContain('探索完成')
    expect(panel.textContent).toContain('结构')
    expect(panel.textContent).toContain('Src')
    expect(panel.textContent).toContain('a.ts')
    expect(panel.textContent).toContain('通过（有小缺口）')
    expect(panel.textContent).toContain('目标已满足')
    expect(panel.textContent).toContain('是')
    expect(panel.textContent).toContain('残留问题')
    expect(panel.textContent).not.toContain('"src"')
    expect(panel.className).toContain('pb-10')
  })

  it('常见驼峰字段本地化，未命中词表时 Title Case', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <StructuredResultPanel
          payload={{
            kind: 'envelope',
            envelope: {
              summary: '审查摘要',
              output: {
                reviewedFiles: ['a.ts'],
                coverageGaps: [{ gap: '缺测', impact: '中' }],
                noIssueNotes: ['无阻塞'],
                customCamelField: '值',
              },
            },
          }}
        />
      </I18nextProvider>,
    )
    const panel = screen.getByTestId('structured-result-panel')
    expect(panel.textContent).toContain('已审查文件')
    expect(panel.textContent).toContain('覆盖缺口')
    expect(panel.textContent).toContain('无问题备注')
    expect(panel.textContent).toContain('Custom Camel Field')
    expect(panel.textContent).not.toContain('reviewedFiles')
  })
})
