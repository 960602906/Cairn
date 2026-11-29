// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewLoopView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { ReviewLoopCard } from './ReviewLoopCard.js'

const i18n = createI18n('zh-CN')

const loop = (patch: Partial<ReviewLoopView> = {}): ReviewLoopView => ({
  reviewId: 'rv1',
  runId: 'r1',
  turnId: 't1',
  seq: 1,
  rounds: [],
  status: undefined,
  summary: undefined,
  ...patch,
})

afterEach(cleanup)

describe('ReviewLoopCard（M7-07）', () => {
  it('运行中显示进行状态与已完成的轮次', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          loop={loop({
            rounds: [
              {
                round: 1,
                makerRunId: 'maker-1',
                checkerRunId: 'checker-1',
                verdict: 'revise',
                feedback: '补充测试',
              },
            ],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '审查循环' })
    expect(card.textContent).toContain('进行中')
    expect(card.textContent).toContain('1 轮')
    expect(card.textContent).toContain('第 1 轮')
    expect(card.textContent).toContain('需要修改')
    expect(card.textContent).toContain('补充测试')
  })

  it('通过后显示结局与摘要', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          loop={loop({
            rounds: [{ round: 1, makerRunId: 'm1', checkerRunId: 'c1', verdict: 'pass' }],
            status: 'passed',
            summary: '可以合并',
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '审查循环' })
    expect(card.textContent).toContain('已通过')
    expect(card.textContent).toContain('可以合并')
    expect(card.textContent).toContain('通过')
  })

  it.each([
    ['exhausted', '轮次用尽'],
    ['failed', '失败'],
    ['stopped', '已停止'],
    ['limit_reached', '触及限额'],
  ] as const)('结局 %s 显示为 %s', (status, text) => {
    render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard loop={loop({ status })} />
      </I18nextProvider>,
    )
    expect(screen.getByRole('region', { name: '审查循环' }).textContent).toContain(text)
  })

  it('轮次反馈是信封或审查 JSON 时，无侧栏回调也不崩溃', () => {
    const envelope = JSON.stringify({
      status: 'completed',
      summary: '无回调信封',
      output: { ok: true },
    })
    const review = JSON.stringify({
      status: 'completed',
      summary: '无回调审查',
      output: {
        verdict: 'revise',
        issues: [{ severity: 'low', message: '小问题', file: 'a.ts' }],
      },
    })
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          loop={loop({
            rounds: [
              {
                round: 1,
                makerRunId: 'm1',
                checkerRunId: 'c1',
                verdict: 'revise',
                feedback: envelope,
              },
            ],
          })}
        />
      </I18nextProvider>,
    )
    expect(screen.getByRole('region', { name: '审查循环' }).textContent).toContain('无回调信封')
    expect(screen.queryByTestId('structured-detail-trigger')).toBeNull()

    rerender(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          loop={loop({
            rounds: [
              {
                round: 1,
                makerRunId: 'm1',
                checkerRunId: 'c1',
                verdict: 'revise',
                feedback: review,
              },
            ],
          })}
        />
      </I18nextProvider>,
    )
    expect(screen.getByRole('region', { name: '审查循环' }).textContent).toContain('无回调审查')
  })

  it('轮次反馈若是探索信封，展示摘要并支持侧栏详情', () => {
    const onOpenDetail = vi.fn()
    const feedback = JSON.stringify({
      status: 'completed',
      summary: 'Maker 草案已产出',
      output: { draft: '补测试清单', files: ['src/math.ts'] },
    })
    render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          onOpenDetail={onOpenDetail}
          loop={loop({
            rounds: [
              {
                round: 1,
                makerRunId: 'maker-1',
                checkerRunId: 'checker-1',
                verdict: 'revise',
                feedback,
              },
            ],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '审查循环' })
    expect(card.textContent).toContain('Maker 草案已产出')
    expect(card.textContent).not.toContain('"draft"')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
    expect(onOpenDetail.mock.calls[0]?.[0]).toMatchObject({
      kind: 'envelope',
      envelope: { summary: 'Maker 草案已产出' },
    })
  })

  it('轮次反馈若是 JSON 信封，只展示可读摘要而非原始 JSON', () => {
    const onOpenDetail = vi.fn()
    const feedback = JSON.stringify({
      status: 'completed',
      summary: 'Maker 结论基本吻合',
      output: {
        verdict: 'revise',
        issues: [
          { severity: '高', location: 'src/math.ts', problem: '浮点误差' },
          { severity: '中', location: 'src/index.ts', problem: '导入扩展名' },
          { severity: '低', location: 'package.json', problem: '缺 test 脚本' },
          { severity: '低', location: 'test/math.test.ts', problem: '覆盖不足' },
        ],
      },
    })
    render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          onOpenDetail={onOpenDetail}
          loop={loop({
            rounds: [
              {
                round: 1,
                makerRunId: 'maker-1',
                checkerRunId: 'checker-1',
                verdict: 'revise',
                feedback,
              },
            ],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '审查循环' })
    expect(card.textContent).toContain('Maker 结论基本吻合')
    expect(card.textContent).toMatch(/需要修改/)
    expect(card.textContent).toContain('4 个问题')
    expect(card.textContent).not.toContain('"status"')
    expect(card.textContent).not.toContain('"output"')
    expect(card.textContent).not.toContain('覆盖不足')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
    expect(onOpenDetail.mock.calls[0]?.[0]).toMatchObject({
      kind: 'review',
      review: { verdict: 'revise' },
    })
  })

  it('结局摘要与末轮反馈相同时不重复渲染', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <ReviewLoopCard
          loop={loop({
            rounds: [
              {
                round: 1,
                makerRunId: 'm1',
                checkerRunId: 'c1',
                verdict: 'revise',
                feedback: '先补测试',
              },
              {
                round: 2,
                makerRunId: 'm2',
                checkerRunId: 'c2',
                verdict: 'revise',
                feedback: '仍缺边界用例',
              },
            ],
            status: 'exhausted',
            summary: '仍缺边界用例',
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '审查循环' })
    expect(card.textContent).toContain('仍缺边界用例')
    expect(card.textContent?.split('仍缺边界用例')).toHaveLength(2)
  })
})
