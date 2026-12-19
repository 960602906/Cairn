// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PipelineView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { PipelineCard } from './PipelineCard.js'

const i18n = createI18n('zh-CN')

const pipeline = (patch: Partial<PipelineView> = {}): PipelineView => ({
  pipelineId: 'pl1',
  runId: 'r1',
  turnId: 't1',
  seq: 1,
  stages: [],
  status: undefined,
  skipped: [],
  summary: undefined,
  ...patch,
})

afterEach(cleanup)

describe('PipelineCard（M7-08）', () => {
  it('运行中显示进度与已完成阶段', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          pipeline={pipeline({
            stages: [
              { stage: 'build', agentRunId: 'run-build', status: 'completed', summary: '构建完成' },
            ],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('进行中')
    expect(card.textContent).toContain('1/1 阶段')
    expect(card.textContent).toContain('build')
    expect(card.textContent).toContain('构建完成')
  })

  it('失败后显示跳过项与失败原因', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          pipeline={pipeline({
            stages: [
              { stage: 'build', agentRunId: 'run-build', status: 'completed', summary: '构建完成' },
              { stage: 'check', agentRunId: 'run-check', status: 'failed', summary: '检查失败' },
            ],
            status: 'failed',
            skipped: ['docs'],
            summary: '检查失败',
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('失败')
    expect(card.textContent).toContain('1/3 阶段')
    expect(card.textContent).toContain('跳过：docs')
  })

  it.each([
    ['completed', '已完成'],
    ['stopped', '已停止'],
    ['limit_reached', '触及限额'],
  ] as const)('结局 %s 显示为 %s', (status, text) => {
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard pipeline={pipeline({ status })} />
      </I18nextProvider>,
    )
    expect(screen.getByRole('region', { name: '流水线' }).textContent).toContain(text)
  })

  it('阶段被停止或触发限额时有对应文案', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          pipeline={pipeline({
            stages: [
              { stage: 'a', agentRunId: 'run-a', status: 'aborted' },
              { stage: 'b', agentRunId: 'run-b', status: 'limit_reached' },
              { stage: 'c', agentRunId: 'run-c', status: 'needs_input' },
            ],
            status: 'stopped',
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('已停止')
    expect(card.textContent).toContain('触及限额')
    expect(card.textContent).toContain('需要输入')
  })

  it('阶段摘要按 Markdown 渲染，不把 ## 与加粗当成原文', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          pipeline={pipeline({
            stages: [
              {
                stage: 'explore',
                agentRunId: 'run-explore',
                status: 'completed',
                summary: '## 结论摘要\n\n**只读分析**完成。',
              },
            ],
            status: 'completed',
            summary: '全部阶段完成',
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.querySelector('h3')?.textContent).toContain('结论摘要')
    expect(card.querySelector('strong')?.textContent).toBe('只读分析')
    expect(card.textContent).not.toContain('## 结论摘要')
  })

  it('探索阶段 JSON 信封在无侧栏回调时仍只显示摘要', () => {
    const summary = JSON.stringify({
      status: 'completed',
      summary: '无回调探索摘要',
      output: { files: ['a.ts'] },
    })
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          pipeline={pipeline({
            stages: [{ stage: 'explore', agentRunId: 'run-explore', status: 'completed', summary }],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('无回调探索摘要')
    expect(card.textContent).not.toContain('"files"')
    expect(screen.queryByTestId('structured-detail-trigger')).toBeNull()
  })

  it('探索阶段若是 JSON 信封，只展示可读摘要而非原始 JSON', () => {
    const onOpenDetail = vi.fn()
    const summary = JSON.stringify({
      status: 'completed',
      summary: '已完成对该项目的结构探索',
      output: {
        project_files: ['package.json', 'src/math.ts', 'test/math.test.ts'],
        math_ts: { exports: ['add', 'subtract'] },
      },
      reads_only: true,
    })
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          onOpenDetail={onOpenDetail}
          pipeline={pipeline({
            stages: [{ stage: 'explore', agentRunId: 'run-explore', status: 'completed', summary }],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('已完成对该项目的结构探索')
    expect(card.textContent).not.toContain('"project_files"')
    expect(card.textContent).not.toContain('"status"')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
  })

  it('流水线结局与末阶段摘要相同时不重复渲染', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          pipeline={pipeline({
            stages: [
              {
                stage: 'review',
                agentRunId: 'run-review',
                status: 'completed',
                summary: '审查通过，仅有小缺口',
              },
            ],
            status: 'completed',
            summary: '审查通过，仅有小缺口',
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('审查通过，仅有小缺口')
    expect(card.textContent?.split('审查通过，仅有小缺口')).toHaveLength(2)
  })

  it('question 为 null 的探索信封仍可解析并打开侧栏', () => {
    const onOpenDetail = vi.fn()
    const summary = JSON.stringify({
      status: 'completed',
      summary: '结构探索完成',
      output: { structureMap: [{ path: 'src' }], importGraph: { 'a.ts': [] } },
      question: null,
    })
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          onOpenDetail={onOpenDetail}
          pipeline={pipeline({
            stages: [{ stage: 'explore', agentRunId: 'run-explore', status: 'completed', summary }],
          })}
        />
      </I18nextProvider>,
    )
    const card = screen.getByRole('region', { name: '流水线' })
    expect(card.textContent).toContain('结构探索完成')
    expect(card.textContent).not.toContain('structureMap')
    fireEvent.click(screen.getByTestId('structured-detail-trigger'))
    expect(onOpenDetail).toHaveBeenCalledOnce()
  })

  it('点击阶段详情按钮调用 onOpenRun', () => {
    const onOpenRun = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <PipelineCard
          onOpenRun={onOpenRun}
          pipeline={pipeline({
            stages: [{ stage: 'explore', agentRunId: 'run-explore', status: 'completed' }],
          })}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '打开子 Agent 详情' }))
    expect(onOpenRun).toHaveBeenCalledWith('run-explore')
  })
})
