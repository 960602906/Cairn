// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSessionView,
  type DelegationView,
  type PlanView,
  type SessionView,
} from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { ChangeSetSummary } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionPanelContent } from './SessionPanels.js'
import {
  SESSION_PANELS,
  SessionSidePanel,
  type SessionPanel,
  type SessionPanelTarget,
  type SessionPanelView,
} from './SessionSidePanel.js'
import type { StructuredPayload } from './StructuredReviewResult.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const plan: PlanView = {
  planId: 'pl1',
  content: {
    goal: '修复登录',
    files: ['src/login.ts'],
    steps: [{ id: 'read', title: '查看登录流程' }],
    risks: '',
    verification: '测试通过',
    markdown: '# 修复登录\n\n查看登录流程',
  },
  steps: [{ id: 'read', title: '查看登录流程', status: 'pending' }],
  status: 'proposed',
  seq: 4,
  runId: 'r1',
  turnId: 't1',
}

const view = {
  ...createSessionView('s1'),
  plans: [plan],
  brief: { content: '目标：修复登录', editedBy: 'user' as const },
}

const changes = [
  {
    changeId: 'c1',
    path: 'src/login.ts',
    kind: 'modify' as const,
    status: 'pending' as const,
    turnId: 't1',
    hunks: [],
    added: 2,
    removed: 1,
    createdAt: 1,
  },
]

const delegation: DelegationView = {
  childRunId: 'child1',
  parentRunId: 'r1',
  agent: { id: 'builtin.coder', version: 2 },
  task: '补全登录测试',
  workspace: 'isolated',
  workspacePath: '/tmp/ws',
  turnId: 't1',
  createdAt: 1,
  completed: {
    status: 'completed',
    summary: '完成',
    usage: undefined,
    changeSetId: 'cs1',
    issues: undefined,
  },
}

function Harness({
  open: initialOpen = true,
  selectedChangeSetId: initialChangeSetId,
  initialPanel = 'diff',
  initialTabs = ['diff', 'brief', 'progress'],
  showPlan = true,
  delegations = [],
  selectedRunId,
  fileModes,
  onFileModeChange,
  onOpenPanel: onOpenPanelSpy,
  onClose,
  structuredPayload,
}: {
  readonly open?: boolean
  readonly selectedChangeSetId?: string | undefined
  readonly initialPanel?: SessionPanelView
  readonly initialTabs?: readonly SessionPanel[]
  readonly showPlan?: boolean
  readonly delegations?: readonly DelegationView[]
  readonly selectedRunId?: string | undefined
  readonly fileModes?: Readonly<Record<string, 'preview' | 'changes'>>
  readonly onFileModeChange?: ((path: string, mode: 'preview' | 'changes') => void) | undefined
  readonly onOpenPanel?: ((panel: SessionPanel, target?: SessionPanelTarget) => void) | undefined
  readonly onClose?: (() => void) | undefined
  readonly structuredPayload?: StructuredPayload | undefined
}) {
  const [open, setOpen] = useState(initialOpen)
  const [panel, setPanel] = useState<SessionPanelView>(initialPanel)
  const [tabs, setTabs] = useState<readonly SessionPanel[]>(initialTabs)
  const [selectedChangeSetId, setSelectedChangeSetId] = useState(initialChangeSetId)
  const openPanel = (next: SessionPanel, target?: SessionPanelTarget) => {
    onOpenPanelSpy?.(next, target)
    setTabs((current) => (current.includes(next) ? current : [...current, next]))
    setPanel(next)
  }
  return (
    <SessionSidePanel
      sessionId="s1"
      view={showPlan ? { ...view, delegations } : { ...view, plans: [], delegations }}
      status="idle"
      panel={panel}
      selectedPlanId={plan.planId}
      selectedChangeSetId={selectedChangeSetId}
      selectedRunId={selectedRunId}
      structuredPayload={structuredPayload}
      {...(fileModes === undefined ? {} : { fileModes })}
      {...(onFileModeChange === undefined ? {} : { onFileModeChange })}
      onSelectChangeSet={setSelectedChangeSetId}
      onOpenPanel={openPanel}
      onActivateTab={setPanel}
      onHome={() => setPanel('home')}
      tabs={tabs}
      onCloseTab={(id) => {
        const remaining = tabs.filter((item) => item !== id)
        setTabs(remaining)
        if (panel === id) setPanel(remaining.at(-1) ?? 'home')
      }}
      open={open}
      {...(onClose === undefined
        ? {}
        : {
            onClose: () => {
              setOpen(false)
              onClose()
            },
          })}
    />
  )
}

const changeSetSummary: ChangeSetSummary = {
  changeSetId: 'cs1',
  runId: 'child1',
  parentRunId: 'r1',
  status: 'pending' as const,
  createdAt: 10,
  baseCreatedAt: 5,
  files: 1,
  conflicts: 0,
  added: 2,
  removed: 1,
}

const changeSetDetail = {
  changeSetId: 'cs1',
  sessionId: 's1',
  runId: 'child1',
  parentRunId: 'r1',
  baseCommit: 'a'.repeat(40),
  baseCreatedAt: 5,
  status: 'pending' as const,
  createdAt: 10,
  conflicts: 0,
  files: [
    {
      path: 'src/a.ts',
      status: 'pending' as const,
      kind: 'modified' as const,
      added: 2,
      removed: 1,
      binary: false,
      large: false,
    },
  ],
}

const wrap = (
  ui: ReactNode,
  {
    changeSets = [],
    details = {},
    loading = false,
    missingChangeSets = false,
    messages,
    listMessages,
  }: {
    readonly changeSets?: readonly (typeof changeSetSummary)[]
    readonly details?: Readonly<Record<string, typeof changeSetDetail>>
    readonly loading?: boolean
    readonly missingChangeSets?: boolean
    readonly messages?: Readonly<
      Record<string, { readonly inbox: readonly unknown[]; readonly sent: readonly unknown[] }>
    >
    readonly listMessages?: (sessionId: string) => Promise<unknown>
  } = {},
) => {
  const store = createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    awaitingTurn: {},
    views: { s1: view },
    changes: { s1: changes },
    ...(missingChangeSets ? {} : { changeSets: { s1: changeSets } }),
    changeSetsLoading: { s1: loading },
    changeSetDetails: details,
    changeSetLoading: {},
    changeSetErrors: {},
    ...(messages === undefined ? {} : { messages }),
    ...(listMessages === undefined ? {} : { listMessages }),
    refreshCommands: vi.fn(async () => undefined),
    loadChangeSet: vi.fn(async () => changeSetDetail),
    applyChangeSet: vi.fn(async () => changeSetDetail),
    rejectChangeSet: vi.fn(async () => changeSetDetail),
    resolveChangeSetConflict: vi.fn(async () => changeSetDetail),
    restoreCheckpoint: vi.fn(async () => ({ checkpointId: 'c', files: [] })),
    approvePlan: vi.fn(),
    replan: vi.fn(),
    abandonPlan: vi.fn(),
    updateBrief: vi.fn(async () => true),
    changeContent: vi.fn(async () => ({
      before: { kind: 'text', text: 'old\n' },
      after: { kind: 'text', text: 'new\n' },
    })),
    ensureChangeSetLoaded: vi.fn(async () => undefined),
    listMemories: vi.fn(async () => []),
    updateMemory: vi.fn(async () => true),
    deleteMemory: vi.fn(async () => true),
    inspectRun: vi.fn(async () => undefined),
    inspections: {},
    agents: [],
  })) as unknown as SessionStore
  return render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )
}

afterEach(cleanup)

describe('SessionSidePanel', () => {
  it('is a modal dialog in overlay mode with a Tab loop', async () => {
    const user = userEvent.setup()
    wrap(<Harness onClose={vi.fn()} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(panel.getAttribute('aria-modal')).toBe('true')

    const focusable = [
      ...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((element) => element.tabIndex >= 0 && element.getAttribute('aria-hidden') !== 'true')
    focusable[0]?.focus()
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(focusable.at(-1))
    await user.tab()
    expect(document.activeElement).toBe(focusable[0])
  })

  it('supports Tab in both directions from the middle of the focus loop', async () => {
    const user = userEvent.setup()
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    const focusable = [
      ...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((element) => element.tabIndex >= 0 && element.getAttribute('aria-hidden') !== 'true')

    focusable[1]?.focus()
    await user.tab()
    expect(document.activeElement).toBe(focusable[2])
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(focusable[1])

    fireEvent.keyDown(panel, { key: 'a' })
    expect(document.activeElement).toBe(focusable[1])
  })

  it('returns focus to the trigger after closing the overlay', async () => {
    const user = userEvent.setup()
    function FocusHarness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            打开面板
          </button>
          <SessionSidePanel
            sessionId="s1"
            view={view}
            status="idle"
            panel="diff"
            selectedPlanId={plan.planId}
            onOpenPanel={() => {}}
            onActivateTab={() => {}}
            onHome={() => {}}
            tabs={SESSION_PANELS}
            onCloseTab={() => {}}
            open={open}
            onClose={() => setOpen(false)}
          />
        </>
      )
    }
    wrap(<FocusHarness />)
    const trigger = screen.getByRole('button', { name: '打开面板' })
    await user.click(trigger)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '关闭会话信息' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '会话信息' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })

  it('switches between diff, session brief, and the full plan', async () => {
    const user = userEvent.setup()
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })

    expect(within(panel).getByRole('region', { name: '本会话的改动' })).toBeTruthy()
    await user.click(within(panel).getByRole('tab', { name: '会话要点' }))
    expect(within(panel).getByText('目标：修复登录')).toBeTruthy()

    await user.click(within(panel).getByRole('tab', { name: '进度' }))
    expect(within(panel).getByText('修复登录')).toBeTruthy()
    expect(within(panel).getByText('未开始')).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: '批准执行' })).toBeNull()
  })

  it('plan side panel follows replan and does not show running for stale rejected drafts', () => {
    const rejected: PlanView = {
      ...plan,
      status: 'rejected',
      feedback: '跨平台也要考虑进去哦。',
    }
    const pending: PlanView = {
      ...plan,
      planId: 'pl2',
      content: { ...plan.content, goal: '内嵌终端面板（跨平台）' },
      steps: [{ id: 'read', title: '定义终端协议', status: 'pending' }],
      status: 'proposed',
      seq: 6,
      turnId: 't2',
    }
    const replannedView = { ...view, plans: [rejected, pending] }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionPanelContent
          panel="progress"
          sessionId="s1"
          view={replannedView}
          status="running"
          active
          selectedPlanId="pl1"
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={() => {}}
        />
      </I18nextProvider>,
    )
    const details = screen.getByRole('article', { name: '计划' })
    expect(within(details).getByText('内嵌终端面板（跨平台）')).toBeTruthy()
    expect(within(details).getByText('定义终端协议')).toBeTruthy()
    expect(within(details).queryByText('执行中')).toBeNull()
  })

  it('moves between tabs with arrow keys, Home, and End', async () => {
    const user = userEvent.setup()
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    within(panel).getByRole('tab', { name: '改动' }).focus()

    await user.keyboard('{ArrowRight}')
    const brief = within(panel).getByRole('tab', { name: '会话要点' })
    expect(document.activeElement).toBe(brief)
    expect(brief.getAttribute('aria-selected')).toBe('true')

    await user.keyboard('{End}')
    const planTab = within(panel).getByRole('tab', { name: '进度' })
    expect(document.activeElement).toBe(planTab)
    expect(planTab.getAttribute('aria-selected')).toBe('true')

    await user.keyboard('{ArrowRight}')
    const homeTab = within(panel).getByRole('tab', { name: '首页' })
    expect(document.activeElement).toBe(homeTab)
    expect(homeTab.getAttribute('aria-selected')).toBe('true')

    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(planTab)
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(homeTab)
  })

  it('keeps the home tab outside the horizontal tab scroller', () => {
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    const home = within(panel).getByRole('tab', { name: '首页' })
    const scroller = panel.querySelector('[data-session-tabs-scroll]')
    expect(scroller).toBeTruthy()
    // 首页按钮固定在标签栏最左边，不随其余标签横向滚动。
    expect(scroller?.contains(home)).toBe(false)
    expect(scroller?.querySelector('[role="tab"]')).toBeTruthy()
  })

  it('keeps only the current tab and its close button in the Tab order', () => {
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByRole('tab', { name: '改动' }).getAttribute('tabindex')).toBe('0')
    expect(within(panel).getByRole('button', { name: '关闭改动' }).getAttribute('tabindex')).toBe(
      '0',
    )
    expect(within(panel).getByRole('tab', { name: '会话要点' }).getAttribute('tabindex')).toBe('-1')
    expect(
      within(panel).getByRole('button', { name: '关闭会话要点' }).getAttribute('tabindex'),
    ).toBe('-1')
    expect(within(panel).getByRole('tab', { name: '首页' }).getAttribute('tabindex')).toBe('-1')
  })

  it('moves focus to the newly selected tab after closing the current one', async () => {
    const user = userEvent.setup()
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '关闭改动' }))
    const next = within(panel).getByRole('tab', { name: '进度' })
    await waitFor(() => expect(document.activeElement).toBe(next))
    expect(next.getAttribute('aria-selected')).toBe('true')
  })

  it('returns focus to Home after closing the last tab', async () => {
    const user = userEvent.setup()
    wrap(<Harness initialTabs={['diff']} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '关闭改动' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(within(panel).getByRole('tab', { name: '首页' })),
    )
  })

  it('keeps focus on the current tab when closing another tab', async () => {
    const user = userEvent.setup()
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '关闭会话要点' }))
    expect(within(panel).queryByRole('tab', { name: '会话要点' })).toBeNull()
    await waitFor(() =>
      expect(document.activeElement).toBe(within(panel).getByRole('tab', { name: '改动' })),
    )
  })

  it('starts on the home cards and returns to them from the fixed home tab', async () => {
    const user = userEvent.setup()
    wrap(<Harness initialPanel="home" />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(within(panel).getByRole('button', { name: '打开文件树' })).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: '打开检查' })).toBeNull()
    // 对话里点开的内容不占首页。
    expect(within(panel).queryByRole('button', { name: '打开改动' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '打开概要' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '打开计划' })).toBeNull()

    await user.click(within(panel).getByRole('tab', { name: '首页' }))
    expect(within(panel).getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(within(panel).getByRole('button', { name: '打开文件树' })).toBeTruthy()
  })

  it('only offers files in the add menu', async () => {
    const user = userEvent.setup()
    wrap(<Harness initialPanel="home" initialTabs={[]} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(await screen.findByRole('menuitem', { name: '文件' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '检查' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '活动' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '改动' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '概要' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: '进度' })).toBeTruthy()
  })

  it('animates the width, opacity, and slide while open', () => {
    wrap(<Harness />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(panel.className).toContain('transition-[width,transform,opacity]')
    expect(panel.className).toContain('duration-200')
    expect(panel.style.width).toBe('420px')
    expect(panel.className).toContain('translate-x-0')
    expect(panel.className).toContain('opacity-100')
    expect(panel.getAttribute('aria-hidden')).toBe('false')
  })

  it('lists change sets and opens the review, then returns to the list (M4-10)', async () => {
    const user = userEvent.setup()
    wrap(<Harness delegations={[delegation]} />, {
      changeSets: [changeSetSummary],
      details: { cs1: changeSetDetail },
    })
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    const list = within(panel).getByRole('list', { name: '改动集列表' })
    expect(within(list).getByText('1 个文件')).toBeTruthy()
    expect(within(list).getByText('补全登录测试')).toBeTruthy()
    await user.click(within(list).getByRole('button', { name: /补全登录测试/ }))
    expect(within(panel).getByRole('region', { name: '改动集审阅' })).toBeTruthy()
    expect(within(panel).getByText('补全登录测试')).toBeTruthy()
    expect(within(panel).getByTitle('src/a.ts')).toBeTruthy()
    expect(within(panel).getByText('a.ts')).toBeTruthy()
    await user.click(within(panel).getByRole('button', { name: '返回改动集列表' }))
    expect(within(panel).getByRole('list', { name: '改动集列表' })).toBeTruthy()
  })

  it('shows loading and empty change set states', async () => {
    const user = userEvent.setup()
    wrap(<Harness />, { loading: true })
    let panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('radio', { name: '改动集' }))
    expect(within(panel).getByRole('status').textContent).toContain('正在读取改动集')
    cleanup()

    wrap(<Harness />)
    panel = screen.getByRole('dialog', { name: '会话信息' })
    // 没有改动集时不显示「改动集 / 文件改动」切换，直接是文件改动。
    expect(within(panel).queryByRole('radio', { name: '改动集' })).toBeNull()
    expect(within(panel).getByRole('region', { name: '本会话的改动' })).toBeTruthy()
  })

  it('renders applied, rejected, and conflicting change set summaries', () => {
    wrap(<Harness />, {
      changeSets: [
        {
          ...changeSetSummary,
          changeSetId: 'cs-applied',
          status: 'applied' as const,
          conflicts: 2,
        },
        { ...changeSetSummary, changeSetId: 'cs-rejected', status: 'rejected' as const },
        changeSetSummary,
      ],
    })
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    const list = within(panel).getByRole('list', { name: '改动集列表' })
    expect(within(list).getByText('已合并')).toBeTruthy()
    expect(within(list).getByText('已拒绝')).toBeTruthy()
    expect(within(list).getByText('待审阅')).toBeTruthy()
    expect(within(list).getByText('2 个冲突')).toBeTruthy()
  })

  it('ignores delegations without a change set and tolerates a missing change-set map', () => {
    wrap(
      <Harness
        delegations={[
          { ...delegation, completed: undefined },
          { ...delegation, completed: { ...delegation.completed!, changeSetId: undefined } },
        ]}
      />,
      { missingChangeSets: true },
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    // 没有改动集时不显示「改动集 / 文件改动」切换，直接是文件改动。
    expect(within(panel).queryByRole('radio', { name: '改动集' })).toBeNull()
    expect(within(panel).getByRole('region', { name: '本会话的改动' })).toBeTruthy()
  })

  it('renders the empty change-set list without a session view', () => {
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={undefined}
        status="idle"
        panel="diff"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={SESSION_PANELS}
        onCloseTab={() => {}}
      />,
      { missingChangeSets: true },
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    // 没有改动集时不显示「改动集 / 文件改动」切换，直接是文件改动。
    expect(within(panel).queryByRole('radio', { name: '改动集' })).toBeNull()
    expect(within(panel).getByRole('region', { name: '本会话的改动' })).toBeTruthy()
  })

  it('opens a change set selected outside the list with its delegation', () => {
    wrap(<Harness selectedChangeSetId="cs1" delegations={[delegation]} />, {
      details: { cs1: changeSetDetail },
    })
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByRole('region', { name: '改动集审阅' })).toBeTruthy()
    expect(within(panel).getByText('补全登录测试')).toBeTruthy()
  })

  it('closes the panel and renders an empty plan state', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    wrap(<Harness showPlan={false} onClose={onClose} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('tab', { name: '进度' }))
    expect(within(panel).getByText('还没有目标、计划或任务。')).toBeTruthy()
    await user.click(within(panel).getByRole('button', { name: '关闭会话信息' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('renders an empty progress panel when view is undefined', () => {
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={undefined}
        status="idle"
        panel="progress"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={['progress']}
        onCloseTab={() => {}}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByText('还没有目标、计划或任务。')).toBeTruthy()
  })

  it('shows only the open tabs, closes one, and reopens another from the add menu', async () => {
    const user = userEvent.setup()
    const onCloseTab = vi.fn()
    const onOpenPanel = vi.fn()
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={view}
        status="idle"
        panel="diff"
        selectedPlanId={undefined}
        onOpenPanel={onOpenPanel}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={['diff', 'progress']}
        onCloseTab={onCloseTab}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getAllByRole('tab')).toHaveLength(3)
    expect(within(panel).queryByRole('tab', { name: '检查器' })).toBeNull()
    await user.click(within(panel).getByRole('button', { name: '关闭进度' }))
    expect(onCloseTab).toHaveBeenCalledWith('progress')

    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    await user.click(await screen.findByRole('menuitem', { name: '文件' }))
    expect(onOpenPanel).toHaveBeenCalledWith('files')
  })

  it('closes a tab with the middle mouse button without switching to it', () => {
    const onCloseTab = vi.fn()
    const onActivateTab = vi.fn()
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={view}
        status="idle"
        panel="diff"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={onActivateTab}
        onHome={() => {}}
        tabs={['diff', 'progress']}
        onCloseTab={onCloseTab}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    const tab = within(panel).getByRole('tab', { name: '进度' })
    // 中键按下不触发自动滚动。
    expect(fireEvent.mouseDown(tab, { button: 1 })).toBe(false)
    fireEvent(tab, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expect(onCloseTab).toHaveBeenCalledWith('progress')
    expect(onActivateTab).not.toHaveBeenCalled()
    // 左键的 auxclick 不关闭。
    fireEvent(tab, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 0 }))
    expect(onCloseTab).toHaveBeenCalledTimes(1)
  })

  it('keeps focus outside the panel when a background tab is closed with the middle button', () => {
    wrap(
      <>
        <button type="button">面板外</button>
        <Harness />
      </>,
    )
    const outside = screen.getByRole('button', { name: '面板外' })
    outside.focus()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    const tab = within(panel).getByRole('tab', { name: '进度' })
    fireEvent(tab, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expect(screen.queryByRole('tab', { name: '进度' })).toBeNull()
    expect(document.activeElement).toBe(outside)
  })

  it('focuses the opened tab after choosing a home card', async () => {
    const user = userEvent.setup()
    wrap(<Harness initialPanel="home" />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开文件树' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(within(panel).getByRole('tab', { name: '文件树' })),
    )
  })

  it('closes the floating panel with Escape, but not while editing text', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    wrap(<Harness initialPanel="brief" onClose={onClose} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '编辑' }))
    const editor = within(panel).getByRole('textbox', { name: '编辑' })
    // 文本域自己用 Esc 退出编辑，浮层不跟着关。
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(within(panel).queryByRole('textbox')).toBeNull()

    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('disables the add button when every tab is open', () => {
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={view}
        status="idle"
        panel="diff"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={SESSION_PANELS}
        onCloseTab={() => {}}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getAllByRole('tab')).toHaveLength(SESSION_PANELS.length + 1)
    expect(
      within(panel).getByRole('button', { name: '打开其他面板' }).getAttribute('disabled'),
    ).not.toBeNull()
  })

  it('supports the bottom placement', () => {
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={undefined}
        status="idle"
        panel="diff"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={SESSION_PANELS}
        onCloseTab={() => {}}
        placement="bottom"
        docked
      />,
    )
    const panel = screen.getByRole('complementary', { name: '会话信息' })
    expect(panel.className).toContain('w-full')
    expect(panel.className).toContain('border-t-hairline')
    expect(within(panel).getByRole('region', { name: '本会话的改动' })).toBeTruthy()
  })

  it('expands the Git panel and restores the width', async () => {
    const user = userEvent.setup()
    const gitView = {
      ...createSessionView('s1'),
      info: {
        projectId: 'p1',
        projectPath: '/work',
        workspacePath: '/work',
        title: 'Session',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={gitView}
        status="idle"
        panel="git"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={['git']}
        onCloseTab={() => {}}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '拉宽面板' }))
    expect(panel.style.width).toBe('720px')
    await user.click(within(panel).getByRole('button', { name: '还原宽度' }))
    expect(panel.style.width).not.toBe('720px')
  })

  it('opens a change set without a back callback', () => {
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={view}
        status="idle"
        panel="diff"
        selectedPlanId={undefined}
        selectedChangeSetId="cs1"
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={SESSION_PANELS}
        onCloseTab={() => {}}
      />,
      { details: { cs1: changeSetDetail } },
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByRole('region', { name: '改动集审阅' })).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: '返回改动集列表' })).toBeNull()
  })

  it('registers the sub-agent panel without offering it in the add menu', async () => {
    const user = userEvent.setup()
    expect(SESSION_PANELS).toContain('delegation')
    wrap(<Harness initialPanel="home" initialTabs={[]} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(await screen.findByRole('menuitem', { name: '文件' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '委派' })).toBeNull()
  })

  it('registers the structured result panel without offering it in the add menu', async () => {
    const user = userEvent.setup()
    expect(SESSION_PANELS).toContain('result')
    wrap(<Harness initialPanel="home" initialTabs={[]} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(await screen.findByRole('menuitem', { name: '文件' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '详情' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '结果详情' })).toBeNull()
  })

  it('结果面板展示结构化详情；未知面板 id 不渲染', () => {
    wrap(
      <Harness
        initialPanel="result"
        initialTabs={['result']}
        structuredPayload={{
          kind: 'review',
          review: {
            verdict: 'revise',
            summary: '侧栏审查摘要',
            findings: [{ severity: 'high', message: '侧栏问题' }],
          },
        }}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByTestId('structured-result-panel').textContent).toContain(
      '侧栏审查摘要',
    )
    expect(within(panel).getByTestId('structured-result-panel').textContent).toContain('侧栏问题')

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SessionPanelContent
          panel={'nope' as SessionPanel}
          sessionId="s1"
          view={view}
          status="idle"
          active
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={() => undefined}
        />
      </I18nextProvider>,
    )
    expect(container.innerHTML).toBe('')
  })

  it('offers the memory panel in the add menu and shows its empty state (M7-04)', async () => {
    const user = userEvent.setup()
    expect(SESSION_PANELS).toContain('memory')
    wrap(<Harness initialPanel="home" initialTabs={[]} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(await screen.findByRole('menuitem', { name: '记忆' })).toBeTruthy()
  })

  it('renders the memory panel for the current session', async () => {
    wrap(<Harness initialPanel="memory" initialTabs={['memory']} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(await within(panel).findByText('还没有记忆')).toBeTruthy()
  })

  it('offers the messages panel, loads the inbox and shows the unread badge (ADR-0067)', async () => {
    const user = userEvent.setup()
    expect(SESSION_PANELS).toContain('messages')
    const listMessages = vi.fn(async () => ({ inbox: [], sent: [] }))
    wrap(<Harness initialPanel="home" initialTabs={[]} />, {
      listMessages,
      messages: {
        s1: {
          inbox: [
            {
              messageId: 'msg-1',
              fromSessionId: 's2',
              toSessionId: 's1',
              kind: 'request',
              title: '帮我修一下',
              content: '请修复 src/a.ts',
              status: 'unread',
              createdAt: 1,
            },
          ],
          sent: [],
        },
      },
    })
    expect(listMessages).toHaveBeenCalledWith('s1')
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    await user.click(await screen.findByRole('menuitem', { name: '消息' }))
    const tab = within(panel).getByRole('tab', { name: '跨会话消息' })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(tab.querySelector('[data-unread-count="1"]')).toBeTruthy()
    expect(await within(panel).findByText('帮我修一下')).toBeTruthy()
    expect(within(panel).getByText('请修复 src/a.ts')).toBeTruthy()
  })

  it('registers the unified progress panel in the add menu', async () => {
    const user = userEvent.setup()
    expect(SESSION_PANELS).toContain('progress')
    expect(SESSION_PANELS).not.toContain('plan')
    expect(SESSION_PANELS).not.toContain('goal')
    wrap(<Harness initialPanel="home" initialTabs={[]} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(await screen.findByRole('menuitem', { name: '进度' })).toBeTruthy()
  })

  it('renders the progress panel empty state when view has no goal, plan, or task list', () => {
    wrap(
      <SessionSidePanel
        sessionId="s1"
        view={createSessionView('s1')}
        status="idle"
        panel="progress"
        selectedPlanId={undefined}
        onOpenPanel={() => {}}
        onActivateTab={() => {}}
        onHome={() => {}}
        tabs={['progress']}
        onCloseTab={() => {}}
      />,
    )
    expect(screen.getByText('还没有目标、计划或任务。')).toBeTruthy()
  })

  it('renders plan and standalone task list in progress panel without duplicating plan-bound list', () => {
    const mixedView: SessionView = {
      ...view,
      plans: [plan],
      taskLists: [
        {
          listId: 'tl-plan',
          title: plan.content.goal,
          source: 'plan',
          planId: plan.planId,
          items: [{ itemId: 's1', title: '只属于计划的步骤', status: 'in_progress' }],
          closed: false,
          seq: 7,
          runId: 'r1',
        },
        {
          listId: 'tl-standalone',
          title: '独立收尾清单',
          source: 'ad_hoc',
          items: [{ itemId: 't1', title: '跑完端到端回归', status: 'pending' }],
          closed: false,
          seq: 8,
          runId: 'r1',
        },
      ],
    }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionPanelContent
          panel="progress"
          sessionId="s1"
          view={mixedView}
          status="running"
          active
          selectedPlanId={plan.planId}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={() => {}}
        />
      </I18nextProvider>,
    )
    const region = screen.getByLabelText('进度')
    expect(within(region).getAllByText('只属于计划的步骤')).toHaveLength(1)
    expect(within(region).getByText('独立收尾清单')).toBeTruthy()
    expect(within(region).getByText('跑完端到端回归')).toBeTruthy()
  })

  it('renders the sub-agent panel for the selected run', () => {
    wrap(
      <Harness
        initialPanel="delegation"
        initialTabs={['delegation']}
        delegations={[delegation]}
        selectedRunId={delegation.childRunId}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByRole('region', { name: '委派' }).textContent).toContain(
      '补全登录测试',
    )
  })

  it('threads the explicit file view into the file tab', async () => {
    const user = userEvent.setup()
    const onFileModeChange = vi.fn()
    wrap(
      <Harness
        initialPanel="file:src/login.ts"
        initialTabs={[]}
        fileModes={{ 'src/login.ts': 'changes' }}
        onFileModeChange={onFileModeChange}
      />,
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    // 显式选择「改动」时直接显示本会话的改动，不读源码。
    const region = within(panel).getByRole('region', { name: '文件改动：src/login.ts' })
    await waitFor(() => expect(region.textContent).toContain('new'))
    await user.click(within(panel).getByRole('radio', { name: '预览' }))
    expect(onFileModeChange).toHaveBeenCalledWith('src/login.ts', 'preview')
  })

  it('opens the change set review from a file tab', async () => {
    const user = userEvent.setup()
    const onOpenPanel = vi.fn()
    wrap(
      <Harness
        initialPanel="file:src/a.ts"
        initialTabs={[]}
        fileModes={{ 'src/a.ts': 'changes' }}
        onOpenPanel={onOpenPanel}
      />,
      { changeSets: [changeSetSummary], details: { cs1: changeSetDetail } },
    )
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(await within(panel).findByRole('button', { name: '在改动集审阅中查看' }))
    expect(onOpenPanel).toHaveBeenCalledWith('diff', { changeSetId: 'cs1' })
  })

  it('routes @artifacts virtual path tabs to the artifact viewer (ADR-0059)', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'artifact.read') {
        return {
          ok: true,
          result: {
            content: {
              kind: 'text',
              text: '# 快照',
              size: 5,
              truncated: false,
              mimeType: 'text/markdown',
            },
          },
        }
      }
      return { ok: true, result: undefined }
    })
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request,
      on: () => () => undefined,
    }
    try {
      wrap(<Harness initialPanel="file:@artifacts/plan.md" initialTabs={[]} />)
      const panel = screen.getByRole('dialog', { name: '会话信息' })
      expect(await within(panel).findByText('快照')).toBeTruthy()
      expect(request).toHaveBeenCalledWith(
        'artifact.read',
        { sessionId: 's1', path: 'plan.md' },
        undefined,
      )
    } finally {
      delete (window as { cairn?: unknown }).cairn
    }
  })

  it('collapses to zero width and removes itself from the accessible tree', () => {
    wrap(<Harness open={false} />)
    const panel = screen.getByRole('dialog', { hidden: true })
    expect(panel.style.width).toBe('0px')
    expect(panel.className).toContain('opacity-0')
    expect(panel.className).toContain('pointer-events-none')
    expect(panel.className).toContain('translate-x-full')
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(panel.hasAttribute('inert')).toBe(true)
  })

  it('opens run from home, keeps the terminal mounted, and closes via the terminal button', async () => {
    const user = userEvent.setup()
    wrap(<Harness initialPanel="home" initialTabs={[]} />)
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await user.click(within(panel).getByRole('button', { name: '打开运行' }))
    expect(within(panel).getByRole('tab', { name: '运行' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(within(panel).getByText('用户终端 · 未沙箱化')).toBeTruthy()
    // 同一个运行标签里的两个分组：终端与后台，切换后终端仍挂载。
    await user.click(within(panel).getByRole('radio', { name: '后台' }))
    expect(within(panel).getByRole('radio', { name: '后台' }).getAttribute('aria-checked')).toBe(
      'true',
    )
    await user.click(within(panel).getByRole('radio', { name: '终端' }))
    expect(within(panel).getByText('用户终端 · 未沙箱化')).toBeTruthy()
    await user.click(within(panel).getByRole('button', { name: '结束终端' }))
    expect(within(panel).queryByRole('tab', { name: '运行' })).toBeNull()
  })

  it('creates a change set from an isolated worktree session in DiffPanel', async () => {
    const user = userEvent.setup()
    const onSelectChangeSet = vi.fn()
    const createChangeSet = vi.fn(async () => 'cs-wt')
    const isolatedView = {
      ...view,
      info: {
        projectId: 'p1',
        projectPath: '/work/demo',
        workspacePath: '/worktrees/s1/s1',
        title: 'Isolated',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    const store = createStore(
      () => ({ createChangeSet, changes: {} }) as never,
    ) as unknown as SessionStore
    render(
      <SessionStoreProvider store={store}>
        <I18nextProvider i18n={i18n}>
          <SessionPanelContent
            panel="diff"
            active
            sessionId="s1"
            view={isolatedView}
            status="idle"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onSelectChangeSet={onSelectChangeSet}
            onOpenPanel={() => {}}
          />
        </I18nextProvider>
      </SessionStoreProvider>,
    )
    expect(screen.getByText('独立 Worktree 会话')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '生成改动集并合并' }))
    expect(createChangeSet).toHaveBeenCalledWith('s1')
    await waitFor(() => expect(onSelectChangeSet).toHaveBeenCalledWith('cs-wt'))
  })
})
