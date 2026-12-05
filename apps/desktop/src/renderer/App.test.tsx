// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { App } from './App.js'
import { createSessionStore } from './session-store.js'
import type { MainApi } from './api.js'
import type { ActivityListResult } from '@cairn/protocol'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (window as typeof window & { cairn?: unknown }).cairn
})

function stubMedia(narrow: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('max-width') ? narrow : false
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function makeStore() {
  const fakeApi = {
    ready: () => Promise.resolve(),
    request: async (method: string) => {
      if (method === 'session.list') return { sessions: [] }
      if (method === 'agent.list') return { agents: [] }
      if (method === 'settings.get') return { providers: [], theme: 'system', language: 'zh-CN' }
      if (method === 'settings.shell') return { detected: 'bash', options: ['auto'] }
      if (method === 'activity.list')
        return { approvals: [], running: [], completed: [], counts: { approvals: 0, running: 0 } }
      return {}
    },
    on: () => () => {},
  }
  return createSessionStore(fakeApi as unknown as MainApi)
}

const emptyActivity: ActivityListResult = {
  approvals: [],
  running: [],
  completed: [],
  counts: { approvals: 0, running: 0 },
}

function makeActivityStore(
  activity: ActivityListResult = emptyActivity,
  sessions: unknown[] = [],
  changeSet?: unknown,
  autofix?: unknown,
) {
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const fakeApi = {
    ready: () => Promise.resolve(),
    request: async (method: string) => {
      if (method === 'session.list') return { sessions }
      if (method === 'agent.list') return { agents: [] }
      if (method === 'settings.get') return { providers: [], theme: 'system', language: 'zh-CN' }
      if (method === 'settings.shell') return { detected: 'bash', options: ['auto'] }
      if (method === 'activity.list') return activity
      if (method === 'session.subscribe') return { events: [], lastSeq: 0 }
      if (method === 'approval.pending') return { approvals: [] }
      if (method === 'changes.list') return { changes: [] }
      if (method === 'changeset.list') return { changeSets: [] }
      if (method === 'changeset.get' && changeSet) return { changeSet }
      if (method === 'autofix.status') {
        return (
          autofix ?? {
            paused: false,
            watches: [],
            jobs: [],
          }
        )
      }
      return {}
    },
    on: (name: string, listener: (data: unknown) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
      return () => set.delete(listener)
    },
  }
  return {
    store: createSessionStore(fakeApi as unknown as MainApi),
    emit: (name: string, data: unknown) =>
      listeners.get(name)?.forEach((listener) => listener(data)),
  }
}

describe('App', () => {
  it('renders the app name and the language switcher without preload', () => {
    const html = renderToStaticMarkup(<App i18n={createI18n('zh-CN')} />)
    expect(html).toMatch(/^<main[^>]*><svg[^>]*aria-label="Cairn"[^>]*>/)
    expect(html).toContain('<h1 class="text-page">Cairn</h1>')
    expect(html).toMatch(/<label>语言<select/)
    expect(html).not.toContain('事件查看器')
  })

  it('uses the given i18n instance', () => {
    const i18n = createI18n('en-US')
    i18n.addResource('en-US', 'common', 'app.name', 'Cairn Test')
    expect(renderToStaticMarkup(<App i18n={i18n} />)).toContain('>Cairn Test</h1>')
  })

  it('opens settings from the sidebar and returns to the chat', async () => {
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    fireEvent.click(await screen.findByRole('button', { name: /^设置$/ }))
    expect(await screen.findByRole('navigation', { name: '设置分类' })).toBeDefined()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '设置分类' })).toBeNull())
  })

  it('opens settings with Ctrl+, and closes it with Escape', async () => {
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    await screen.findByRole('button', { name: /设置/ })
    fireEvent.keyDown(window, { key: ',', ctrlKey: true })
    expect(await screen.findByRole('navigation', { name: '设置分类' })).toBeDefined()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '设置分类' })).toBeNull())
  })

  it('opens the activity center and returns to a new chat', async () => {
    const { store } = makeActivityStore()
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    expect(await screen.findByRole('heading', { name: '活动' })).toBeDefined()
    expect(screen.getByText('目前没有需要关注的活动')).toBeDefined()

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    await waitFor(() => expect(screen.queryByRole('heading', { name: '活动' })).toBeNull())
  })

  it('opens the Agents section in settings and returns to a new chat', async () => {
    const { store } = makeActivityStore()
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: /^设置$/ }))
    const nav = await screen.findByRole('navigation', { name: '设置分类' })
    fireEvent.click(within(nav).getByRole('button', { name: 'Agents' }))
    expect(await screen.findByRole('heading', { name: 'Agents' })).toBeDefined()
    // 分区在设置导航里标成当前页。
    expect(within(nav).getByRole('button', { name: 'Agents' }).getAttribute('aria-current')).toBe(
      'page',
    )

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Agents' })).toBeNull())
  })

  it('keeps the sidebar next to the activity center and only offers expand when collapsed', async () => {
    const { store } = makeActivityStore()
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    expect(screen.queryByRole('navigation', { name: '全局导航' })).toBeNull()
    const activity = await screen.findByRole('button', { name: '活动' })
    fireEvent.click(activity)
    expect(await screen.findByRole('heading', { name: '活动' })).toBeDefined()
    // 活动中心显示在主区，左栏仍在，入口标成当前页。
    expect(screen.getByRole('navigation', { name: '会话' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '活动' }).getAttribute('aria-current')).toBe('page')

    // 收起左栏后，顶栏左侧只出现展开；展开不会离开活动中心。
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    expect(screen.getByRole('heading', { name: '活动' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '展开侧栏' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }))
    expect(screen.queryByRole('button', { name: '新对话' })).toBeNull()
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    await waitFor(() => expect(screen.queryByRole('heading', { name: '活动' })).toBeNull())
  })

  it('opens search with Ctrl+K and closes settings without restoring the narrow drawer', async () => {
    stubMedia(true)
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(await screen.findByPlaceholderText('搜索标题、项目或消息内容')).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('搜索标题、项目或消息内容')).toBeNull(),
    )

    // 窄窗口下设置入口在左栏抽屉里。
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    fireEvent.click(await screen.findByRole('button', { name: /^设置$/ }))
    expect(await screen.findByRole('navigation', { name: '设置分类' })).toBeDefined()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '设置分类' })).toBeNull())
    expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull()
  })

  it('keeps the sidebar open when search opened from the sidebar closes on a wide window', async () => {
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    fireEvent.click(await screen.findByRole('button', { name: '搜索对话' }))
    expect(await screen.findByPlaceholderText('搜索标题、项目或消息内容')).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('搜索标题、项目或消息内容')).toBeNull(),
    )
    // 宽窗口里侧栏常驻：从侧栏打开搜索、关掉之后左栏还在。
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '展开侧栏' })).toBeNull()
  })

  it('keeps a collapsed sidebar collapsed after visiting settings on a wide window', async () => {
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    fireEvent.click(await screen.findByRole('button', { name: '收起侧栏' }))
    fireEvent.keyDown(window, { key: ',', ctrlKey: true })
    expect(await screen.findByRole('navigation', { name: '设置分类' })).toBeDefined()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '设置分类' })).toBeNull())
    // 进设置之前是收起的，回来之后仍是收起的，只提供展开。
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '收起侧栏' })).toBeNull()
  })

  it('toggles the sidebar with Ctrl+B and focuses the composer with Ctrl+L', async () => {
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    expect(await screen.findByRole('button', { name: '收起侧栏' })).toBeTruthy()
    const composer = screen.getByPlaceholderText('有什么可以帮你？')

    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(await screen.findByRole('button', { name: '展开侧栏' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(await screen.findByRole('button', { name: '收起侧栏' })).toBeTruthy()

    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(document.activeElement).not.toBe(composer)
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true })
    await waitFor(() => expect(document.activeElement).toBe(composer))
  })

  it('closes the narrow drawer with Escape unless another dialog is open', async () => {
    stubMedia(true)
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    expect(await screen.findByRole('navigation', { name: '会话' })).toBeTruthy()

    fireEvent.keyDown(window, { key: 'x' })
    expect(screen.getByRole('navigation', { name: '会话' })).toBeTruthy()

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('navigation', { name: '会话' })).toBeTruthy()
    dialog.remove()

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull())
  })

  it('starts a new chat from the rail and closes the narrow drawer', async () => {
    stubMedia(true)
    render(<App i18n={createI18n('zh-CN')} store={makeStore()} />)
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    expect(await screen.findByRole('navigation', { name: '会话' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull())
    expect(screen.getByPlaceholderText('有什么可以帮你？')).toBeTruthy()
  })

  it('applies platform window-control insets and dismisses onboarding', async () => {
    Object.defineProperty(window, 'cairn', {
      configurable: true,
      value: {
        windowControls: {
          platform: 'win32',
          minimize: vi.fn(async () => undefined),
          toggleMaximize: vi.fn(async () => true),
          close: vi.fn(async () => undefined),
          isMaximized: vi.fn(async () => false),
          onMaximizedChange: vi.fn(() => () => undefined),
        },
      },
    })
    const listeners: ((data: unknown) => void)[] = []
    const fakeApi = {
      ready: () => Promise.resolve(),
      request: async (method: string) => {
        if (method === 'session.list') return { sessions: [] }
        if (method === 'agent.list') return { agents: [] }
        if (method === 'settings.get')
          return {
            providers: [],
            theme: 'system',
            language: 'zh-CN',
            onboardingSeen: false,
          }
        if (method === 'settings.shell') return { detected: 'bash', options: ['auto'] }
        if (method === 'activity.list')
          return { approvals: [], running: [], completed: [], counts: { approvals: 0, running: 0 } }
        if (method === 'settings.update') {
          listeners.forEach((listener) => listener({}))
          return {}
        }
        return {}
      },
      on: () => () => {},
    }
    const store = createSessionStore(fakeApi as unknown as MainApi)
    const { container } = render(<App i18n={createI18n('zh-CN')} store={store} />)
    expect(
      (container.firstElementChild as HTMLElement).style.getPropertyValue(
        '--window-controls-inset',
      ),
    ).toBe('150px')

    fireEvent.click(await screen.findByRole('button', { name: '稍后' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '稍后' })).toBeNull())
  })

  it('opens the activity session without a change set on narrow windows', async () => {
    stubMedia(true)
    const activity: ActivityListResult = {
      ...emptyActivity,
      completed: [
        {
          sessionId: 's1',
          sessionTitle: '修复登录',
          runId: 'r1',
          turnId: 't1',
          agent: { id: 'builtin.coder', version: 1 },
          status: 'completed',
          summary: '完成',
          completedAt: 10,
        },
      ],
    }
    const { store } = makeActivityStore(activity, [
      {
        sessionId: 's1',
        title: '修复登录',
        projectPath: '/work',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看' }))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
    expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull()
  })

  it('closes the narrow drawer when selecting a session or opening an activity item', async () => {
    stubMedia(true)
    const { store, emit } = makeActivityStore(emptyActivity, [
      {
        sessionId: 's1',
        title: '修复登录',
        projectPath: '/work',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    render(<App i18n={createI18n('zh-CN')} store={store} />)

    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    const item = await screen.findByRole('listitem')
    fireEvent.click(within(item).getAllByRole('button')[0]!)
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
    expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    emit('activity.open', { sessionId: 's1' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: '活动' })).toBeNull())
    expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull()
  })

  it('shows the approval badge and opens the session requested by a notification', async () => {
    const activity: ActivityListResult = {
      ...emptyActivity,
      counts: { approvals: 2, running: 0 },
    }
    const { store, emit } = makeActivityStore(activity)
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动，2 个待审批' }))
    await screen.findByRole('heading', { name: '活动' })

    emit('activity.open', { sessionId: 's1' })
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
    expect(screen.queryByRole('heading', { name: '活动' })).toBeNull()
  })

  it('opens auto-fix from activity in the side panel without selecting the repair session', async () => {
    const sessions = [
      {
        sessionId: 'host',
        title: '消息折叠',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 2,
        kind: 'normal',
      },
      {
        sessionId: 's-fix',
        title: '自动修复 o/r#12',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
        kind: 'auto-fix',
      },
    ]
    const autofixPayload = {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: 'o/r',
          prNumber: 12,
          projectPath: '/work/demo',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 1,
          createdAt: 1,
        },
      ],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 's-fix',
          trigger: 'ci',
          signature: 'sig',
          status: 'pushed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    const { store } = makeActivityStore(emptyActivity, sessions, undefined, autofixPayload)
    await store.getState().selectSession('s-fix')
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看' }))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('host'))
    expect(screen.queryByRole('heading', { name: '活动' })).toBeNull()
    expect(await screen.findByRole('tab', { name: '自动修复' })).toBeTruthy()
  })

  it('keeps the current host session when viewing auto-fix from activity in the same project', async () => {
    const sessions = [
      {
        sessionId: 'host',
        title: '消息折叠',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 2,
        kind: 'normal',
      },
      {
        sessionId: 's-fix',
        title: '自动修复',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
        kind: 'auto-fix',
      },
    ]
    const autofixPayload = {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: 'o/r',
          prNumber: 12,
          projectPath: '/work/demo',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 1,
          createdAt: 1,
        },
      ],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 's-fix',
          trigger: 'ci',
          signature: 'sig',
          status: 'pushed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    const { store } = makeActivityStore(emptyActivity, sessions, undefined, autofixPayload)
    await store.getState().selectSession('host')
    const select = vi.spyOn(store.getState(), 'selectSession')
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看' }))
    await waitFor(() => expect(screen.findByRole('tab', { name: '自动修复' })).toBeTruthy())
    expect(select).not.toHaveBeenCalled()
    expect(store.getState().activeSessionId).toBe('host')
  })

  it('selects a host session before opening auto-fix from activity on the new-chat screen', async () => {
    const sessions = [
      {
        sessionId: 'host',
        title: '消息折叠',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 2,
        kind: 'normal',
      },
      {
        sessionId: 's-fix',
        title: '自动修复',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
        kind: 'auto-fix',
      },
    ]
    const autofixPayload = {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: 'o/r',
          prNumber: 12,
          projectPath: '/work/demo',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 1,
          createdAt: 1,
        },
      ],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 's-fix',
          trigger: 'ci',
          signature: 'sig',
          status: 'pushed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    const { store } = makeActivityStore(emptyActivity, sessions, undefined, autofixPayload)
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看' }))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('host'))
  })

  it('falls back to another normal session when the project has no host chat', async () => {
    const sessions = [
      {
        sessionId: 'elsewhere',
        title: '其他项目',
        projectPath: '/work/other',
        status: 'idle',
        createdAt: 1,
        updatedAt: 2,
        kind: 'normal',
      },
      {
        sessionId: 's-fix',
        title: '自动修复',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
        kind: 'auto-fix',
      },
    ]
    const autofixPayload = {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: 'o/r',
          prNumber: 12,
          projectPath: '/work/demo',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 1,
          createdAt: 1,
        },
      ],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 's-fix',
          trigger: 'ci',
          signature: 'sig',
          status: 'pushed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    const { store } = makeActivityStore(emptyActivity, sessions, undefined, autofixPayload)
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看' }))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('elsewhere'))
  })

  it('closes the narrow drawer after opening auto-fix from activity', async () => {
    stubMedia(true)
    const sessions = [
      {
        sessionId: 'host',
        title: '主会话',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
        kind: 'normal',
      },
      {
        sessionId: 's-fix',
        title: '自动修复',
        projectPath: '/work/demo',
        status: 'idle',
        createdAt: 1,
        updatedAt: 1,
        kind: 'auto-fix',
      },
    ]
    const autofixPayload = {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: 'o/r',
          prNumber: 12,
          projectPath: '/work/demo',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 1,
          createdAt: 1,
        },
      ],
      jobs: [
        {
          jobId: 'j1',
          watchId: 'w1',
          sessionId: 's-fix',
          trigger: 'ci',
          signature: 'sig',
          status: 'pushed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    }
    const { store } = makeActivityStore(emptyActivity, sessions, undefined, autofixPayload)
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看' }))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('host'))
    expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull()
  })

  it('opens the change set review from a completed activity item (M4-10)', async () => {
    const activity: ActivityListResult = {
      ...emptyActivity,
      completed: [
        {
          sessionId: 's1',
          sessionTitle: '修复登录',
          runId: 'r1',
          turnId: 't1',
          agent: { id: 'builtin.coder', version: 1 },
          status: 'completed',
          summary: '完成',
          completedAt: 10,
          changeSetId: 'cs1',
        },
      ],
    }
    const detail = {
      changeSetId: 'cs1',
      sessionId: 's1',
      runId: 'child1',
      baseCommit: 'a'.repeat(40),
      status: 'pending',
      createdAt: 10,
      conflicts: 0,
      files: [],
    }
    const { store } = makeActivityStore(
      activity,
      [
        {
          sessionId: 's1',
          title: '修复登录',
          projectPath: '/work',
          status: 'idle',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      detail,
    )
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: '活动' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看改动' }))
    expect(await screen.findByRole('region', { name: '改动集审阅' })).toBeTruthy()
    expect(store.getState().activeSessionId).toBe('s1')
  })
})
