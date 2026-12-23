// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { RpcError, type SessionSummary } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { App } from './App.js'
import { createSessionStore } from './session-store.js'
import { formatSessionTime, groupSessions, SessionItem } from './SessionList.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(() => {
  cleanup()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

const summary = (
  sessionId: string,
  title: string,
  status: SessionSummary['status'] = 'idle',
  projectPath = '/work',
  pinned = false,
): SessionSummary => ({
  sessionId,
  title,
  projectPath,
  status,
  createdAt: 1,
  updatedAt: 1,
  ...(pinned ? { pinned: true } : {}),
})

function setup(overrides: Record<string, (params: never) => unknown> = {}) {
  const handlers: Record<string, (params: never) => unknown> = {
    'settings.get': () => ({
      providers: [
        {
          id: 'fake',
          kind: 'openai',
          displayName: '测试供应商',
          baseUrl: 'https://example.com',
          models: [{ id: 'fast', displayName: '快' }],
        },
      ],
      defaultModel: { providerId: 'fake', modelId: 'fast' },
    }),
    'project.list': () => ({ projects: [] }),
    ...overrides,
  }
  const request = vi.fn(async (method: string, params: unknown) => {
    const handler = handlers[method]
    return handler ? handler(params as never) : {}
  })
  const channels = new Map<string, Set<(data: unknown) => void>>()
  const api = {
    ready: () => Promise.resolve(),
    request,
    on: (name: string, listener: (data: unknown) => void) => {
      const channel = channels.get(name) ?? new Set<(data: unknown) => void>()
      channel.add(listener)
      channels.set(name, channel)
      return () => channel.delete(listener)
    },
  } as unknown as MainApi
  const store = createSessionStore(api)
  render(<App i18n={createI18n('zh-CN')} store={store} />)
  const emitChannel = (name: string, data: unknown) =>
    channels.get(name)?.forEach((listener) => listener(data))
  return { request, store, emitChannel }
}

const sessionButton = (item: HTMLElement) => within(item).getAllByRole('button')[0]!

describe('groupSessions', () => {
  it('groups by project in order of the most recent session, naming by project or folder', () => {
    const groups = groupSessions(
      [
        summary('a', 'A', 'idle', '/work/api'),
        summary('b', 'B', 'idle', 'C:\\code\\web\\'),
        summary('c', 'C', 'idle', '/work/api'),
      ],
      [{ projectId: 'p1', name: 'API 服务', path: '/work/api', createdAt: 1 }],
    )
    expect(groups.map((g) => [g.name, g.sessions.map((s) => s.sessionId)])).toEqual([
      ['API 服务', ['a', 'c']],
      ['web', ['b']],
    ])
  })

  it('orders project groups by their latest session even when an older session is pinned first', () => {
    const recent = { ...summary('recent', '最近', 'idle', '/work/new'), updatedAt: 100 }
    const oldPinned = { ...summary('pinned', '旧置顶', 'idle', '/work/old', true), updatedAt: 1 }
    const oldOther = summary('other', '旧', 'idle', '/work/old')
    const groups = groupSessions([oldPinned, recent, oldOther], [])
    expect(groups.map((g) => [g.name, g.sessions.map((s) => s.sessionId)])).toEqual([
      ['new', ['recent']],
      ['old', ['pinned', 'other']],
    ])
  })
})

describe('SessionList', () => {
  it('does not repeat the session empty state when there are no workspaces', async () => {
    setup({ 'session.list': () => ({ sessions: [] }) })
    expect(await screen.findByText('还没有工作空间')).toBeTruthy()
    expect(screen.queryByText('还没有会话')).toBeNull()
    expect(screen.getByPlaceholderText('有什么可以帮你？')).toBeTruthy()
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not show a session empty state when a workspace exists', async () => {
    setup({
      'project.list': () => ({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work/demo', createdAt: 1 }],
      }),
      'session.list': () => ({ sessions: [] }),
    })
    expect(await screen.findByRole('button', { name: 'demo 的会话' })).toBeTruthy()
    expect(screen.queryByText('还没有会话')).toBeNull()
    expect(screen.queryByText('还没有工作空间')).toBeNull()
  })

  it('does not repeat sessions that already sit under a workspace', async () => {
    setup({
      'project.list': () => ({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
      'session.list': () => ({ sessions: [summary('s1', '工作空间里的会话')] }),
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'demo 的会话' })).toBeTruthy()
    })
    expect(screen.getAllByRole('button', { name: '工作空间里的会话' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('region', { name: '项目 work' })).toBeNull()
    expect(screen.queryByRole('region', { name: '项目 demo' })).toBeNull()
  })

  it('does not idle-prefetch every orphan session when the list loads', async () => {
    let prefetchSubscribes = 0
    setup({
      'project.list': () => ({ projects: [] }),
      'session.list': () => ({
        sessions: [
          summary('s1', '一', 'idle', '/orphan'),
          summary('s2', '二', 'idle', '/orphan'),
          summary('s3', '三', 'idle', '/orphan'),
        ],
      }),
      'session.subscribe': (params: { restoreWorkspace?: boolean }) => {
        if (params.restoreWorkspace === false) prefetchSubscribes += 1
        return { events: [], lastSeq: 0 }
      },
    })
    await screen.findByRole('region', { name: '项目 orphan' })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
    })
    expect(prefetchSubscribes).toBe(0)
  })

  it('prefetches a session view when its row is hovered', async () => {
    let prefetchSubscribes = 0
    const handlers: Record<string, (params: never) => unknown> = {
      'session.subscribe': (params: { restoreWorkspace?: boolean }) => {
        if (params.restoreWorkspace === false) prefetchSubscribes += 1
        return { events: [], lastSeq: 0 }
      },
      'session.unsubscribe': () => ({}),
    }
    const request = vi.fn(async (method: string, params: unknown) => {
      const handler = handlers[method]
      return handler ? handler(params as never) : {}
    })
    const api = {
      ready: () => Promise.resolve(),
      request,
      on: () => () => {},
    } as unknown as MainApi
    const store = createSessionStore(api)
    render(
      <SessionStoreProvider store={store}>
        <ul>
          <SessionItem
            session={summary('s1', '悬停预取', 'idle', '/orphan')}
            active={false}
            onSelect={() => {}}
          />
        </ul>
      </SessionStoreProvider>,
    )
    const item = await screen.findByRole('listitem')
    expect(prefetchSubscribes).toBe(0)
    fireEvent.mouseEnter(sessionButton(item))
    await waitFor(() => expect(prefetchSubscribes).toBe(1))
  })

  it('shows attention badges for approval, question, and plan sessions, hidden on the active row', async () => {
    const request = vi.fn(async () => ({}))
    const api = {
      ready: () => Promise.resolve(),
      request,
      on: () => () => {},
    } as unknown as MainApi
    const store = createSessionStore(api)
    const make = (
      id: string,
      title: string,
      status: SessionSummary['status'],
      attention: SessionSummary['attention'],
    ): SessionSummary => ({
      ...summary(id, title, status),
      ...(attention === undefined ? {} : { attention }),
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <ul>
            <SessionItem
              session={make('s1', '修复登录', 'waiting_approval', 'approval')}
              active={false}
              onSelect={() => {}}
            />
            <SessionItem
              session={make('s2', '补充测试', 'running', 'question')}
              active={false}
              onSelect={() => {}}
            />
            <SessionItem
              session={make('s3', '设计活动页', 'idle', 'plan')}
              active={false}
              onSelect={() => {}}
            />
            <SessionItem
              session={make('s4', '当前会话', 'waiting_approval', 'approval')}
              active={true}
              onSelect={() => {}}
            />
          </ul>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const row = (title: string) => screen.getByTitle(title).closest('li')!
    expect(within(row('修复登录')).getByText('待审批')).toBeTruthy()
    expect(within(row('修复登录')).getByTitle('需要你操作：等待审批')).toBeTruthy()
    expect(within(row('补充测试')).getByText('待回答')).toBeTruthy()
    expect(within(row('设计活动页')).getByText('待执行')).toBeTruthy()
    expect(within(row('当前会话')).queryByText('待审批')).toBeNull()
  })

  it('lists sessions grouped by project with their status and selects one on click', async () => {
    const { request, store } = setup({
      'session.list': () => ({
        sessions: [
          summary('s1', '', 'running'),
          summary('s2', '修复登录', 'crashed'),
          summary('s3', '审批', 'waiting_approval', '/other'),
        ],
      }),
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const items = await screen.findAllByRole('listitem')
    expect(items.map((li) => sessionButton(li).textContent)).toEqual([
      expect.stringMatching(/^未命名会话.+运行中$/),
      expect.stringMatching(/^修复登录.+已崩溃$/),
      expect.stringMatching(/^审批.+等待审批$/),
    ])
    expect(screen.getByRole('region', { name: '项目 work' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '项目 other' })).toBeTruthy()
    // 标题被侧栏截断时，悬停仍能看到完整标题。
    expect(within(items[1]!).getByTitle('修复登录')).toBeTruthy()
    expect(
      screen.getByRole('region', { name: '项目 work' }).querySelector('img')?.getAttribute('src'),
    ).toBe('./folder-open.svg')
    expect(screen.getByRole('region', { name: '项目 work' }).querySelector('h3 img')).not.toBeNull()

    await userEvent.click(sessionButton(items[1]!))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s2'))
    expect(request).toHaveBeenCalledWith('session.subscribe', { sessionId: 's2', afterSeq: 0 })
    expect(sessionButton(items[1]!).getAttribute('aria-current')).toBe('true')
    expect(sessionButton(items[0]!).getAttribute('aria-current')).toBeNull()
  })

  it('updates background spinners in the session list and workspace sidebar on activity.changed', async () => {
    let statuses: Record<string, SessionSummary['status']> = { s2: 'idle', s3: 'idle' }
    const { emitChannel } = setup({
      'project.list': () => ({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
      'session.list': () => ({
        sessions: [
          summary('s2', '工作空间会话', statuses.s2, '/work'),
          summary('s3', '其他会话', statuses.s3, '/other'),
        ],
      }),
      'activity.list': () => ({
        approvals: [],
        running: [],
        completed: [],
        counts: { approvals: 0, running: 0 },
      }),
    })
    const rows = (title: string) =>
      screen.getAllByText(title).flatMap((node) => {
        const item = node.closest('li')
        return item === null ? [] : [item]
      })
    await waitFor(() => expect(rows('工作空间会话').length).toBeGreaterThan(0))
    for (const item of rows('工作空间会话')) {
      expect(within(item).queryByText('运行中')).toBeNull()
    }
    for (const item of rows('其他会话')) {
      expect(within(item).queryByText('运行中')).toBeNull()
    }

    statuses = { s2: 'running', s3: 'running' }
    act(() => emitChannel('activity.changed', {}))
    await waitFor(
      () => {
        for (const item of rows('工作空间会话')) {
          expect(within(item).getByText('运行中')).toBeTruthy()
        }
        for (const item of rows('其他会话')) {
          expect(within(item).getByText('运行中')).toBeTruthy()
        }
      },
      { timeout: 2000 },
    )

    statuses = { s2: 'idle', s3: 'failed' }
    act(() => emitChannel('activity.changed', {}))
    await waitFor(
      () => {
        for (const item of rows('工作空间会话')) {
          expect(within(item).queryByText('运行中')).toBeNull()
        }
        for (const item of rows('其他会话')) {
          expect(within(item).queryByText('运行中')).toBeNull()
        }
      },
      { timeout: 2000 },
    )
  })

  it('cycles through sessions with Ctrl+Shift+] and Ctrl+Shift+[ and wraps around', async () => {
    const { store } = setup({
      'session.list': () => ({
        sessions: [summary('s1', '一'), summary('s2', '二'), summary('s3', '三')],
      }),
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    await screen.findAllByRole('listitem')
    const next = () => fireEvent.keyDown(window, { key: '}', ctrlKey: true, shiftKey: true })
    const previous = () => fireEvent.keyDown(window, { key: '{', ctrlKey: true, shiftKey: true })

    next()
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
    next()
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s2'))
    next()
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s3'))
    next()
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
    previous()
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s3'))
  })

  it('scrolls the active session row into view when selection changes', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    setup({
      'session.list': () => ({
        sessions: [summary('s1', '一'), summary('s2', '二')],
      }),
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const items = await screen.findAllByRole('listitem')
    scrollIntoView.mockClear()
    await userEvent.click(sessionButton(items[1]!))
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(sessionButton(items[1]!)))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('collapses a project group and swaps its folder icon', async () => {
    setup({
      'session.list': () => ({
        sessions: [summary('s1', '第一项'), summary('s2', '第二项')],
      }),
    })
    const group = await screen.findByRole('region', { name: '项目 work' })
    const toggle = within(group).getByRole('button', { name: /^work/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(group.querySelector('h3 img')?.getAttribute('src')).toBe('./folder-open.svg')
    expect(group.querySelector('h3 svg.lucide-chevron-right')?.getAttribute('class')).toContain(
      'rotate-90',
    )
    expect(within(group).getAllByRole('listitem')).toHaveLength(2)

    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(group.querySelector('h3 img')?.getAttribute('src')).toBe('./folder.svg')
    expect(group.querySelector('h3 svg.lucide-chevron-right')?.getAttribute('class')).not.toContain(
      'rotate-90',
    )
    expect(within(group).queryByRole('listitem')).toBeNull()

    await userEvent.click(toggle)
    expect(within(group).getAllByRole('listitem')).toHaveLength(2)
  })

  it('previews long project groups and expands the remaining sessions', async () => {
    setup({
      'session.list': () => ({
        sessions: Array.from({ length: 10 }, (_, index) => summary(`s${index}`, `会话 ${index}`)),
      }),
    })
    const group = await screen.findByRole('region', { name: '项目 work' })
    expect(within(group).getAllByRole('listitem')).toHaveLength(8)

    await userEvent.click(within(group).getByRole('button', { name: '展开剩余 2 个' }))
    expect(within(group).getAllByRole('listitem')).toHaveLength(10)
    // 原按钮消失后，焦点落在新出现的「收起」上。
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: '收起' }))

    await userEvent.click(within(group).getByRole('button', { name: '收起' }))
    expect(within(group).getAllByRole('listitem')).toHaveLength(8)
    expect(document.activeElement).toBe(
      within(group).getByRole('button', { name: '展开剩余 2 个' }),
    )
  })

  it('renames a session in place; Esc cancels and unchanged titles are not saved', async () => {
    let sessions = [summary('s1', '旧标题')]
    const { request } = setup({
      'session.list': () => ({ sessions }),
      'session.rename': ({ title }: { title: string }) => {
        sessions = [summary('s1', title.trim())]
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    const rename = async () => {
      await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
      return screen.getByLabelText('会话标题') as HTMLInputElement
    }

    let input = await rename()
    expect(input.value).toBe('旧标题')
    // 输入框自动聚焦，菜单关闭时不把焦点抢回「会话操作」按钮。
    await waitFor(() => expect(document.activeElement).toBe(input))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByLabelText('会话标题')).toBeNull()
    expect(document.activeElement).toBe(within(item).getByRole('button', { name: /^旧标题/ }))

    input = await rename()
    fireEvent.blur(input)
    expect(request.mock.calls.some(([m]) => m === 'session.rename')).toBe(false)

    input = await rename()
    await userEvent.clear(input)
    await userEvent.type(input, '   {Enter}')
    expect(request.mock.calls.some(([m]) => m === 'session.rename')).toBe(false)

    input = await rename()
    await userEvent.clear(input)
    await userEvent.type(input, '新标题{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.rename', { sessionId: 's1', title: '新标题' }),
    )
    expect(await screen.findByRole('button', { name: /^新标题/ })).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement).toBe(within(item).getByRole('button', { name: /^新标题/ })),
    )
  })

  it('does not save a rename on Enter while the input method is composing', async () => {
    const { request } = setup({
      'session.list': () => ({ sessions: [summary('s1', '旧标题')] }),
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
    const input = screen.getByLabelText('会话标题') as HTMLInputElement
    await userEvent.clear(input)
    await userEvent.type(input, '新标题')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(screen.getByLabelText('会话标题')).toBeTruthy()
    expect(request.mock.calls.some(([m]) => m === 'session.rename')).toBe(false)
  })

  it('returns focus to the actions button after a menu action', async () => {
    let sessions = [summary('s1', '旧标题')]
    setup({
      'session.list': () => ({ sessions }),
      'session.setPinned': ({ sessionId, pinned }: { sessionId: string; pinned: boolean }) => {
        sessions = sessions.map((s) => (s.sessionId === sessionId ? { ...s, pinned } : s))
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    const actions = within(item).getByRole('button', { name: '会话操作' })
    await userEvent.click(actions)
    await userEvent.click(await screen.findByRole('menuitem', { name: '置顶' }))
    await waitFor(() => expect(document.activeElement).toBe(actions))
  })

  it('pins and unpins a session from its menu and shows the pinned mark', async () => {
    let sessions = [summary('s1', '要置顶的'), summary('s2', '普通会话')]
    const { request } = setup({
      'session.list': () => ({ sessions }),
      'session.setPinned': ({ sessionId, pinned }: { sessionId: string; pinned: boolean }) => {
        sessions = sessions.map((s) =>
          s.sessionId === sessionId
            ? { ...s, ...(pinned ? { pinned: true } : { pinned: false }) }
            : s,
        )
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    expect(within(item).queryByText('已置顶')).toBeNull()

    const choosePin = async () => {
      await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
      return screen.findByRole('menuitem', { name: '置顶' })
    }
    await userEvent.click(await choosePin())
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.setPinned', { sessionId: 's1', pinned: true }),
    )
    await waitFor(() => expect(within(item).getByText('已置顶')).toBeTruthy())

    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '取消置顶' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.setPinned', { sessionId: 's1', pinned: false }),
    )
    await waitFor(() => expect(within(item).queryByText('已置顶')).toBeNull())
  })

  it('toggles automatic handling of incoming requests from the session menu', async () => {
    let sessions = [summary('s1', '自动处理')]
    const { request, store } = setup({
      'session.list': () => ({ sessions }),
      'session.setAutoHandleInbox': ({
        sessionId,
        enabled,
      }: {
        sessionId: string
        enabled: boolean
      }) => {
        sessions = sessions.map((session) =>
          session.sessionId === sessionId ? { ...session, autoHandleInbox: enabled } : session,
        )
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    const actions = within(item).getByRole('button', { name: '会话操作' })
    await userEvent.click(actions)
    let toggle = await screen.findByRole('menuitemcheckbox', {
      name: /空闲时自动处理收到的请求/,
    })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(within(toggle).getByText(/审批仍按无人值守规则处理/)).toBeTruthy()

    await userEvent.click(toggle)
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.setAutoHandleInbox', {
        sessionId: 's1',
        enabled: true,
      }),
    )
    await waitFor(() => expect(store.getState().sessions[0]?.autoHandleInbox).toBe(true))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    await store.getState().refreshSessions()
    await waitFor(() => expect(store.getState().sessions[0]?.autoHandleInbox).toBe(true))
    await userEvent.click(actions)
    toggle = await screen.findByRole('menuitemcheckbox', { name: /空闲时自动处理收到的请求/ })
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    await userEvent.click(toggle)
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.setAutoHandleInbox', {
        sessionId: 's1',
        enabled: false,
      }),
    )
    await waitFor(() => expect(store.getState().sessions[0]?.autoHandleInbox).toBe(false))
  })

  it('shows a readable error when the automatic handling switch cannot be updated', async () => {
    const { store } = setup({
      'session.list': () => ({ sessions: [summary('s1', '自动处理')] }),
      'session.setAutoHandleInbox': () => {
        throw new RpcError('rpc.internal')
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    const toggle = await screen.findByRole('menuitemcheckbox', {
      name: /空闲时自动处理收到的请求/,
    })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(toggle)
    expect((await screen.findByRole('alert')).textContent).toContain('没能更新自动处理开关')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(store.getState().sessions[0]?.autoHandleInbox).toBeUndefined()
  })

  it('copies and exports a transcript from the session menu', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const { request } = setup({
      'session.list': () => ({ sessions: [summary('s1', '要导出的会话')] }),
      'session.transcript': () => ({ markdown: '# 要导出的会话\n' }),
      'session.exportTranscript': () => ({ cancelled: false, path: '/tmp/chat.md' }),
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '复制对话' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.transcript', { sessionId: 's1' }),
    )
    expect(writeText).toHaveBeenCalledWith('# 要导出的会话\n')
    expect(await within(item).findByText('已复制')).toBeTruthy()

    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '导出为 Markdown…' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'session.exportTranscript',
        { sessionId: 's1' },
        { timeoutMs: 0 },
      ),
    )
    expect(await within(item).findByText('已导出')).toBeTruthy()
  })

  it('keeps quiet when the export dialog is cancelled', async () => {
    const { request } = setup({
      'session.list': () => ({ sessions: [summary('s1', '取消导出')] }),
      'session.exportTranscript': () => ({ cancelled: true }),
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '导出为 Markdown…' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'session.exportTranscript',
        { sessionId: 's1' },
        { timeoutMs: 0 },
      ),
    )
    expect(within(item).queryByText('已导出')).toBeNull()
  })

  it('archives a session after confirming', async () => {
    let sessions = [summary('s1', '要删除的'), summary('s2', '保留')]
    const { request } = setup({
      'session.list': () => ({ sessions }),
      'session.archive': ({ sessionId }: { sessionId: string }) => {
        sessions = sessions.filter((s) => s.sessionId !== sessionId)
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    const askDelete = async () => {
      await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: '归档' }))
      return screen.findByRole('dialog', { name: '归档会话“要删除的”？' })
    }

    let dialog = await askDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(request.mock.calls.some(([m]) => m === 'session.archive')).toBe(false)

    dialog = await askDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: '归档会话' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    expect(request).toHaveBeenCalledWith('session.archive', { sessionId: 's1' })
  })

  it('restores an archived session from its menu', async () => {
    let sessions = [summary('s1', '已归档的会话', 'archived')]
    const { request } = setup({
      'session.list': () => ({ sessions }),
      'session.unarchive': () => {
        sessions = [summary('s1', '已归档的会话')]
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
    expect(screen.queryByRole('menuitem', { name: '置顶' })).toBeNull()
    await userEvent.click(await screen.findByRole('menuitem', { name: '取消归档' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.unarchive', { sessionId: 's1' }),
    )
  })

  it('deletes an archived session for good after confirmation', async () => {
    let sessions = [summary('s1', '已归档的会话', 'archived')]
    const { request } = setup({
      'session.list': () => ({ sessions }),
      'session.delete': ({ sessionId }: { sessionId: string }) => {
        sessions = sessions.filter((s) => s.sessionId !== sessionId)
        return {}
      },
    })
    const item = (await screen.findAllByRole('listitem'))[0]!
    const askDelete = async () => {
      await userEvent.click(within(item).getByRole('button', { name: '会话操作' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: '彻底删除' }))
      return screen.findByRole('dialog', { name: '彻底删除会话“已归档的会话”？' })
    }

    let dialog = await askDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(request.mock.calls.some(([m]) => m === 'session.delete')).toBe(false)

    dialog = await askDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: '彻底删除' }))
    await waitFor(() => expect(screen.queryAllByRole('listitem')).toHaveLength(0))
    expect(request).toHaveBeenCalledWith('session.delete', { sessionId: 's1' })
  })

  it('reloads the session list with archived sessions from the sidebar toggle', async () => {
    const { request } = setup({ 'session.list': () => ({ sessions: [] }) })
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.list', { includeArchived: false }),
    )
    await userEvent.click(await screen.findByRole('button', { name: '显示已归档内容' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.list', { includeArchived: true }),
    )
    expect(screen.getByRole('button', { name: '隐藏已归档内容' })).toBeTruthy()
  })

  it('creates a session from the first message', async () => {
    const sessions: SessionSummary[] = [summary('s0', '已有')]
    const { request, store } = setup({
      'session.list': () => ({ sessions }),
      'project.list': () => ({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
      'session.create': ({ title }: { title?: string }) => {
        sessions.unshift(summary('s1', title ?? ''))
        return { sessionId: 's1' }
      },
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    await screen.findAllByRole('listitem')
    await userEvent.keyboard('{Control>}n{/Control}')
    const send = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    await userEvent.type(screen.getByPlaceholderText('有什么可以帮你？'), ' 演示 ')
    await userEvent.click(send)

    await waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
    expect(request).toHaveBeenCalledWith('session.create', {
      projectPath: '/work',
      title: '演示',
    })
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: [{ type: 'text', text: '演示' }],
    })
    expect(screen.queryByPlaceholderText('有什么可以帮你？')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: '演示' })).toBeTruthy()
  })

  it('opens the composer with Ctrl+N and returns by selecting a session', async () => {
    const { store } = setup({
      'session.list': () => ({ sessions: [summary('s0', '已有')] }),
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const items = await screen.findAllByRole('listitem')
    await userEvent.click(sessionButton(items[0]!))
    await waitFor(() => expect(store.getState().activeSessionId).toBe('s0'))
    expect(screen.queryByPlaceholderText('有什么可以帮你？')).toBeNull()
    await userEvent.keyboard('{Control>}n{/Control}')
    expect(screen.getByPlaceholderText('有什么可以帮你？')).toBeTruthy()
    const currentItems = await screen.findAllByRole('listitem')
    await userEvent.click(sessionButton(currentItems[0]!))
    await waitFor(() => expect(screen.queryByPlaceholderText('有什么可以帮你？')).toBeNull())
  })

  it('keeps the composer open and shows the error when creating fails', async () => {
    const { request } = setup({
      'session.list': () => ({ sessions: [] }),
      'project.list': () => ({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
      'session.create': () => {
        throw new RpcError('rpc.invalid_params')
      },
    })
    await userEvent.type(await screen.findByPlaceholderText('有什么可以帮你？'), '修复')
    await userEvent.click(screen.getByRole('button', { name: '发送' }))
    expect((await screen.findByRole('alert')).textContent).toContain('请求参数无效')
    expect(request).toHaveBeenCalledWith('session.create', {
      projectPath: '/work',
      title: '修复',
    })
    expect(screen.getByPlaceholderText('有什么可以帮你？')).toBeTruthy()

    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('collapses and expands the sidebar from the icon rail', async () => {
    setup({ 'session.list': () => ({ sessions: [summary('s0', '已有')] }) })
    await userEvent.click(await screen.findByRole('button', { name: '收起侧栏' }))
    expect(screen.queryByRole('navigation', { name: '会话' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '展开侧栏' }))
    expect(screen.getByRole('navigation', { name: '会话' })).toBeTruthy()
  })

  it('shows a worktree badge on isolated worktree sessions', async () => {
    setup({
      'session.list': () => ({
        sessions: [{ ...summary('s1', '隔离会话'), worktree: true }, summary('s2', '普通会话')],
      }),
    })
    await screen.findByText('隔离会话')
    expect(screen.getAllByTitle('独立 Worktree 会话')).toHaveLength(1)
  })
})

describe('App without the preload API', () => {
  it('renders only the app name', () => {
    render(<App i18n={createI18n('en-US')} />)
    expect(screen.getByRole('heading').textContent).toBe('Cairn')
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('chooses the workspace from the composer or the folder dialog', async () => {
    const recent = { projectId: 'p1', name: 'api', path: '/work/api', createdAt: 1 }
    const opened = { projectId: 'p2', name: 'web', path: '/work/web', createdAt: 2 }
    const results = [{ project: opened }, {}]
    const { request } = setup({
      'session.list': () => ({ sessions: [] }),
      'project.list': () => ({ projects: [recent] }),
      'project.open': () => results.shift(),
      'session.create': () => ({ sessionId: 's9' }),
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const workspace = () => screen.getByRole('button', { name: /^工作空间：/ })
    await waitFor(() => expect(workspace().getAttribute('aria-label')).toBe('工作空间：api'))

    await userEvent.click(workspace())
    await userEvent.click(await screen.findByRole('menuitem', { name: '选择文件夹…' }))
    await waitFor(() => expect(workspace().getAttribute('aria-label')).toBe('工作空间：web'))

    // 取消对话框时不改动
    await userEvent.click(workspace())
    await userEvent.click(await screen.findByRole('menuitem', { name: '选择文件夹…' }))
    await waitFor(() =>
      expect(request.mock.calls.filter(([m]) => m === 'project.open')).toHaveLength(2),
    )
    expect(workspace().getAttribute('aria-label')).toBe('工作空间：web')

    await userEvent.click(workspace())
    await userEvent.click(await screen.findByRole('menuitem', { name: 'api' }))
    expect(workspace().getAttribute('aria-label')).toBe('工作空间：api')

    await userEvent.type(screen.getByPlaceholderText('有什么可以帮你？'), '你好')
    await userEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.create', {
        projectPath: '/work/api',
        title: '你好',
      }),
    )
  })
})

describe('formatSessionTime', () => {
  const now = new Date(2026, 10, 11, 21, 30).getTime()
  it('shows the time today, “yesterday” and month-day before that', () => {
    expect(formatSessionTime(new Date(2026, 10, 11, 9, 5).getTime(), '昨天', now)).toBe('09:05')
    expect(formatSessionTime(new Date(2026, 10, 10, 23, 0).getTime(), '昨天', now)).toBe('昨天')
    expect(formatSessionTime(new Date(2026, 9, 3, 8, 0).getTime(), '昨天', now)).toBe('10-03')
    expect(formatSessionTime(Number.NaN, '昨天', now)).toBe('')
  })
})
