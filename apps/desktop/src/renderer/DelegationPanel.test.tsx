// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type DelegationView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { createStore } from 'zustand/vanilla'
import { DelegationPanel, pickDelegationRunId } from './DelegationPanel.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')
const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = { maxStepsPerTurn: 10 }

const completed = (
  patch: Partial<NonNullable<DelegationView['completed']>> = {},
): NonNullable<DelegationView['completed']> => ({
  status: 'completed',
  summary: undefined,
  usage: undefined,
  changeSetId: undefined,
  issues: undefined,
  ...patch,
})

function makeView(completedValue: DelegationView['completed'], task = '检查登录流程'): SessionView {
  return {
    ...createSessionView('s1'),
    runs: {
      c1: {
        runId: 'c1',
        parentRunId: 'r1',
        agent: { id: 'builtin.reviewer', version: 1 },
        model,
        mode: 'unattended',
        limits,
        state: 'idle',
        createdAt: 1,
        turn: undefined,
        usage: { inputTokens: 120, outputTokens: 30 },
      },
    },
    messages: [
      {
        messageId: 'cu1',
        role: 'user',
        runId: 'c1',
        turnId: 'ct1',
        seq: 1,
        ts: 1,
        content: [{ type: 'text', text: '检查登录流程' }],
      },
      {
        messageId: 'ca1',
        role: 'assistant',
        runId: 'c1',
        turnId: 'ct1',
        seq: 2,
        ts: 2,
        content: [{ type: 'text', text: '看完了，未发现问题' }],
        toolCalls: [],
        model,
      },
    ],
    delegations: [
      {
        childRunId: 'c1',
        parentRunId: 'r1',
        agent: { id: 'builtin.reviewer', version: 1 },
        task,
        workspace: 'isolated',
        workspacePath: '/w/child',
        budget: limits,
        turnId: 't1',
        createdAt: 1,
        completed: completedValue,
      },
    ],
  } as unknown as SessionView
}

function setup({
  selectedRunId = 'c1',
  delegationCompleted = completed({
    usage: { inputTokens: 10, outputTokens: 5 },
    changeSetId: 'cs1',
    issues: ['测试失败'],
  }),
  extraDelegations = [] as DelegationView[],
  noView = false,
  noSelectedRun = false,
  task = '检查登录流程',
}: {
  readonly selectedRunId?: string
  readonly delegationCompleted?: DelegationView['completed']
  readonly extraDelegations?: DelegationView[]
  readonly noView?: boolean
  readonly noSelectedRun?: boolean
  readonly task?: string
} = {}) {
  const onOpenPanel = vi.fn()
  const store = createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    awaitingTurn: {},
    approvals: {},
    changes: {},
    changeSets: {},
    projects: [],
    agents: [
      {
        agentId: 'builtin.reviewer',
        name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
        description: {},
        version: 1,
        status: 'published',
        source: 'builtin',
        archived: false,
        hasDraft: false,
        modelMode: 'inherit',
        icon: 'shield',
        color: 'agent-amber',
        updatedAt: 1,
      },
    ],
  })) as unknown as SessionStore
  const sessionView = noView ? undefined : makeView(delegationCompleted, task)
  if (sessionView !== undefined && extraDelegations.length > 0) {
    ;(sessionView as { delegations: readonly DelegationView[] }).delegations = [
      ...sessionView.delegations,
      ...extraDelegations,
    ]
  }
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>
        <DelegationPanel
          sessionId="s1"
          view={sessionView}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={noSelectedRun ? undefined : selectedRunId}
          onOpenPanel={onOpenPanel}
        />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { onOpenPanel, store }
}

afterEach(cleanup)

describe('pickDelegationRunId', () => {
  const base = {
    parentRunId: 'r1',
    agent: { id: 'builtin.reviewer', version: 1 },
    task: 't',
    workspace: 'shared' as const,
    workspacePath: undefined,
    budget: undefined,
    turnId: undefined,
    completed: undefined,
  }

  it('returns undefined without delegations', () => {
    expect(pickDelegationRunId(undefined)).toBeUndefined()
    expect(pickDelegationRunId([])).toBeUndefined()
  })

  it('prefers an explicit still-valid run id', () => {
    const list = [
      { ...base, childRunId: 'a', createdAt: 1 },
      { ...base, childRunId: 'b', createdAt: 2 },
    ]
    expect(pickDelegationRunId(list, 'a')).toBe('a')
  })

  it('prefers a running child, otherwise the latest created', () => {
    const list = [
      {
        ...base,
        childRunId: 'old',
        createdAt: 1,
        completed: {
          status: 'completed' as const,
          summary: undefined,
          usage: undefined,
          changeSetId: undefined,
          issues: undefined,
        },
      },
      { ...base, childRunId: 'live', createdAt: 2, completed: undefined },
      {
        ...base,
        childRunId: 'newer-done',
        createdAt: 3,
        completed: {
          status: 'completed' as const,
          summary: undefined,
          usage: undefined,
          changeSetId: undefined,
          issues: undefined,
        },
      },
    ]
    expect(pickDelegationRunId(list)).toBe('live')
    expect(pickDelegationRunId(list.filter((item) => item.childRunId !== 'live'))).toBe(
      'newer-done',
    )
  })
})

describe('DelegationPanel', () => {
  it('switches between multiple delegated runs', async () => {
    const view = makeView(completed())
    const first = view.delegations[0]!
    const { onOpenPanel } = setup({
      extraDelegations: [{ ...first, childRunId: 'c2', task: '第二个任务', createdAt: 2 }],
    })
    const group = screen.getByRole('group', { name: '切换子 Agent' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(buttons[1]!)
    expect(onOpenPanel).toHaveBeenCalledWith('delegation', { runId: 'c2' })
  })

  it('uses the localized default name for a builtin.coder child run', () => {
    const view = makeView(completed())
    const first = view.delegations[0]!
    setup({
      extraDelegations: [
        { ...first, childRunId: 'c2', agent: { id: 'builtin.coder', version: 1 }, createdAt: 2 },
      ],
    })
    const group = screen.getByRole('group', { name: '切换子 Agent' })
    expect(within(group).getAllByRole('button')[1]!.textContent).toBe('编程助手')
  })

  it('renders the empty state while the session view is still loading', () => {
    setup({ noView: true, noSelectedRun: true })
    expect(screen.getByText('还没有选择子 Agent。')).toBeTruthy()
  })

  it('shows the agent header and child-run chat instead of a run tree', async () => {
    const { onOpenPanel } = setup()
    const region = screen.getByRole('region', { name: '子 Agent' })
    expect(region.textContent).toContain('代码审查员')
    expect(region.textContent).toContain('检查登录流程')
    expect(region.textContent).toContain('完成')
    expect(region.textContent).toContain('已用 15')
    expect(region.textContent).toContain('测试失败')
    const chat = within(region).getByRole('list', { name: '消息' })
    expect(chat.textContent).toContain('看完了，未发现问题')
    expect(chat.textContent).toContain('检查登录流程')
    expect(screen.queryByRole('list', { name: '运行树' })).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: '打开改动集审阅' }))
    expect(onOpenPanel).toHaveBeenCalledWith('diff', { changeSetId: 'cs1' })
  })

  it('shows an empty state without a selected run or delegation', () => {
    setup({ selectedRunId: 'missing' })
    expect(screen.getByText('还没有选择子 Agent。')).toBeTruthy()
    expect(screen.getByText(/委派子任务后/)).toBeTruthy()
  })

  it('opens the change set review from the header', async () => {
    const user = userEvent.setup()
    const { onOpenPanel } = setup()
    await user.click(screen.getByRole('button', { name: '打开改动集审阅' }))
    expect(onOpenPanel).toHaveBeenCalledWith('diff', { changeSetId: 'cs1' })
  })

  it('does not render the parent session plan card in the child panel', () => {
    const onOpenPanel = vi.fn()
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's1',
      awaitingTurn: {},
      approvals: {},
      changes: {},
      changeSets: {},
      projects: [],
      agents: [
        {
          agentId: 'builtin.reviewer',
          name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
          description: {},
          version: 1,
          status: 'published',
          source: 'builtin',
          archived: false,
          hasDraft: false,
          modelMode: 'inherit',
          icon: 'shield',
          color: 'agent-amber',
          updatedAt: 1,
        },
      ],
    })) as unknown as SessionStore
    const sessionView = {
      ...makeView(
        completed({
          usage: { inputTokens: 10, outputTokens: 5 },
        }),
      ),
      plans: [
        {
          planId: 'pl-parent',
          turnId: 't1',
          runId: 'r1',
          status: 'approved',
          seq: 10,
          content: {
            goal: 'M10-01 记忆补全第一阶段',
            markdown: '## M10 实施计划',
            files: [],
            steps: [],
            risks: '',
            verification: '',
          },
          steps: [],
        },
      ],
    } as unknown as SessionView
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <DelegationPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId="c1"
            onOpenPanel={onOpenPanel}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const region = screen.getByRole('region', { name: '子 Agent' })
    expect(within(region).queryByText('计划')).toBeNull()
    expect(within(region).queryByText('M10-01 记忆补全第一阶段')).toBeNull()
  })

  it('长任务默认折叠，可展开和收起', async () => {
    setup({ task: '这是一段很长的子任务说明，'.repeat(30) })
    const region = screen.getByRole('region', { name: '子 Agent' })
    const content = [...region.querySelectorAll<HTMLElement>('[data-collapsible-content]')].find(
      (node) => node.getAttribute('data-collapsed') === 'true',
    )
    expect(content).toBeDefined()
    expect(content?.className).toContain('line-clamp-[8]')

    const expand = within(region).getByRole('button', { name: '展开' })
    expect(expand.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(expand)
    expect(content?.getAttribute('data-collapsed')).toBe('false')
    expect(content?.className ?? '').not.toContain('line-clamp-[8]')
    const collapse = within(region).getByRole('button', { name: '收起' })
    expect(collapse.getAttribute('aria-expanded')).toBe('true')

    await userEvent.click(collapse)
    expect(content?.getAttribute('data-collapsed')).toBe('true')
  })

  it('短任务不显示展开按钮', () => {
    setup({})
    const region = screen.getByRole('region', { name: '子 Agent' })
    expect(within(region).queryByRole('button', { name: '展开' })).toBeNull()
  })
})
