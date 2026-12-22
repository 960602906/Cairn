// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type PlanView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { createStore } from 'zustand/vanilla'
import {
  PlanActions,
  PlanDetails,
  PlanProgress,
  PlanSummaryCard,
  TaskProgress,
  planDocument,
  planInProgress,
  planPreview,
} from './PlanCard.js'
import { preWrapBreakClass } from './text-wrap.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const plan: PlanView = {
  planId: 'pl1',
  content: {
    goal: '读代码',
    files: ['src/a.ts'],
    steps: [{ id: 'read', title: '读 src/a.ts' }],
    risks: '可能漏掉入口',
    verification: '单测通过',
    markdown: '1. 读代码',
  },
  steps: [{ id: 'read', title: '读 src/a.ts', status: 'pending' }],
  status: 'proposed',
  seq: 1,
  runId: 'r1',
  turnId: 't1',
}

const makeStore = (overrides: Record<string, unknown> = {}) =>
  createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    awaitingTurn: {},
    views: { s1: createSessionView('s1') },
    approvePlan: vi.fn(async () => true),
    replan: vi.fn(async () => true),
    abandonPlan: vi.fn(async () => true),
    ...overrides,
  })) as unknown as SessionStore

const wrap = (ui: ReactNode, store = makeStore()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('plan documents', () => {
  it('uses markdown or builds a fallback document and preview', () => {
    expect(planDocument(plan)).toBe('1. 读代码')
    expect(planPreview(plan)).toBe('1. 读代码')

    const fallback = {
      ...plan,
      content: { ...plan.content, markdown: '', risks: '', verification: '' },
    }
    expect(planDocument(fallback)).toContain('## Steps')
    expect(planDocument(fallback)).toContain('None')
    expect(planPreview(fallback)).toContain('## Files')
  })
})

describe('PlanSummaryCard', () => {
  it('copies, downloads, opens, approves, replans, and abandons', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    const store = makeStore()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:plan'),
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    wrap(<PlanSummaryCard plan={plan} onOpen={onOpen} />, store)

    expect(screen.getByText('读代码')).toBeTruthy()
    expect(screen.getByText('1. 读代码')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '复制计划' }))
    expect(writeText).toHaveBeenCalledWith('1. 读代码')
    expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '下载计划' }))
    expect(URL.createObjectURL).toHaveBeenCalled()
    expect(click).toHaveBeenCalledOnce()

    await user.click(screen.getByRole('button', { name: '查看完整计划：读代码' }))
    expect(onOpen).toHaveBeenCalledWith('pl1')
    await user.click(screen.getByRole('button', { name: '在右侧打开计划' }))
    expect(onOpen).toHaveBeenCalledTimes(2)

    // 批准 / 重新规划 / 取消浮在输入框上方，见 PlanActions。
    expect(screen.queryByRole('button', { name: '批准执行' })).toBeNull()
  })

  it('keeps the copy label when the clipboard fails', async () => {
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(() => Promise.reject(new Error('denied'))) },
      configurable: true,
    })
    wrap(<PlanSummaryCard plan={plan} onOpen={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '复制计划' }))
    expect(screen.getByRole('button', { name: '复制计划' })).toBeTruthy()
  })

  it('shows completed on the summary card when every step is done in the task list', () => {
    wrap(
      <PlanSummaryCard
        plan={{
          ...plan,
          status: 'approved',
          steps: [{ id: 'read', title: '读 src/a.ts', status: 'pending' }],
        }}
        progressSteps={[{ itemId: 'read', title: '读 src/a.ts', status: 'done' }]}
        onOpen={vi.fn()}
      />,
    )
    expect(screen.getByText('已完成')).toBeTruthy()
    expect(screen.queryByText('执行中')).toBeNull()
    cleanup()

    wrap(
      <PlanSummaryCard
        plan={{
          ...plan,
          status: 'approved',
          steps: [{ id: 'read', title: '读 src/a.ts', status: 'in_progress' }],
        }}
        progressSteps={[{ itemId: 'read', title: '读 src/a.ts', status: 'in_progress' }]}
        onOpen={vi.fn()}
      />,
    )
    expect(screen.getByText('执行中')).toBeTruthy()
  })

  it('shows a canceled badge for canceled plans and a replanned one with feedback', () => {
    wrap(<PlanSummaryCard plan={{ ...plan, status: 'rejected' }} onOpen={vi.fn()} />)
    expect(screen.getByText('已取消')).toBeTruthy()
    cleanup()
    wrap(
      <PlanSummaryCard
        plan={{ ...plan, status: 'rejected', feedback: '换个做法' }}
        onOpen={vi.fn()}
      />,
    )
    expect(screen.getByText('已重新规划')).toBeTruthy()
  })
})

describe('PlanActions', () => {
  it('approves or replans a proposed plan', async () => {
    const user = userEvent.setup()
    const store = makeStore()
    wrap(<PlanActions plan={plan} />, store)
    const bar = screen.getByRole('region', { name: '待批准的计划' })
    expect(within(bar).getByText('读代码')).toBeTruthy()

    await user.click(within(bar).getByRole('button', { name: '批准执行' }))
    expect(store.getState().approvePlan).toHaveBeenCalledWith('pl1')

    await user.click(within(bar).getByRole('button', { name: '重新规划' }))
    const submit = within(bar).getByRole('button', { name: '按说明重新规划' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await user.type(within(bar).getByRole('textbox', { name: '重新规划' }), '换个做法')
    await user.click(submit)
    expect(store.getState().replan).toHaveBeenCalledWith('pl1', '换个做法')
  })

  it('keeps replan feedback for the same plan and drops it when the plan changes', async () => {
    const user = userEvent.setup()
    const store = makeStore()
    const view = wrap(<PlanActions plan={plan} />, store)
    await user.click(screen.getByRole('button', { name: '重新规划' }))
    await user.type(screen.getByRole('textbox', { name: '重新规划' }), '换个做法')

    view.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <PlanActions plan={{ ...plan }} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect((screen.getByRole('textbox', { name: '重新规划' }) as HTMLTextAreaElement).value).toBe(
      '换个做法',
    )

    const nextPlan: PlanView = {
      ...plan,
      planId: 'pl2',
      content: { ...plan.content, goal: '整理设置页' },
    }
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <PlanActions plan={nextPlan} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const bar = screen.getByRole('region', { name: '待批准的计划' })
    expect(within(bar).getByText('整理设置页')).toBeTruthy()
    expect(within(bar).getByRole('button', { name: '批准执行' })).toBeTruthy()
    expect(within(bar).queryByRole('textbox', { name: '重新规划' })).toBeNull()
    expect(within(bar).queryByText('换个做法')).toBeNull()
  })

  it('goes back from replanning and cancels the plan without starting a turn', async () => {
    const user = userEvent.setup()
    const store = makeStore()
    wrap(<PlanActions plan={plan} />, store)
    await user.click(screen.getByRole('button', { name: '重新规划' }))
    await user.click(screen.getByRole('button', { name: '返回' }))
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(store.getState().abandonPlan).toHaveBeenCalledWith('pl1')
    expect(store.getState().approvePlan).not.toHaveBeenCalled()
    expect(store.getState().replan).not.toHaveBeenCalled()
  })

  it('ignores replan submit when the note is empty or the session view is missing', async () => {
    const user = userEvent.setup()
    const emptyViewStore = makeStore({ views: {} })
    wrap(<PlanActions plan={plan} />, emptyViewStore)
    await user.click(screen.getByRole('button', { name: '重新规划' }))
    const form = screen.getByRole('textbox', { name: '重新规划' }).closest('form')!
    fireEvent.submit(form)
    expect(emptyViewStore.getState().replan).not.toHaveBeenCalled()
  })

  it('disables the actions while running and hides them once the plan is decided', () => {
    const busy = wrap(<PlanActions plan={plan} />, makeStore({ awaitingTurn: { s1: true } }))
    for (const name of ['批准执行', '重新规划', '取消']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
    }
    busy.unmount()

    wrap(<PlanActions plan={{ ...plan, status: 'approved' }} />)
    expect(screen.queryByRole('region', { name: '待批准的计划' })).toBeNull()
    cleanup()
    wrap(<PlanActions plan={undefined} />)
    expect(screen.queryByRole('region', { name: '待批准的计划' })).toBeNull()
  })

  it('stays idle when no session is selected', () => {
    wrap(<PlanActions plan={plan} />, makeStore({ activeSessionId: undefined }))
    expect((screen.getByRole('button', { name: '批准执行' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
  })
})

describe('PlanDetails', () => {
  it('shows the complete plan without review controls', () => {
    wrap(<PlanDetails plan={plan} />)
    const card = screen.getByRole('article', { name: '计划' })
    expect(within(card).getByText('读代码')).toBeTruthy()
    expect(within(card).getByText('src/a.ts')).toBeTruthy()
    expect(within(card).getByText('未开始')).toBeTruthy()
    expect(within(card).getByText('可能漏掉入口')).toBeTruthy()
    expect(within(card).getByText('单测通过')).toBeTruthy()
    expect(within(card).queryByRole('button')).toBeNull()
  })

  it('wraps long risks and verification copy', () => {
    const longUrl =
      'http://120.78.154.28:40008/doc.html#/jlt/%E6%B1%A1%E6%9F%93%E7%9B%91%E6%B5%8B/%E6%9F%A5%E8%AF%A2%E6%B1%A1%E6%9F%93%E7%89%A9%E5%AE%9E%E6%97%B6%E6%95%B0%E6%8D%AE'
    wrap(
      <PlanDetails
        plan={{
          ...plan,
          content: { ...plan.content, risks: longUrl, verification: longUrl },
        }}
      />,
    )
    const card = screen.getByRole('article', { name: '计划' })
    const nodes = within(card).getAllByText(longUrl)
    expect(nodes).toHaveLength(2)
    for (const node of nodes) {
      expect(node.className).toContain('[overflow-wrap:anywhere]')
      expect(node.className).toContain(preWrapBreakClass.split(' ')[0])
    }
  })

  it('marks each step with its status and note', () => {
    wrap(
      <PlanDetails
        running
        plan={{
          ...plan,
          steps: [
            { id: 'a', title: '读入口', status: 'done', note: '入口在 main.ts' },
            { id: 'b', title: '改实现', status: 'in_progress' },
            { id: 'c', title: '补文档', status: 'skipped' },
            { id: 'd', title: '跑测试', status: 'pending' },
          ],
        }}
      />,
    )
    const card = screen.getByRole('article', { name: '计划' })
    for (const label of ['已完成', '进行中', '已跳过', '未开始']) {
      expect(within(card).getByText(label)).toBeTruthy()
    }
    expect(within(card).getByText('说明：入口在 main.ts')).toBeTruthy()
    expect(card.querySelector('svg.lucide-circle-check')).toBeTruthy()
    expect(card.querySelector('svg.lucide-loader-circle.animate-spin')).toBeTruthy()
    expect(within(card).getByText('执行中')).toBeTruthy()
  })

  it('renders empty sections and approved or rejected status', () => {
    const empty = {
      ...plan,
      content: {
        goal: '只看一下',
        files: [],
        steps: [{ id: 'read', title: '读代码' }],
        risks: '',
        verification: '',
        markdown: '',
      },
    }
    const view = wrap(<PlanDetails plan={empty} />)
    expect(screen.getAllByText('无')).toHaveLength(3)
    view.unmount()

    wrap(<PlanDetails plan={{ ...empty, status: 'approved' }} />)
    expect(screen.getByText('已批准，正在执行')).toBeTruthy()
    cleanup()

    wrap(<PlanDetails plan={{ ...empty, status: 'rejected', feedback: '先补充测试' }} />)
    expect(screen.getByText('已要求重新规划')).toBeTruthy()
    expect(screen.getByText('说明：先补充测试')).toBeTruthy()
    cleanup()

    wrap(<PlanDetails plan={{ ...empty, status: 'rejected' }} />)
    expect(screen.getByText('已取消')).toBeTruthy()
  })
})

describe('PlanProgress', () => {
  const running: PlanView = {
    ...plan,
    status: 'approved',
    steps: [
      { id: 'a', title: '读入口', status: 'done' },
      { id: 'b', title: '改实现', status: 'in_progress' },
      { id: 'c', title: '跑测试', status: 'pending' },
      { id: 'd', title: '补文档', status: 'skipped' },
    ],
  }

  it('knows whether a plan still has work left', () => {
    expect(planInProgress(running)).toBe(true)
    expect(
      planInProgress({ ...running, steps: [{ id: 'a', title: '读入口', status: 'done' }] }),
    ).toBe(false)
  })

  it('lists the steps with a count, collapses to the current step, and opens the full plan', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    wrap(<PlanProgress plan={running} onOpen={onOpen} />)
    const card = screen.getByRole('region', { name: '计划进度' })
    expect(within(card).getByText('2 / 4')).toBeTruthy()
    expect(within(card).getAllByRole('listitem')).toHaveLength(4)
    expect(within(card).getByText('进行中')).toBeTruthy()
    expect(card.querySelector('svg.lucide-list-todo')).toBeTruthy()
    const rows = within(card).getAllByRole('listitem')
    expect(rows[0]!.querySelector('svg.lucide-circle-check')).toBeTruthy()
    expect(rows[1]!.querySelector('svg.lucide-loader-circle.animate-spin')).toBeTruthy()
    expect(rows[2]!.querySelector('svg.text-faint')).toBeTruthy()
    expect(rows[3]!.querySelector('svg.text-faint')).toBeTruthy()

    await user.click(within(card).getByRole('button', { name: '收起计划步骤' }))
    expect(within(card).queryByRole('listitem')).toBeNull()
    // 收起后标题行显示当前步骤。
    expect(within(card).getByText('改实现')).toBeTruthy()
    await user.click(within(card).getByRole('button', { name: '改实现' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    await user.click(within(card).getByRole('button', { name: '展开计划步骤' }))
    expect(within(card).getAllByRole('listitem')).toHaveLength(4)
  })

  it('follows each item as it starts and finishes, keeping the list order', () => {
    const stages: PlanView['steps'][] = [
      [
        { id: 'a', title: '读入口', status: 'in_progress' },
        { id: 'b', title: '改实现', status: 'pending' },
        { id: 'c', title: '跑测试', status: 'pending' },
      ],
      [
        { id: 'a', title: '读入口', status: 'done' },
        { id: 'b', title: '改实现', status: 'in_progress' },
        { id: 'c', title: '跑测试', status: 'pending' },
      ],
      [
        { id: 'a', title: '读入口', status: 'done' },
        { id: 'b', title: '改实现', status: 'done' },
        { id: 'c', title: '跑测试', status: 'in_progress' },
      ],
    ]
    const statusText: Record<string, string> = {
      pending: '未开始',
      in_progress: '进行中',
      done: '已完成',
      skipped: '已跳过',
    }
    stages.forEach((steps, index) => {
      const view = wrap(<PlanProgress plan={{ ...running, steps }} onOpen={() => {}} />)
      const card = screen.getByRole('region', { name: '计划进度' })
      // 行序就是计划顺序，不会因为进度变化重排。
      const rows = within(card).getAllByRole('listitem')
      rows.forEach((row, rowIndex) => {
        expect(within(row).getByText(steps[rowIndex]!.title)).toBeTruthy()
        expect(row.textContent).toContain(statusText[steps[rowIndex]!.status])
      })
      // 每次只有当前这一项在进行中，不是跳到最后一项。
      expect(rows[index]!.textContent).toContain('进行中')
      expect(rows.filter((row) => row.textContent?.includes('进行中'))).toHaveLength(1)
      expect(within(card).getByText(`${index} / 3`)).toBeTruthy()
      // 收起时标题行跟着当前步骤走。
      fireEvent.click(within(card).getByRole('button', { name: '收起计划步骤' }))
      expect(within(card).getByRole('button', { name: steps[index]!.title })).toBeTruthy()
      view.unmount()
    })
  })

  it('shows a running badge and spinner only while the session is running', () => {
    const view = wrap(<PlanProgress plan={running} onOpen={() => {}} />)
    expect(screen.queryByText('执行中')).toBeNull()
    view.unmount()

    wrap(<PlanProgress plan={running} running onOpen={() => {}} />)
    const card = screen.getByRole('region', { name: '计划进度' })
    expect(within(card).getByText('执行中')).toBeTruthy()
  })

  it('shows paused instead of spinning in_progress when running is false', () => {
    const view = wrap(<PlanProgress plan={running} running={false} onOpen={() => {}} />)
    const card = screen.getByRole('region', { name: '计划进度' })
    expect(within(card).getByText('已暂停')).toBeTruthy()
    expect(within(card).queryByText('进行中')).toBeNull()
    expect(card.querySelector('svg.lucide-loader-circle.animate-spin')).toBeNull()
    expect(card.querySelector('svg.lucide-circle-pause')).toBeTruthy()
    view.unmount()

    wrap(<PlanDetails plan={running} running={false} />)
    const details = screen.getByRole('article', { name: '计划' })
    expect(within(details).getByText('已暂停')).toBeTruthy()
    expect(within(details).queryByText('进行中')).toBeNull()
    expect(details.querySelector('svg.lucide-loader-circle.animate-spin')).toBeNull()
    expect(details.querySelector('svg.lucide-circle-pause')).toBeTruthy()
  })

  it('carries step notes into the progress rows', () => {
    wrap(
      <PlanProgress
        plan={{
          ...running,
          steps: [
            { id: 'a', title: '读入口', status: 'done', note: '换了入口' },
            { id: 'b', title: '改实现', status: 'pending' },
          ],
        }}
        onOpen={() => {}}
      />,
    )
    const card = screen.getByRole('region', { name: '计划进度' })
    expect(within(card).getAllByRole('listitem')).toHaveLength(2)
    expect(within(card).getByText('读入口')).toBeTruthy()
  })

  it('uses the sunk chat-column surface instead of the composer float bar', () => {
    wrap(
      <TaskProgress
        labelKey="taskList.progress.label"
        list={{
          title: '临时清单',
          items: [{ itemId: 'a', title: '读入口', status: 'pending' }],
        }}
        running
      />,
    )
    const card = screen.getByRole('region', { name: '任务进度' })
    expect(card.className).toMatch(/\bbg-sunk\b/)
    expect(card.className).toMatch(/\bshadow-hair\b/)
    expect(card.className).toMatch(/\brounded-card\b/)
    expect(card.querySelector('.rounded-approval')).toBeNull()
    expect(within(card).getByText('执行中')).toBeTruthy()
    expect(card.querySelector('.bg-accent-soft')).toBeNull()
  })

  it('shows the done mark once every item is finished and the session is idle', () => {
    wrap(
      <TaskProgress
        labelKey="taskList.progress.label"
        list={{
          title: '临时清单',
          items: [
            { itemId: 'a', title: '读入口', status: 'done' },
            { itemId: 'b', title: '改实现', status: 'skipped' },
          ],
        }}
      />,
    )
    const card = screen.getByRole('region', { name: '任务进度' })
    const header = card.firstElementChild as HTMLElement
    expect(within(header).getByText('已完成')).toBeTruthy()
    expect(within(header).queryByText('执行中')).toBeNull()
    expect(header.querySelector('svg.lucide-circle-check')).toBeTruthy()
  })

  it('does not show the done mark for an empty list', () => {
    wrap(<TaskProgress labelKey="taskList.progress.label" list={{ title: '空清单', items: [] }} />)
    const card = screen.getByRole('region', { name: '任务进度' })
    const header = card.firstElementChild as HTMLElement
    expect(within(header).getByText('空清单')).toBeTruthy()
    expect(within(header).getByText('0 / 0')).toBeTruthy()
    expect(within(header).queryByText('已完成')).toBeNull()
  })

  it('renders an ad-hoc list without an open action and reads from the list items', async () => {
    const user = userEvent.setup()
    wrap(
      <TaskProgress
        labelKey="taskList.progress.label"
        list={{
          title: '临时清单',
          items: [
            { itemId: 'a', title: '读入口', status: 'done' },
            { itemId: 'b', title: '改实现', status: 'in_progress' },
          ],
        }}
      />,
    )
    const card = screen.getByRole('region', { name: '任务进度' })
    expect(within(card).getByText('临时清单')).toBeTruthy()
    expect(within(card).getByText('1 / 2')).toBeTruthy()
    // 临时列表没有可打开的详情：只有收起按钮。
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    await user.click(within(card).getByRole('button', { name: '收起计划步骤' }))
    expect(within(card).getByText('改实现')).toBeTruthy()
  })

  it('renders list steps in PlanDetails while keeping the approved content', () => {
    wrap(
      <PlanDetails
        plan={{ ...plan, status: 'approved' }}
        steps={[{ itemId: 'read', title: '读入口（改写）', status: 'done' }]}
      />,
    )
    expect(screen.getByText('读入口（改写）')).toBeTruthy()
    expect(screen.queryByText('读 src/a.ts')).toBeNull()
    // 计划正文（风险、验证）仍是批准时的快照。
    expect(screen.getByText('可能漏掉入口')).toBeTruthy()
    expect(screen.getByText('单测通过')).toBeTruthy()
  })

  it('falls back to the next pending step, then to the goal, when collapsed', async () => {
    const user = userEvent.setup()
    const view = wrap(
      <PlanProgress
        plan={{ ...running, steps: [{ id: 'c', title: '跑测试', status: 'pending' }] }}
        onOpen={() => {}}
      />,
    )
    await user.click(screen.getByRole('button', { name: '收起计划步骤' }))
    expect(screen.getByText('跑测试')).toBeTruthy()
    view.unmount()

    wrap(
      <PlanProgress
        plan={{ ...running, steps: [{ id: 'a', title: '读入口', status: 'done' }] }}
        onOpen={() => {}}
      />,
    )
    await user.click(screen.getByRole('button', { name: '收起计划步骤' }))
    expect(screen.getByText('读代码')).toBeTruthy()
  })
})
