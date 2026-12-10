// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import { createI18n, type Locale } from '@cairn/i18n'
import { RpcError, type EventEnvelope, type SessionSummary } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { App } from './App.js'
import { ChatPanel } from './ChatPanel.js'
import { FILE_DRAG_TYPE } from './file-drag.js'
import { createSessionStore } from './session-store.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { SessionStoreProvider } from './store-context.js'
import { TooltipProvider } from './ui/index.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (window as { cairn?: unknown }).cairn
})

type Listener = (data: { sessionId: string; events: EventEnvelope[] }) => void

const summary = (
  title: string,
  status: SessionSummary['status'] = 'idle',
  kind: SessionSummary['kind'] = 'normal',
): SessionSummary => ({
  sessionId: 's1',
  title,
  projectPath: '/work',
  status,
  kind,
  createdAt: 1,
  updatedAt: 1,
})

const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (t: string) => [{ type: 'text' as const, text: t }]

/** Git 分支条走 `window.cairn`（与真实桌面一致），测试里单独装桥。 */
function installGitBridge(handler: (method: string, params: Record<string, unknown>) => unknown) {
  const request = vi.fn(handler)
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: async (method: string, params: Record<string, unknown>) => {
      try {
        return { ok: true, result: await request(method, params) }
      } catch (error) {
        if (error instanceof RpcError) return { ok: false, error: error.toInfo() }
        return { ok: false, error: { code: 'rpc.internal' } }
      }
    },
    on: () => () => undefined,
  }
  return request
}

function renderActiveChat(
  gitInfo: () => unknown,
  view: ReturnType<typeof createSessionView> = createSessionView('s1'),
) {
  installGitBridge((method) => (method === 'project.gitInfo' ? gitInfo() : {}))
  const api = {
    ready: () => Promise.resolve(),
    request: async () => ({}),
    on: () => () => {},
  } as unknown as MainApi
  const store = createSessionStore(api)
  store.setState({
    activeSessionId: 's1',
    sessions: [summary('修复登录')],
    views: { s1: view },
    awaitingTurn: {},
    projects: [{ projectId: 'p1', name: 'work', path: '/work', createdAt: 1 }],
  })
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <TooltipProvider>
          <ChatPanel />
        </TooltipProvider>
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

/** 文件树直接走 `window.cairn`，测试里把 store 的请求替身转成桥接响应。 */
function installFileBridge(request: (method: string, params: unknown) => unknown) {
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: async (method: string, params: unknown) => ({
      ok: true,
      result: await request(method, params),
    }),
    on: () => () => undefined,
  }
}

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const created = (title: string) =>
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/work', workspacePath: '/work', title })
const runCreated = (seq: number) =>
  ev(seq, 'run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits })
const state = (seq: number, from: string, to: string) => ev(seq, 'run.state.changed', { from, to })
const userMessage = (seq: number, messageId: string, t: string) =>
  ev(seq, 'message.user', { messageId, content: text(t) })
const completed = (seq: number, messageId: string, t: string, extra: object = {}) =>
  ev(seq, 'message.assistant.completed', { messageId, content: text(t), model, ...extra })

/** 一轮完整对话：用户“你好”，助手“你好！” */
const HISTORY: EventEnvelope[] = [
  created('修复登录'),
  runCreated(2),
  userMessage(3, 'm1', '你好'),
  ev(4, 'turn.started', {}),
  state(5, 'idle', 'thinking'),
  completed(6, 'm2', '你好！'),
  ev(7, 'turn.completed', { durationMs: 10 }),
  state(8, 'thinking', 'completed'),
]

/** 正在进行第二轮。 */
const RUNNING: EventEnvelope[] = [
  ...HISTORY,
  userMessage(9, 'm3', '再说一次'),
  ev(10, 'turn.started', {}, 't2'),
  state(11, 'completed', 'thinking'),
]

/** 一个未结束、刚被判定为“未达成”的目标（显示目标条与面板）。 */
const GOAL_HISTORY: EventEnvelope[] = [
  created('修复登录'),
  runCreated(2),
  ev(3, 'goal.created', {
    goalId: 'g1',
    condition: '测试全部通过',
    limits: { maxTurns: 20, maxDurationMs: 3_600_000 },
  }),
  userMessage(4, 'm1', '测试全部通过'),
  ev(5, 'turn.started', {}),
  completed(6, 'm2', '做完了'),
  ev(7, 'goal.evaluated', {
    goalId: 'g1',
    verdict: 'not_met',
    reason: '还差测试',
    evidence: [],
    model: { providerId: 'fake', modelId: 'judge' },
  }),
  ev(8, 'turn.completed', { durationMs: 10 }),
]

function setup({
  history = [] as EventEnvelope[],
  title = '修复登录',
  status = 'idle' as SessionSummary['status'],
  kind = 'normal' as SessionSummary['kind'],
  locale = 'zh-CN' as Locale,
  handlers = {} as Record<string, (params: never) => unknown>,
} = {}) {
  // 按通道分组：会话事件只应送达 `session.events`，否则会被 `activity.changed` 等监听器
  // 误当成自己的推送，进而安排延迟刷新，让“最后一次请求”在慢机器上变成 activity.list。
  const listeners = new Map<string, Set<Listener>>()
  const request = vi.fn(async (method: string, params: unknown) => {
    const handler = handlers[method]
    if (handler) return handler(params as never)
    if (method === 'session.list') return { sessions: [summary(title, status, kind)] }
    if (method === 'session.subscribe') return { events: history, lastSeq: history.length }
    return {}
  })
  const api = {
    ready: () => Promise.resolve(),
    request,
    on: (name: string, listener: Listener) => {
      const channel = listeners.get(name) ?? new Set<Listener>()
      channel.add(listener)
      listeners.set(name, channel)
      return () => channel.delete(listener)
    },
  } as unknown as MainApi
  const store = createSessionStore(api)
  render(<App i18n={createI18n(locale)} store={store} />)
  const emit = (...events: EventEnvelope[]) =>
    act(() => listeners.get('session.events')?.forEach((l) => l({ sessionId: 's1', events })))
  const open = async () => {
    const [item] = await screen.findAllByRole('listitem')
    await userEvent.click(within(item!).getAllByRole('button')[0]!)
    await waitFor(() => expect(store.getState().views.s1).toBeDefined())
    // 对话页是按需加载的：等它真正渲染出来（会话标题）再让用例查询内部元素。
    await waitFor(() => expect(document.getElementById('chat-title')).not.toBeNull())
  }
  return { request, store, emit, open }
}

/** 消息流中的消息（列表里的条目；工具时间线等嵌套列表不算）。 */
const messages = () =>
  [
    ...screen
      .getByRole('list', { name: '消息' })
      .querySelectorAll<HTMLElement>('[data-stream-item]'),
  ].map((item) => item.textContent)
const input = () => screen.getByLabelText('输入消息') as HTMLTextAreaElement
/** 运行中发送按钮换成停止按钮，此时为 null。 */
const sendButton = () => screen.queryByRole('button', { name: '发送' }) as HTMLButtonElement
const stopButton = () => screen.queryByRole('button', { name: '停止' }) as HTMLButtonElement | null
/** 计划模式开启时，权限 / 计划合并菜单的读屏名称会带上「计划模式已开启」。 */
const planOn = () => screen.queryByRole('button', { name: /计划模式已开启/ }) !== null
/** 右侧会话信息栏默认收起，交互前先打开（窄窗口时它不再在可访问树里）。 */
const showPanel = async () => {
  const toggle = screen.getByRole('button', { name: '会话信息' })
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle)
}

describe('ChatPanel', () => {
  it('renders nothing without an active session', () => {
    const store = createSessionStore({
      ready: () => Promise.resolve(),
      request: async () => ({}),
      on: () => () => {},
    } as unknown as MainApi)
    store.setState({ activeSessionId: undefined })
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <TooltipProvider>
            <ChatPanel />
          </TooltipProvider>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(container.firstElementChild).toBeNull()
  })

  it('opens the change set review from an entry request (M4-10)', async () => {
    const request = vi.fn(async () => ({}))
    const api = {
      ready: () => Promise.resolve(),
      request,
      on: () => () => {},
    } as unknown as MainApi
    const store = createSessionStore(api)
    store.setState({
      activeSessionId: 's1',
      sessions: [summary('修复登录')],
      views: { s1: createSessionView('s1') },
      awaitingTurn: {},
      projects: [],
      changeSets: { s1: [] },
      changeSetLoading: {},
      changeSetDetails: {},
      changeSetErrors: {},
      loadChangeSet: vi.fn(async () => undefined),
    })
    const opened = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <TooltipProvider>
            <ChatPanel
              initialChangeSetId="cs1"
              initialChangeSetSessionId="s1"
              onInitialChangeSetOpened={opened}
            />
          </TooltipProvider>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByRole('region', { name: '改动集审阅' })).toBeTruthy()
    expect(opened).toHaveBeenCalled()
  })

  it('finds text in the conversation with Ctrl+F and clears it with Escape', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    const findInput = screen.getByRole('textbox', { name: '在对话中查找' })
    expect(document.activeElement).toBe(findInput)

    await userEvent.type(findInput, '你好')
    await waitFor(() => expect(screen.getByText('1/2')).toBeTruthy())
    fireEvent.keyDown(findInput, { key: 'Enter' })
    expect(screen.getByText('2/2')).toBeTruthy()

    fireEvent.keyDown(findInput, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '在对话中查找' })).toBeNull())
    // 查找条关闭后焦点回到输入框，接着打字不用再点一下。
    await waitFor(() => expect(document.activeElement).toBe(input()))
  })

  it('shows the new chat page until a session is picked', async () => {
    setup()
    expect(await screen.findByPlaceholderText('有什么可以帮你？')).toBeTruthy()
    expect(screen.queryByText('选择或新建一个会话开始对话')).toBeNull()
  })

  it('opens and closes the session panel from the header on narrow windows', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    const toggle = screen.getByRole('button', { name: '会话信息' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('dialog', { name: '会话信息' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '关闭会话信息' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('opens the home first, then closes tabs one by one back to the home', async () => {
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
          snapshots: [],
          settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
        }),
      },
    })
    await open()
    const toggle = screen.getByRole('button', { name: '会话信息' })
    await userEvent.click(toggle)
    const tabNames = () =>
      within(screen.getByRole('tablist', { name: '会话页面' }))
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('aria-label'))
    expect(tabNames()).toEqual(['首页'])
    expect(screen.getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe('true')

    // 「+」菜单只列出固定入口；改动、概要、计划都在对话里点开。
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).queryByRole('button', { name: '打开改动' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '打开概要' })).toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual([
      '文件',
      '产物',
      'Git',
      '后台',
      '终端',
      '记忆',
    ])
    expect(screen.queryByRole('menuitem', { name: '改动' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '概要' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '计划' })).toBeNull()
    await userEvent.click(await screen.findByRole('menuitem', { name: '文件' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(tabNames()).toEqual(['首页', '文件树'])
    expect(screen.getByRole('tab', { name: '文件树' }).getAttribute('aria-selected')).toBe('true')

    // 关掉当前标签，回到首页。
    await userEvent.click(screen.getByRole('button', { name: '关闭文件树' }))
    expect(tabNames()).toEqual(['首页'])
    expect(screen.getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe('true')

    // 从「+」菜单重新打开文件树，再关掉回到首页。
    await userEvent.click(screen.getByRole('button', { name: '打开其他面板' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '文件' }))
    expect(tabNames()).toEqual(['首页', '文件树'])
    expect(screen.getByRole('tab', { name: '文件树' }).getAttribute('aria-selected')).toBe('true')

    await userEvent.click(screen.getByRole('button', { name: '关闭文件树' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(tabNames()).toEqual(['首页'])

    // 从「+」菜单打开终端再关闭，覆盖终端标签关闭分支
    await userEvent.click(screen.getByRole('button', { name: '打开其他面板' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '终端' }))
    expect(tabNames()).toEqual(['首页', '终端'])
    await userEvent.click(screen.getByRole('button', { name: '关闭终端' }))
    expect(tabNames()).toEqual(['首页'])
    expect(screen.getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe('true')
    expect(within(panel).getByText('工作台')).toBeTruthy()
  })

  it('opens files in their own tabs and keeps the file tree while switching', async () => {
    const rootEntries = [
      { path: 'src', name: 'src', kind: 'dir' as const, hidden: false },
      { path: 'notes.txt', name: 'notes.txt', kind: 'file' as const, hidden: false },
    ]
    const { open, store, request } = setup({
      history: HISTORY,
      handlers: {
        'fs.list': (params: { path?: string }) => ({
          entries:
            params.path === 'src'
              ? [{ path: 'src/inner.ts', name: 'inner.ts', kind: 'file', hidden: false }]
              : rootEntries,
          truncated: false,
        }),
        'fs.read': () => ({ content: { kind: 'text', text: 'notes\n' } }),
      },
    })
    await open()
    installFileBridge(request)
    act(() =>
      store.setState({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
    )
    await showPanel()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await userEvent.click(within(panel).getByRole('button', { name: '打开文件树' }))
    await waitFor(() => expect(within(panel).getByText('notes.txt')).toBeTruthy())

    const treeRow = (name: string) =>
      within(panel)
        .getAllByText(name)
        .map((element) => element.closest('li'))
        .find((row) => row !== null) as HTMLElement
    const tabNames = () =>
      within(screen.getByRole('tablist', { name: '会话页面' }))
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('aria-label'))

    await userEvent.click(within(treeRow('notes.txt')!).getByText('notes.txt'))
    expect(tabNames()).toEqual(['首页', '文件树', 'notes.txt'])
    expect(screen.getByRole('tab', { name: 'notes.txt' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    // 文件树被藏起来后，焦点落到刚打开的文件标签上。
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'notes.txt' })),
    )
    expect(screen.getByRole('region', { name: '文件预览：notes.txt' }).textContent).toContain(
      'notes',
    )

    await userEvent.click(screen.getByRole('tab', { name: '文件树' }))
    await userEvent.click(within(treeRow('src')).getByRole('button', { name: '展开目录' }))
    await waitFor(() => expect(within(panel).getByText('inner.ts')).toBeTruthy())

    await userEvent.click(within(treeRow('inner.ts')!).getByText('inner.ts'))
    expect(tabNames()).toEqual(['首页', '文件树', 'notes.txt', 'src/inner.ts'])
    await userEvent.click(screen.getByRole('tab', { name: '文件树' }))
    // 树没有卸载：展开过的目录和里面的文件还在。
    expect(
      within(panel)
        .getAllByText('inner.ts')
        .some((element) => element.closest('li') !== null),
    ).toBe(true)

    // 再点同一个文件只激活已有标签，不重复创建。
    await userEvent.click(within(treeRow('notes.txt')!).getByText('notes.txt'))
    expect(tabNames()).toEqual(['首页', '文件树', 'notes.txt', 'src/inner.ts'])
    await userEvent.click(screen.getByRole('button', { name: '关闭notes.txt' }))
    expect(tabNames()).toEqual(['首页', '文件树', 'src/inner.ts'])
  })

  it('renames and deletes open file tabs from the tree', async () => {
    const entries = [{ path: 'notes.txt', name: 'notes.txt', kind: 'file' as const, hidden: false }]
    const { open, store, request } = setup({
      history: HISTORY,
      handlers: {
        'fs.list': () => ({ entries, truncated: false }),
        'fs.read': () => ({ content: { kind: 'text', text: 'notes\n' } }),
        'fs.rename': () => {
          entries[0] = { ...entries[0]!, path: 'renamed.txt', name: 'renamed.txt' }
          return { path: 'renamed.txt' }
        },
        'fs.delete': () => {
          entries.splice(0)
          return {}
        },
      },
    })
    await open()
    installFileBridge(request)
    act(() =>
      store.setState({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
    )
    await showPanel()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await userEvent.click(within(panel).getByRole('button', { name: '打开文件树' }))
    await userEvent.click(await within(panel).findByText('notes.txt'))
    expect(screen.getByRole('tab', { name: 'notes.txt' })).toBeTruthy()

    const row = () =>
      within(panel)
        .getAllByText('notes.txt')
        .map((el) => el.closest('li'))
        .find((item) => item !== null)!
    await userEvent.click(row()!.querySelector('button[aria-label="文件操作"]') as HTMLElement)
    await userEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
    const input = await screen.findByLabelText('名称')
    await userEvent.clear(input)
    await userEvent.type(input, 'renamed.txt')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'renamed.txt' })).toBeTruthy())
    expect(screen.queryByRole('tab', { name: 'notes.txt' })).toBeNull()

    const renamed = () =>
      within(panel)
        .getAllByText('renamed.txt')
        .map((el) => el.closest('li'))
        .find((item) => item !== null)!
    await userEvent.click(renamed()!.querySelector('button[aria-label="文件操作"]') as HTMLElement)
    await userEvent.click(await screen.findByRole('menuitem', { name: '删除' }))
    await userEvent.click(await screen.findByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'renamed.txt' })).toBeNull())
  })

  it('keeps line targets and tabs in sync when a directory is renamed and deleted', async () => {
    // 宽屏下工作台常驻，点消息里的路径不会把对话列遮住。
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    type Entry = { path: string; name: string; kind: 'dir' | 'file'; hidden: boolean }
    const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')
    const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`)
    const remap = (path: string, from: string, to: string) =>
      under(path, from) ? `${to}${path.slice(from.length)}` : path
    const entries: Entry[] = [
      { path: 'src', name: 'src', kind: 'dir', hidden: false },
      { path: 'src/inner.ts', name: 'inner.ts', kind: 'file', hidden: false },
      { path: 'docs', name: 'docs', kind: 'dir', hidden: false },
      { path: 'docs/notes.md', name: 'notes.md', kind: 'file', hidden: false },
    ]
    const { open, store, request } = setup({
      history: [
        created('修复登录'),
        runCreated(2),
        userMessage(3, 'm1', '你好'),
        ev(4, 'turn.started', {}),
        state(5, 'idle', 'thinking'),
        completed(6, 'm2', '参考 `src/inner.ts:12` 与 `docs/notes.md:5`'),
        ev(7, 'turn.completed', { durationMs: 10 }),
        state(8, 'thinking', 'completed'),
      ],
      handlers: {
        'fs.list': (params: { path?: string }) => ({
          entries: entries.filter((entry) => parentOf(entry.path) === (params.path ?? '')),
          truncated: false,
        }),
        'fs.read': () => ({ content: { kind: 'text', text: 'content\n' } }),
        'fs.exists': (params: { paths: string[] }) => ({
          resolved: Object.fromEntries(
            params.paths
              .filter((path) => entries.some((entry) => entry.path === path))
              .map((path) => [path, path]),
          ),
        }),
        'fs.rename': (params: { from: string; to: string }) => {
          entries.splice(
            0,
            entries.length,
            ...entries.map((entry) => {
              const path = remap(entry.path, params.from, params.to)
              return { ...entry, path, name: path.split('/').at(-1)! }
            }),
          )
          return { path: params.to }
        },
        'fs.delete': (params: { path: string }) => {
          for (let i = entries.length - 1; i >= 0; i--) {
            if (under(entries[i]!.path, params.path)) entries.splice(i, 1)
          }
          return {}
        },
      },
    })
    await open()
    installFileBridge(request)
    act(() =>
      store.setState({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
      }),
    )

    // 消息里的行内路径带行号：打开时记下定位行。
    await userEvent.click(await screen.findByRole('button', { name: 'src/inner.ts:12' }))
    await userEvent.click(await screen.findByRole('button', { name: 'docs/notes.md:5' }))
    const tabNames = () =>
      within(screen.getByRole('tablist', { name: '会话页面' }))
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('aria-label'))
    expect(tabNames()).toEqual(['首页', 'src/inner.ts', 'docs/notes.md'])

    const panel = screen.getByRole('complementary', { name: '会话信息' })
    await userEvent.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '文件' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    const treeRow = (name: string) =>
      within(panel)
        .getAllByText(name)
        .filter((element) => element.closest('[role="tab"]') === null)
        .map((element) => element.closest('li'))
        .find((row) => row !== null) ?? undefined
    await userEvent.click(screen.getByRole('tab', { name: '文件树' }))
    await userEvent.click(within(treeRow('src')!).getByRole('button', { name: '展开目录' }))
    await waitFor(() => expect(treeRow('inner.ts')).toBeTruthy())

    // 在文件树页重命名目录：不相关的标签与行号保持不变，范围内的跟着改。
    await userEvent.click(
      treeRow('src')!.querySelector('button[aria-label="文件操作"]') as HTMLElement,
    )
    await userEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
    const input = await screen.findByLabelText('名称')
    await userEvent.clear(input)
    await userEvent.type(input, 'lib')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('fs.rename', {
        projectId: 'p1',
        from: 'src',
        to: 'lib',
      }),
    )
    await waitFor(() => expect(screen.getByRole('tab', { name: 'lib/inner.ts' })).toBeTruthy())
    expect(tabNames()).toEqual(['首页', 'lib/inner.ts', 'docs/notes.md', '文件树'])

    // 删除整个目录：目录下的文件标签关闭，其他文件标签与行号保留。
    await userEvent.click(within(treeRow('lib')!).getByRole('button', { name: '展开目录' }))
    await waitFor(() => expect(treeRow('inner.ts')).toBeTruthy())
    await userEvent.click(
      treeRow('lib')!.querySelector('button[aria-label="文件操作"]') as HTMLElement,
    )
    await userEvent.click(await screen.findByRole('menuitem', { name: '删除' }))
    await userEvent.click(await screen.findByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'lib/inner.ts' })).toBeNull())
    expect(tabNames()).toEqual(['首页', 'docs/notes.md', '文件树'])

    // 关闭非当前标签：只移除这个标签，不切换当前页面。
    await userEvent.click(screen.getByRole('button', { name: '关闭notes.md' }))
    expect(tabNames()).toEqual(['首页', '文件树'])
  })

  it('opens the sub-agent panel from the /delegation command', async () => {
    const { open, store } = setup({
      history: HISTORY,
      handlers: {
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'c1', generatedAt: 1, runs: [] },
          snapshots: [],
          settings: { projectPath: '/work', workspacePath: '/work', permissionRules: [] },
        }),
      },
    })
    await open()
    const base = store.getState().views.s1!
    act(() =>
      store.setState({
        views: {
          s1: {
            ...base,
            delegations: [
              {
                childRunId: 'c1',
                parentRunId: 'r1',
                agent: { id: 'builtin.reviewer', version: 1 },
                task: '补测试',
                workspace: 'shared',
                workspacePath: undefined,
                budget: undefined,
                turnId: undefined,
                createdAt: 1,
                completed: undefined,
              },
            ],
          },
        },
      }),
    )
    await userEvent.type(screen.getByLabelText('输入消息'), '/delegation{Enter}')
    expect(screen.getByRole('tab', { name: '委派' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('region', { name: '委派' })).toBeTruthy()
  })

  const notesChange = {
    changeId: 'ch1',
    path: 'notes.txt',
    kind: 'modify' as const,
    status: 'pending' as const,
    turnId: 't1',
    hunks: [],
    added: 1,
    removed: 1,
    createdAt: 1,
  }

  const nestedChange = { ...notesChange, path: 'src/notes.txt' }

  /** 带路径的行内引用才可点：`src/notes.txt` / `src/notes.txt:12`。 */
  const mentionHistory = (body: string): EventEnvelope[] => [
    created('修复登录'),
    runCreated(2),
    userMessage(3, 'm1', '你好'),
    ev(4, 'turn.started', {}),
    state(5, 'idle', 'thinking'),
    completed(6, 'm2', body),
    ev(7, 'turn.completed', { durationMs: 10 }),
    state(8, 'thinking', 'completed'),
  ]

  it('opens a file with session changes in the changes view and can switch to preview', async () => {
    const { open, store, request } = setup({
      history: HISTORY,
      handlers: {
        'fs.list': () => ({
          entries: [{ path: 'notes.txt', name: 'notes.txt', kind: 'file', hidden: false }],
          truncated: false,
        }),
        'fs.read': () => ({ content: { kind: 'text', text: 'new\n' } }),
        'changes.content': () => ({
          before: { kind: 'text', text: 'old\n' },
          after: { kind: 'text', text: 'new\n' },
        }),
      },
    })
    await open()
    installFileBridge(request)
    act(() =>
      store.setState({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
        changes: { s1: [notesChange] },
      }),
    )
    await showPanel()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await userEvent.click(within(panel).getByRole('button', { name: '打开文件树' }))
    await userEvent.click(await within(panel).findByText('notes.txt'))
    const region = screen.getByRole('region', { name: '文件改动：notes.txt' })
    await waitFor(() => expect(region.textContent).toContain('new'))

    await userEvent.click(screen.getByRole('radio', { name: '预览' }))
    const preview = await screen.findByRole('region', { name: '文件预览：notes.txt' })
    await waitFor(() => expect(preview.textContent).toContain('new'))
  })

  it('keeps line-targeted opens in preview even when the file has changes', async () => {
    const { open, store, request } = setup({
      history: mentionHistory('见 `src/notes.txt:12`'),
      handlers: {
        'fs.read': () => ({ content: { kind: 'text', text: 'new\n' } }),
        'fs.exists': (params: { paths: string[] }) => ({
          resolved: Object.fromEntries(params.paths.map((path) => [path, path])),
        }),
        'changes.content': () => ({
          before: { kind: 'text', text: 'old\n' },
          after: { kind: 'text', text: 'new\n' },
        }),
      },
    })
    await open()
    installFileBridge(request)
    act(() =>
      store.setState({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
        changes: { s1: [nestedChange] },
      }),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'src/notes.txt:12' }))
    expect(screen.getByRole('region', { name: '文件预览：src/notes.txt' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '文件改动：src/notes.txt' })).toBeNull()
  })

  it('drops an explicit file view when the file is deleted and reopened', async () => {
    const entries = [{ path: 'src/notes.txt', name: 'notes.txt', kind: 'file' as const }]
    const { open, store, request } = setup({
      history: mentionHistory('见 `src/notes.txt`'),
      handlers: {
        'fs.list': (params: { path?: string }) => ({
          entries:
            params.path === 'src'
              ? entries.map((entry) => ({ ...entry, hidden: false }))
              : [{ path: 'src', name: 'src', kind: 'dir', hidden: false }],
          truncated: false,
        }),
        'fs.read': () => ({ content: { kind: 'text', text: 'new\n' } }),
        'fs.exists': (params: { paths: string[] }) => ({
          resolved: Object.fromEntries(params.paths.map((path) => [path, path])),
        }),
        'fs.delete': () => {
          entries.splice(0)
          return {}
        },
        'changes.content': () => ({
          before: { kind: 'text', text: 'old\n' },
          after: { kind: 'text', text: 'new\n' },
        }),
      },
    })
    await open()
    installFileBridge(request)
    act(() =>
      store.setState({
        projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
        changes: { s1: [nestedChange] },
      }),
    )
    const mention = await screen.findByRole('button', { name: 'src/notes.txt' })
    await userEvent.click(mention)
    await screen.findByRole('region', { name: '文件改动：src/notes.txt' })
    await userEvent.click(screen.getByRole('radio', { name: '预览' }))
    await screen.findByRole('region', { name: '文件预览：src/notes.txt' })

    await showPanel()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await userEvent.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '文件' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    const [expand] = await within(panel).findAllByRole('button', { name: '展开目录' })
    await userEvent.click(expand!)
    const rowOf = () =>
      [...panel.querySelectorAll('li')].find((item) => item.textContent?.includes('notes.txt')) as
        HTMLElement | undefined
    await waitFor(() => expect(rowOf()).toBeTruthy())
    const row = rowOf()!
    await userEvent.click(row.querySelector('button[aria-label="文件操作"]') as HTMLElement)
    await userEvent.click(await screen.findByRole('menuitem', { name: '删除' }))
    await userEvent.click(await screen.findByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'src/notes.txt' })).toBeNull())

    // 再次从消息里的路径打开：显式选择已被丢弃，重新按有改动默认显示改动。
    await userEvent.click(screen.getByRole('tab', { name: '文件树' }))
    await userEvent.click(mention)
    expect(await screen.findByRole('region', { name: '文件改动：src/notes.txt' })).toBeTruthy()
  })

  it('returns to the home and clears tabs when switching sessions', async () => {
    const { open, store } = setup({ history: HISTORY })
    await open()
    await showPanel()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    await userEvent.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '文件' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(screen.getByRole('tab', { name: '文件树' })).toBeTruthy()

    act(() =>
      store.setState({
        activeSessionId: 's2',
        views: { ...store.getState().views, s2: createSessionView('s2') },
      }),
    )
    const tabs = within(screen.getByRole('tablist', { name: '会话页面' }))
    expect(tabs.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual(['首页'])
    expect(tabs.getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe('true')
    expect(within(panel).getByRole('button', { name: '打开文件树' })).toBeTruthy()
  })

  it('floats the plan progress above the composer while a plan is being carried out', async () => {
    const planContent = {
      goal: '整理设置页',
      files: [],
      steps: [
        { id: 'a', title: '重排入口' },
        { id: 'b', title: '统一间距' },
      ],
      risks: '',
      verification: '',
      markdown: '',
    }
    const { open, emit } = setup({ history: RUNNING })
    await open()
    expect(screen.queryByRole('region', { name: '计划进度' })).toBeNull()
    const base = RUNNING.length
    emit(
      ev(base + 1, 'plan.proposed', { planId: 'pl1', content: planContent }),
      ev(base + 2, 'plan.approved', { planId: 'pl1' }),
      ev(base + 3, 'plan.step.updated', { planId: 'pl1', stepIndex: 0, status: 'done' }),
    )
    const card = await screen.findByRole('region', { name: '计划进度' })
    expect(within(card).getByText('1 / 2')).toBeTruthy()

    // 点目标在右侧打开完整计划。
    await userEvent.click(within(card).getByRole('button', { name: '整理设置页' }))
    expect(screen.getByRole('tab', { name: '计划' }).getAttribute('aria-selected')).toBe('true')

    // 步骤全部做完后卡片消失。
    emit(ev(base + 4, 'plan.step.updated', { planId: 'pl1', stepIndex: 1, status: 'done' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '计划进度' })).toBeNull())
  })

  it('floats the pending plan above the composer until the user decides', async () => {
    const planContent = {
      goal: '整理设置页',
      files: [],
      steps: [{ id: 'a', title: '重排入口' }],
      risks: '',
      verification: '',
      markdown: '',
    }
    const { open, emit } = setup({ history: HISTORY })
    await open()
    expect(screen.queryByRole('region', { name: '待批准的计划' })).toBeNull()
    const base = HISTORY.length
    emit(ev(base + 1, 'plan.proposed', { planId: 'pl1', content: planContent }))
    const bar = await screen.findByRole('region', { name: '待批准的计划' })
    expect(within(bar).getByText('整理设置页')).toBeTruthy()
    expect(within(bar).getByRole('button', { name: '批准执行' })).toBeTruthy()
    expect(within(bar).getByRole('button', { name: '取消' })).toBeTruthy()
    // 浮动面板与输入框高度由 ResizeObserver 写入 paddingBottom，消息末尾不被盖住。
    const content = document.querySelector('[class*="max-w-[840px]"]') as HTMLElement | null
    expect(content?.style.paddingBottom).toMatch(/px$/)

    emit(ev(base + 2, 'plan.rejected', { planId: 'pl1' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '待批准的计划' })).toBeNull())
    expect(content?.style.paddingBottom).toMatch(/px$/)
  })

  it('shows an ad-hoc task list in the chat column, not above the composer (ADR-0038)', async () => {
    const { open, emit } = setup({ history: RUNNING })
    await open()
    const base = RUNNING.length
    emit(
      ev(base + 1, 'tasklist.created', {
        listId: 'tl1',
        title: '修测试',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '读用例' },
          { itemId: 'b', title: '改代码' },
        ],
      }),
      ev(base + 2, 'tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
    )
    const card = await screen.findByRole('region', { name: '任务进度' })
    expect(within(card).getByText('修测试')).toBeTruthy()
    expect(within(card).getByText('1 / 2')).toBeTruthy()
    // 临时列表没有计划可打开。
    expect(within(card).queryByRole('button', { name: '修测试' })).toBeNull()
    const column = document.querySelector('[class*="max-w-[840px]"]')
    const composerShell = document.querySelector('[class*="max-w-[880px]"]')
    expect(column?.contains(card)).toBe(true)
    expect(composerShell?.contains(card)).toBe(false)
    expect(within(card).getByText('读用例')).toBeTruthy()
    expect(within(card).getByText('改代码')).toBeTruthy()

    emit(ev(base + 3, 'tasklist.item.updated', { listId: 'tl1', itemId: 'b', status: 'done' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '任务进度' })).toBeNull())
  })

  it('hides the live task list when a run stops and brings it back on the next run', async () => {
    const { open, emit, store } = setup({ history: RUNNING })
    await open()
    const base = RUNNING.length
    emit(
      ev(base + 1, 'tasklist.created', {
        listId: 'tl1',
        title: '修测试',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '读用例' },
          { itemId: 'b', title: '改代码' },
        ],
      }),
      ev(base + 2, 'tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
      ev(base + 3, 'tasklist.item.updated', { listId: 'tl1', itemId: 'b', status: 'in_progress' }),
    )
    const card = await screen.findByRole('region', { name: '任务进度' })
    expect(within(card).getByText('执行中')).toBeTruthy()

    emit(
      ev(base + 4, 'turn.aborted', { reason: 'user' }, 't2'),
      state(base + 5, 'thinking', 'interrupted'),
      ev(base + 6, 'tasklist.item.updated', { listId: 'tl1', itemId: 'b', status: 'pending' }),
    )
    await waitFor(() => expect(screen.queryByRole('region', { name: '任务进度' })).toBeNull())

    act(() => {
      store.setState({ awaitingTurn: { s1: true } })
    })
    const again = await screen.findByRole('region', { name: '任务进度' })
    expect(within(again).getByText('1 / 2')).toBeTruthy()
    expect(within(again).getByText('执行中')).toBeTruthy()
    expect(within(again).queryByText('进行中')).toBeNull()
  })

  it('relives and relocates the task list to the message tail after a mid-run user message', async () => {
    const { open, emit } = setup({ history: RUNNING })
    await open()
    const base = RUNNING.length
    emit(
      ev(base + 1, 'tasklist.created', {
        listId: 'tl1',
        title: '修测试',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '读用例' },
          { itemId: 'b', title: '改代码' },
        ],
      }),
    )
    const card = await screen.findByRole('region', { name: '任务进度' })
    emit(
      ev(base + 2, 'message.user', { messageId: 'm4', content: text('再加一项：补测试') }, 't2'),
      ev(base + 3, 'tasklist.items.revised', {
        listId: 'tl1',
        items: [
          { itemId: 'a', title: '读用例' },
          { itemId: 'b', title: '改代码' },
          { itemId: 'c', title: '补测试' },
        ],
      }),
    )
    await waitFor(() => expect(within(card).getByText('补测试')).toBeTruthy())
    expect(within(card).getByText('0 / 3')).toBeTruthy()
    expect(screen.getAllByRole('region', { name: '任务进度' })).toHaveLength(1)
    const userBubble = screen.getByText('再加一项：补测试')
    expect(userBubble.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('closes the overlay with the backdrop or Esc and returns focus to the toggle', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    const toggle = screen.getByRole('button', { name: '会话信息' })

    await userEvent.click(toggle)
    expect(screen.getByRole('dialog', { name: '会话信息' })).toBeTruthy()
    fireEvent.click(screen.getByTestId('session-panel-overlay'))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)

    await userEvent.click(toggle)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)
  })

  it('leaves Escape to an open menu before closing the overlay', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    const toggle = screen.getByRole('button', { name: '会话信息' })
    await userEvent.click(toggle)

    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.append(menu)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    menu.remove()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('ignores an initial change set for another session', async () => {
    const request = vi.fn(async () => ({}))
    const store = createSessionStore({
      ready: () => Promise.resolve(),
      request,
      on: () => () => {},
    } as unknown as MainApi)
    store.setState({
      activeSessionId: 's1',
      sessions: [summary('修复登录')],
      views: { s1: createSessionView('s1') },
      awaitingTurn: {},
      changes: {},
      changeSets: {},
      changeSetDetails: {},
      changeSetLoading: {},
      changeSetErrors: {},
    })
    const opened = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <TooltipProvider>
            <ChatPanel
              initialChangeSetId="cs1"
              initialChangeSetSessionId="s2"
              onInitialChangeSetOpened={opened}
            />
          </TooltipProvider>
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.queryByRole('region', { name: '改动集审阅' })).toBeNull()
    expect(opened).not.toHaveBeenCalled()
  })

  it('announces waiting approval instead of running while the turn is awaiting', async () => {
    const history = [
      ...HISTORY,
      state(9, 'completed', 'thinking'),
      state(10, 'thinking', 'tooling'),
      state(11, 'tooling', 'awaiting_approval'),
    ]
    const { open, store } = setup({ history })
    await open()
    act(() => store.setState({ awaitingTurn: { s1: true } }))
    expect(screen.getByRole('status').textContent).toBe('等待审批')
  })

  it('announces waiting for input when a question is pending', async () => {
    const { open, store } = setup({ history: HISTORY })
    await open()
    act(() =>
      store.setState({
        awaitingTurn: { s1: true },
        questions: {
          s1: [
            {
              questionId: 'q1',
              toolCallId: 'tc1',
              questions: [
                {
                  id: 'a',
                  question: '选哪个？',
                  options: [{ label: 'A' }, { label: 'B' }],
                },
              ],
            },
          ],
        },
      }),
    )
    expect(screen.getByRole('status').textContent).toBe('等待你的回答')
  })

  it('offers a back-to-bottom button while running and scrolled up', async () => {
    const { open } = setup({ history: RUNNING })
    await open()
    const scroller = screen
      .getByRole('list', { name: '消息' })
      .closest('.overflow-y-auto') as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    scroller.scrollTop = 100
    act(() => {
      scroller.dispatchEvent(new Event('scroll'))
    })

    const button = screen.getByRole('button', { name: '回到底部' })
    // 运行中且不在底部时，按钮上有一个脉冲小点。
    expect(button.querySelector('.animate-pulse')).not.toBeNull()
    const column = scroller.firstElementChild as HTMLElement
    expect(column.className).not.toMatch(/pr-14/)
    expect(column.className).toMatch(/\bpr-5\b/)
    const composerShell = document.querySelector('[class*="max-w-[880px]"]') as HTMLElement | null
    expect(composerShell?.contains(button)).toBe(true)
    expect(button.className).toMatch(/left-1\/2/)
    expect(button.className).toMatch(/-translate-x-1\/2/)
    expect(button.parentElement?.contains(input())).toBe(true)
    await userEvent.click(button)
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull()
  })

  it('keeps scroll-to-bottom hidden while wheel-scrolling inside the in-chat task list', () => {
    const items = Array.from({ length: 10 }, (_, index) => {
      const status = index < 7 ? 'done' : index === 7 ? 'in_progress' : 'pending'
      return { itemId: `i${index}`, title: `任务 ${index + 1}`, status }
    })
    let view = reduceSessionEvents(createSessionView('s1'), RUNNING)
    view = reduceSessionEvents(view, [
      ev(RUNNING.length + 1, 'tasklist.created', {
        listId: 'tl1',
        title: '交互与可访问性修复批次',
        source: 'ad_hoc',
        items,
      }),
    ])
    renderActiveChat(() => ({}), view)
    const scroller = screen
      .getByRole('list', { name: '消息' })
      .closest('.overflow-y-auto') as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    scroller.scrollTop = 900
    act(() => {
      scroller.dispatchEvent(new Event('scroll'))
    })

    const list = within(screen.getByRole('region', { name: '任务进度' })).getByRole('list')
    list.style.overflowY = 'auto'
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 480 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 220 })
    list.scrollTop = 120

    const wheelEvent = new Event('wheel', { bubbles: true }) as WheelEvent
    Object.defineProperty(wheelEvent, 'deltaY', { value: -40 })
    Object.defineProperty(wheelEvent, 'target', { value: list })
    act(() => {
      scroller.dispatchEvent(wheelEvent)
    })
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull()
  })

  it('renders the scroll-to-bottom control centered above the composer when visible', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    const scroller = screen
      .getByRole('list', { name: '消息' })
      .closest('.overflow-y-auto') as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    scroller.scrollTop = 100
    act(() => {
      scroller.dispatchEvent(new Event('scroll'))
    })

    const button = screen.getByRole('button', { name: '回到底部' })
    const composer = input()
    expect(button.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(button.className).toMatch(/bottom-full/)
    expect(button.parentElement?.className).toMatch(/\brelative\b/)
  })

  it('hides the back-to-bottom button while a floating card sits above the composer', async () => {
    const { open, store } = setup({ history: RUNNING })
    await open()
    const scroller = screen
      .getByRole('list', { name: '消息' })
      .closest('.overflow-y-auto') as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    scroller.scrollTop = 100
    act(() => {
      scroller.dispatchEvent(new Event('scroll'))
    })
    expect(screen.getByRole('button', { name: '回到底部' })).toBeTruthy()

    // 提问卡片浮出时让位，避免两个浮层叠在一起。
    act(() => {
      store.setState({
        awaitingTurn: { s1: true },
        questions: {
          s1: [
            {
              questionId: 'q1',
              toolCallId: 'tc1',
              questions: [{ id: 'a', question: '选哪个？', options: [{ label: 'A' }] }],
            },
          ],
        },
      })
    })
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull()
  })

  it('keeps composer-adjacent floating cards inset to the composer content edges', async () => {
    const { open, store } = setup({ history: HISTORY })
    await open()
    act(() => {
      store.setState({
        awaitingTurn: { s1: true },
        questions: {
          s1: [
            {
              questionId: 'q1',
              toolCallId: 'tc1',
              questions: [{ id: 'a', question: '选哪个？', options: [{ label: 'A' }] }],
            },
          ],
        },
      })
    })

    const composerShell = document.querySelector('[class*="max-w-[880px]"]') as HTMLElement | null
    expect(composerShell?.className).toMatch(/\bpx-5\b/)
    expect(composerShell?.className).toMatch(/min-\[1200px\]:px-8/)

    const floatStack = document.querySelector('[data-composer-float-stack]') as HTMLElement | null
    expect(floatStack).not.toBeNull()
    // absolute 必须复用外壳的左右边距；inset-x-0 会盖住 padding，比输入框更宽。
    expect(floatStack?.className).toMatch(/\binset-x-5\b/)
    expect(floatStack?.className).toMatch(/min-\[1200px\]:inset-x-8/)
    expect(floatStack?.className).not.toMatch(/\binset-x-0\b/)
    expect(composerShell?.contains(floatStack)).toBe(true)
    expect(composerShell?.contains(screen.getByRole('region', { name: '需要你回答' }))).toBe(true)

    // 任务进度在 840px 消息列，不应出现在 composer 外壳里。
    expect(composerShell?.querySelector('[data-chat-task-progress]')).toBeNull()
    expect(composerShell?.querySelector('[class*="rounded-dialog"]')).toBeTruthy()
  })

  it('resets the panel preference when crossing the 1440px dock breakpoint', async () => {
    let wide = false
    const listeners = new Set<() => void>()
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query.includes('min-width') ? wide : false
      },
      addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
    }))
    const { open } = setup({ history: HISTORY })
    await open()
    const toggle = screen.getByRole('button', { name: '会话信息' })

    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('dialog', { name: '会话信息' })).toBeTruthy()

    act(() => {
      wide = true
      listeners.forEach((listener) => listener())
    })
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'))
    expect(screen.getByRole('complementary', { name: '会话信息' })).toBeTruthy()

    act(() => {
      wide = false
      listeners.forEach((listener) => listener())
    })
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'))
    expect(screen.getByRole('dialog', { hidden: true })).toBeTruthy()
  })

  it('opens this turn’s changes from the header', async () => {
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'changes.list': () => ({
          changes: [
            {
              changeId: 'c1',
              path: 'src/app.ts',
              kind: 'modify',
              status: 'pending',
              turnId: 't1',
              hunks: [],
              added: 3,
              removed: 1,
              createdAt: 1,
            },
          ],
        }),
      },
    })
    await open()

    await userEvent.click(await screen.findByRole('button', { name: '本轮 1 个文件 +3 −1' }))
    expect(screen.getByRole('dialog', { name: '会话信息' })).toBeTruthy()
  })

  it('colors top-bar turn change counts and fades a zero side', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'changes.list': () => ({
          changes: [
            {
              changeId: 'c1',
              path: 'src/app.ts',
              kind: 'modify',
              status: 'pending',
              turnId: 't1',
              hunks: [],
              added: 5,
              removed: 0,
              createdAt: 1,
            },
          ],
        }),
      },
    })
    await open()
    const btn = await screen.findByRole('button', { name: '本轮 1 个文件 +5 −0' })
    expect(btn.getAttribute('aria-label')).toBe('本轮 1 个文件 +5 −0')
    expect(within(btn).getByText('本轮 1 个文件')).toBeTruthy()
    expect(within(btn).getByText('+5').className).toMatch(/\btext-add-fg\b/)
    expect(within(btn).getByText('−0').className).toMatch(/\btext-faint\b/)
  })

  it('uses the English turn-change label with colored counts', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const { open } = setup({
      locale: 'en-US',
      history: HISTORY,
      handlers: {
        'changes.list': () => ({
          changes: [
            {
              changeId: 'c1',
              path: 'src/app.ts',
              kind: 'modify',
              status: 'pending',
              turnId: 't1',
              hunks: [],
              added: 3,
              removed: 1,
              createdAt: 1,
            },
          ],
        }),
      },
    })
    await open()
    const btn = await screen.findByRole('button', { name: '1 files this turn +3 −1' })
    expect(within(btn).getByText('1 files this turn')).toBeTruthy()
    expect(within(btn).getByText('+3').className).toMatch(/\btext-add-fg\b/)
    expect(within(btn).getByText('−1').className).toMatch(/\btext-del-fg\b/)
  })

  it('starts with the session panel open on wide windows and can collapse it', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const { open } = setup({ history: HISTORY })
    await open()
    const toggle = screen.getByRole('button', { name: '会话信息' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('shows a mark when this turn loaded AGENTS.md and drops it on the next turn', async () => {
    const agentsMd = { sha256: 'a'.repeat(64), bytes: 4, truncated: false, lines: 2 }
    const { open, emit } = setup({
      history: HISTORY.map((event) =>
        event.type === 'turn.started' ? { ...event, payload: { context: { agentsMd } } } : event,
      ),
    })
    await open()
    expect(screen.getByLabelText('已加载项目说明 AGENTS.md（2 行）')).toBeTruthy()
    emit(
      ev(9, 'message.user', { messageId: 'm3', content: text('继续') }, 't2'),
      ev(10, 'turn.started', {}, 't2'),
    )
    expect(screen.queryByLabelText(/已加载项目说明/)).toBeNull()
  })

  it('shows a compaction divider that expands to the summary, and the omission note once', async () => {
    const { open } = setup({
      history: [
        ...HISTORY,
        ev(9, 'context.compacted', {
          summary: '只剩目标',
          coversTurns: ['t1', 't1'],
          tokensAfter: 12,
        }),
        ev(10, 'context.compacted', {
          summary: '',
          coversTurns: ['t1', 't1'],
          degraded: true,
          omittedToolCallIds: ['c1'],
        }),
      ],
    })
    await open()
    expect(messages().slice(0, 2)).toEqual(['你你好', '助手a你好！'])
    expect(screen.getByRole('button', { name: /较早的对话已压缩/ })).toBeTruthy()
    expect(screen.getByText('较早的工具输出已省略，以腾出上下文。')).toBeTruthy()
    expect(screen.queryByText('只剩目标')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /较早的对话已压缩/ }))
    expect(screen.getByText('只剩目标')).toBeTruthy()
  })

  it('sends /compact as a compaction, not a user message', async () => {
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'session.compact': () => ({ compacted: true }) },
    })
    await open()
    await userEvent.type(input(), '/compact{Enter}')
    expect(request).toHaveBeenCalledWith('session.compact', { sessionId: 's1' })
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())
    expect(input().value).toBe('')
  })

  it('shows the replayed history of the selected session', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    expect(request).toHaveBeenCalledWith('session.subscribe', { sessionId: 's1', afterSeq: 0 })
    expect(screen.getByRole('heading', { level: 2, name: '修复登录' })).toBeTruthy()
    expect(messages()).toEqual(['你你好', '助手a你好！'])
    expect(stopButton()).toBeNull()
  })

  it('shows turn actions with copy and no model or token text (M2-03)', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const history = [
      ...HISTORY.slice(0, 6),
      ev(7, 'usage.reported', { model, usage: { inputTokens: 1200, outputTokens: 34 } }),
      ev(8, 'turn.completed', { durationMs: 10 }),
    ]
    const { open } = setup({ history })
    await open()
    const copy = await screen.findByRole('button', { name: '复制本轮回复' })
    // 页脚只留动作：不再显示模型名与 token 数。
    expect(within(copy.parentElement!).queryByText('fake-1')).toBeNull()
    expect(within(copy.parentElement!).queryByText(/tokens/)).toBeNull()
    fireEvent.click(copy)
    expect(writeText).toHaveBeenCalledWith('你好！')
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy()
  })

  it('uses the list entry until the subscription returns', async () => {
    let replay!: (value: { events: EventEnvelope[]; lastSeq: number }) => void
    const { store } = setup({
      title: '',
      status: 'running',
      handlers: { 'session.subscribe': () => new Promise((resolve) => (replay = resolve)) },
    })
    const [item] = await screen.findAllByRole('listitem')
    await userEvent.click(within(item!).getAllByRole('button')[0]!)
    expect(screen.getByRole('heading', { level: 2, name: '未命名会话' })).toBeTruthy()
    // 订阅返回前没有消息：只显示空状态引导，列表里没有消息条目。
    expect(screen.getByText('开始一个新任务')).toBeTruthy()
    expect(messages()).toEqual([])

    await act(async () => replay({ events: [created('新标题')], lastSeq: 1 }))
    expect(store.getState().views.s1?.lastSeq).toBe(1)
    expect(screen.getByRole('heading', { level: 2, name: '新标题' })).toBeTruthy()
  })

  it('streams the live reply and replaces it with the completed message once', async () => {
    const { open, emit } = setup({ history: RUNNING })
    await open()
    // 发送与停止共用同一个按钮：运行中它是停止，不再单独出现发送键
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
    expect(stopButton()).toBeTruthy()

    emit(
      ev(12, 'message.reasoning.delta', { messageId: 'm4', text: '想想' }, 't2'),
      ev(13, 'message.assistant.delta', { messageId: 'm4', text: '好的' }, 't2'),
      ev(14, 'message.assistant.delta', { messageId: 'm4', text: '，' }, 't2'),
    )
    const live = screen
      .getByRole('list', { name: '消息' })
      .querySelector('[data-stream-item][aria-busy="true"]')
    expect(live).not.toBeNull()
    expect(live!.textContent).toBe('助手a好的，')

    emit(state(15, 'thinking', 'tooling'))

    const done = ev(
      17,
      'message.assistant.completed',
      {
        messageId: 'm4',
        content: [
          ...text('好的，\n你好！'),
          { type: 'image', blobRef: 'b1', mimeType: 'image/png' },
        ],
        reasoning: { text: '想想', providerId: 'fake' },
        toolCalls: [{ id: 'c1', name: 'read_file', input: {} }],
        model,
      },
      't2',
    )
    emit(
      state(16, 'tooling', 'thinking'),
      done,
      ev(18, 'turn.completed', { durationMs: 10 }, 't2'),
      state(19, 'thinking', 'completed'),
    )
    // 补发与实时重叠：重复的事件被忽略
    emit(done)
    expect(messages()).toEqual([
      '你你好',
      '助手a你好！',
      '你再说一次',
      '助手a好的，\n你好！[图片]',
      '助手读取 {}思考想想想想读取 {}等待执行',
    ])
    expect(screen.queryByRole('listitem', { busy: true })).toBeNull()
    expect(stopButton()).toBeNull()
  })

  it('sends with Enter, keeps Shift+Enter and composition for editing', async () => {
    const { request, open, emit } = setup({ history: HISTORY })
    await open()
    expect(sendButton()!.disabled).toBe(true)

    await userEvent.type(input(), '第一行{Shift>}{Enter}{/Shift}第二行')
    expect(input().value).toBe('第一行\n第二行')
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())

    await userEvent.type(input(), '{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('第一行\n第二行'),
    })
    expect(input().value).toBe('')

    emit(userMessage(9, 'm3', '第一行\n第二行'), ev(10, 'turn.started', {}, 't2'))
    expect(messages().at(-1)).toBe('你第一行\n第二行')
    emit(ev(11, 'turn.completed', { durationMs: 10 }, 't2'))

    await userEvent.type(input(), '  再来  ')
    await userEvent.click(sendButton()!)
    expect(request).toHaveBeenLastCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('再来'),
    })
  })

  it('用上下键翻历史提示词，并在回到底部时恢复草稿', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()

    // 还没有历史时按上键不动
    fireEvent.keyDown(input(), { key: 'ArrowUp' })
    expect(input().value).toBe('')

    await userEvent.type(input(), '第一条{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.prompt', {
        sessionId: 's1',
        content: text('第一条'),
      }),
    )
    await userEvent.type(input(), '第二条{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenLastCalledWith('session.prompt', {
        sessionId: 's1',
        content: text('第二条'),
      }),
    )
    // 重复发送不会在历史里出现两次
    await userEvent.type(input(), '第二条{Enter}')

    // 光标不在开头时按上键只是移动光标
    await userEvent.type(input(), '草稿')
    fireEvent.keyDown(input(), { key: 'ArrowUp' })
    expect(input().value).toBe('草稿')

    await userEvent.clear(input())
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    expect(input().value).toBe('')

    const arrow = (key: 'ArrowUp' | 'ArrowDown', init: KeyboardEventInit = {}) => {
      input().setSelectionRange(0, 0)
      fireEvent.keyDown(input(), { key, ...init })
    }

    arrow('ArrowUp')
    expect(input().value).toBe('第二条')
    arrow('ArrowUp')
    expect(input().value).toBe('第一条')
    arrow('ArrowUp')
    expect(input().value).toBe('第一条')
    arrow('ArrowDown')
    expect(input().value).toBe('第二条')
    arrow('ArrowDown')
    expect(input().value).toBe('')

    // 编辑后历史位置重置，下键不再翻动
    arrow('ArrowUp')
    expect(input().value).toBe('第二条')
    await userEvent.type(input(), 'X')
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    expect(input().value).toBe('第二条X')

    // 带修饰键时不翻历史
    await userEvent.clear(input())
    arrow('ArrowUp', { shiftKey: true })
    arrow('ArrowUp', { ctrlKey: true })
    arrow('ArrowUp', { altKey: true })
    arrow('ArrowUp', { metaKey: true })
    expect(input().value).toBe('')
  })

  it('粘贴带路径的文件时插入引用，忽略没有路径的剪贴板项', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    const withPath = new File(['x'], 'a.ts')
    Object.defineProperty(withPath, 'path', { value: '/work/a.ts' })
    fireEvent.paste(input(), {
      clipboardData: {
        items: [
          { kind: 'string' },
          { kind: 'file', getAsFile: () => null },
          { kind: 'file', getAsFile: () => new File(['x'], 'b.ts') },
          { kind: 'file', getAsFile: () => withPath },
        ],
      },
    })
    expect(input().value).toBe('@a.ts ')

    // 没有 clipboardData 时忽略
    fireEvent.paste(input())
    expect(input().value).toBe('@a.ts ')
  })

  it('suggests files after @, inserts the pick and sends the mentions (ADR-0037)', async () => {
    const search = vi.fn(({ query }: { query: string }) => ({
      entries:
        query === ''
          ? [
              { path: 'src', kind: 'dir' },
              { path: 'README.md', kind: 'file' },
            ]
          : query === 'src/'
            ? [{ path: 'src/app.ts', kind: 'file' }]
            : [],
      truncated: query === 'src/',
    }))
    const { request, open } = setup({ history: HISTORY, handlers: { 'fs.search': search } })
    await open()

    await userEvent.type(input(), '看 @')
    const list = await screen.findByRole('listbox', { name: '引用文件' })
    expect(await within(list).findByText('README.md')).toBeTruthy()
    expect(search).toHaveBeenLastCalledWith({ sessionId: 's1', query: '', limit: 50 })
    expect(input().getAttribute('aria-controls')).toBe('composer-mention-list')

    // Tab 进入文件夹，继续选
    await userEvent.keyboard('{Tab}')
    expect(input().value).toBe('看 @src/')
    expect(await within(screen.getByRole('listbox')).findByText('app.ts')).toBeTruthy()
    expect(screen.getByText('结果太多，只显示前面一部分，继续输入可以缩小范围')).toBeTruthy()
    await userEvent.keyboard('{Enter}')
    expect(input().value).toBe('看 @src/app.ts ')
    expect(screen.queryByRole('listbox', { name: '引用文件' })).toBeNull()
    expect(document.querySelector('[data-token="mention"]')?.textContent).toBe('@src/app.ts')

    // 没有匹配；Esc 关闭后 Enter 正常发送
    await userEvent.type(input(), '和 @zz')
    expect(await screen.findByText('没有匹配的文件或文件夹')).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: '引用文件' })).toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('看 @src/app.ts 和 @zz'),
      mentions: [{ path: 'src/app.ts' }, { path: 'zz' }],
    })
  })

  it('picks a mention with the mouse and closes the list on an outside click', async () => {
    const search = vi.fn(() => ({
      entries: [
        { path: 'docs/a.md', kind: 'file' },
        { path: 'docs/b.md', kind: 'file' },
      ],
      truncated: false,
    }))
    const { open } = setup({ history: HISTORY, handlers: { 'fs.search': search } })
    await open()
    await userEvent.type(input(), '@do')
    const list = await screen.findByRole('listbox', { name: '引用文件' })
    await within(list).findByText('a.md')
    await userEvent.keyboard('{ArrowDown}')
    expect(within(list).getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true')
    expect(input().getAttribute('aria-activedescendant')).toBe('composer-mention-1')
    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    expect(within(list).getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseDown(within(list).getByText('a.md'))
    expect(input().value).toBe('@docs/a.md ')

    await userEvent.type(input(), '@')
    await screen.findByRole('listbox', { name: '引用文件' })
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('listbox', { name: '引用文件' })).toBeNull()
  })

  it('runs a command picked with the mouse and closes the panel on an outside click', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/')
    await screen.findByRole('listbox', { name: '输入指令' })
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull()
    await userEvent.type(input(), 'pla')
    const list = await screen.findByRole('listbox', { name: '输入指令' })
    // 鼠标移过某一行时它成为选中行
    fireEvent.mouseOver(within(list).getAllByRole('option')[0]!)
    expect(within(list).getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseDown(within(list).getAllByRole('option')[0]!)
    expect(planOn()).toBe(true)
    expect(input().value).toBe('')
  })

  it('lists enabled skills after / and sends the chosen one with the task', async () => {
    const skill = {
      name: 'review',
      description: '逐条审查改动',
      sha256: 'a'.repeat(64),
      source: 'user' as const,
      enabled: true,
      pinned: false,
      tokens: { index: 5, pinned: 12 },
      shadowed: false,
      hasScripts: false,
      files: [],
    }
    const { request, store, open } = setup({
      history: HISTORY,
      handlers: {
        'skill.list': () => ({ skills: [skill, { ...skill, name: 'off', enabled: false }] }),
      },
    })
    await open()
    store.setState({
      projects: [{ projectId: 'p1', name: 'demo', path: '/work', createdAt: 1 }],
    })
    await userEvent.type(input(), '/')
    const list = await screen.findByRole('listbox', { name: '输入指令' })
    expect(within(list).getByText('指令')).toBeTruthy()
    expect(within(list).getByText('技能')).toBeTruthy()
    expect(within(list).getByRole('option', { name: /\/review/ })).toBeTruthy()
    expect(within(list).queryByRole('option', { name: /\/off/ })).toBeNull()

    // 先补全成 `/review `，再写任务
    fireEvent.mouseDown(within(list).getByRole('option', { name: /\/review/ }))
    expect(input().value).toBe('/review ')
    expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull()
    await userEvent.type(input(), '看看改动{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('看看改动'),
      skills: [{ name: 'review' }],
    })
  })

  it('suggests agents first after @ and sends the picked one', async () => {
    const { request, store, open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({
          agents: [
            {
              agentId: 'user.review',
              name: { 'zh-CN': '审查员', 'en-US': 'Reviewer' },
              description: { 'zh-CN': '逐条审查改动' },
              source: 'user',
              archived: false,
              status: 'published',
              version: 1,
              hasDraft: false,
              modelMode: 'inherit',
              updatedAt: 1,
            },
            {
              agentId: 'user.helper',
              name: { 'zh-CN': '审查助手' },
              description: {},
              source: 'user',
              archived: false,
              status: 'published',
              version: 1,
              hasDraft: false,
              modelMode: 'inherit',
              updatedAt: 1,
            },
            {
              agentId: 'user.old',
              name: { 'zh-CN': '旧审查员' },
              description: {},
              source: 'user',
              archived: true,
              status: 'published',
              version: 1,
              hasDraft: false,
              modelMode: 'inherit',
              updatedAt: 1,
            },
          ],
        }),
      },
    })
    await waitFor(() => expect(store.getState().agents).toHaveLength(3))
    await open()
    // 说明里的字也能搜到
    await userEvent.type(input(), '看 @逐条')
    expect(
      await within(await screen.findByRole('listbox', { name: '引用文件' })).findByText('审查员'),
    ).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await userEvent.clear(input())

    await userEvent.type(input(), '看 @审')
    const list = await screen.findByRole('listbox', { name: '引用文件' })
    const options = within(list).getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(options[0]?.textContent).toContain('审查员')
    expect(options[1]?.textContent).toBe('审查助手')
    // 已归档的 Agent 不再出现在 @ 候选里。
    expect(within(list).queryByText('旧审查员')).toBeNull()
    // 鼠标移过某一行时它成为选中行，再移回第一行选它
    fireEvent.mouseOver(options[1]!)
    expect(options[1]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseDown(options[0]!)
    expect(input().value).toBe('看 @审查员 ')
    await userEvent.type(input(), '看看{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('看 @审查员 看看'),
      agents: [{ agentId: 'user.review', name: '审查员' }],
    })
  })

  it('suggests only agents in the current delegation whitelist', async () => {
    const agentSummary = (agentId: string, name: string) => ({
      agentId,
      name: { 'zh-CN': name },
      description: {},
      source: 'user',
      archived: false,
      status: 'published',
      version: 1,
      hasDraft: false,
      modelMode: 'inherit',
      updatedAt: 1,
    })
    const { store, open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({
          agents: [
            agentSummary('builtin.explorer', '探索员'),
            agentSummary('builtin.coder', '编程助手'),
          ],
        }),
        'agent.delegationTargets': () => ({ enabled: true, agentIds: ['builtin.explorer'] }),
      },
    })
    await waitFor(() => expect(store.getState().agents).toHaveLength(2))
    await open()
    await userEvent.type(input(), '看 @探')
    const list = await screen.findByRole('listbox', { name: '引用文件' })
    await within(list).findByText('探索员')
    expect(within(list).queryByText('编程助手')).toBeNull()

    // 委派关闭时一个 Agent 都不建议。
    cleanup()
    const off = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents: [agentSummary('builtin.explorer', '探索员')] }),
        'agent.delegationTargets': () => ({ enabled: false, agentIds: [] }),
      },
    })
    await waitFor(() => expect(off.store.getState().agents).toHaveLength(1))
    await off.open()
    await userEvent.type(input(), '看 @探')
    await screen.findByRole('listbox', { name: '引用文件' })
    expect(screen.queryByText('探索员')).toBeNull()
  })

  it('inserts a dragged file as a mention', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '看 ')
    const form = input().closest('form')!
    const dataTransfer = {
      types: [FILE_DRAG_TYPE],
      getData: (type: string) =>
        type === FILE_DRAG_TYPE ? JSON.stringify({ path: 'docs/a.md', kind: 'file' }) : '',
      dropEffect: 'none',
    }
    // 外部拖进来的内容不提示
    fireEvent.dragOver(form, { dataTransfer: { ...dataTransfer, types: [] } })
    expect(form.className.split(' ')).not.toContain('ring-2')

    fireEvent.dragOver(form, { dataTransfer })
    expect(form.className.split(' ')).toContain('ring-2')
    // 拖到输入框里自己的元素上不算离开
    fireEvent(form, new MouseEvent('dragleave', { bubbles: true, relatedTarget: form }))
    expect(form.className.split(' ')).toContain('ring-2')
    fireEvent.dragLeave(form)
    expect(form.className.split(' ')).not.toContain('ring-2')

    // 不是本界面拖出的内容：不插入
    fireEvent.drop(form, { dataTransfer: { ...dataTransfer, types: [], getData: () => '' } })
    expect(input().value).toBe('看 ')

    fireEvent.drop(form, { dataTransfer })
    expect(input().value).toBe('看 @docs/a.md ')
  })

  it('inserts a snippet referenced from another panel into the prompt', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    // 空内容直接插入；已有内容且不以空白结尾时补一个空格
    act(() => {
      window.dispatchEvent(
        new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: '`abc1234` (fix)' } }),
      )
    })
    expect(input().value).toBe('`abc1234` (fix)')
    act(() => {
      window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: 'next' } }))
    })
    expect(input().value).toBe('`abc1234` (fix) next')
    // 以空白结尾时不重复补空格
    await userEvent.clear(input())
    await userEvent.type(input(), 'note ')
    act(() => {
      window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: 'more' } }))
    })
    expect(input().value).toBe('note more')
    // 围栏代码块（如从内嵌终端发送选区）在已有非换行文本后另起一行插入
    act(() => {
      window.dispatchEvent(
        new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: '```\nerr\n```\n' } }),
      )
    })
    expect(input().value).toBe('note more\n```\nerr\n```\n')
    act(() => {
      window.dispatchEvent(
        new CustomEvent(COMPOSER_INSERT_EVENT, { detail: { text: '```\nerr2\n```\n' } }),
      )
    })
    expect(input().value).toBe('note more\n```\nerr\n```\n```\nerr2\n```\n')
    // 没有 text 的事件被忽略
    act(() => {
      window.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: {} }))
    })
    expect(input().value).toBe('note more\n```\nerr\n```\n```\nerr2\n```\n')
  })

  it('inserts a file dropped from the operating system as a workspace-relative mention', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '看 ')
    ;(window as { cairn?: unknown }).cairn = {
      windowControls: { platform: 'darwin' },
      filePaths: { fromFile: (file: unknown) => (file as { path?: string }).path ?? '' },
    }
    const form = input().closest('form')!
    const external = {
      types: ['Files'],
      items: [
        {
          kind: 'file',
          getAsFile: () => ({ path: '/work/docs/a.md' }),
          webkitGetAsEntry: () => ({ isDirectory: false, isFile: true }),
        },
      ],
      files: [],
      getData: () => '',
      dropEffect: 'none',
    }
    fireEvent.dragOver(form, { dataTransfer: external })
    expect(form.className.split(' ')).toContain('ring-2')
    fireEvent.drop(form, { dataTransfer: external })
    expect(input().value).toBe('看 @docs/a.md ')
  })

  it('ignores files dropped from outside the workspace and says why', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    ;(window as { cairn?: unknown }).cairn = {
      windowControls: { platform: 'darwin' },
      filePaths: { fromFile: (file: unknown) => (file as { path?: string }).path ?? '' },
    }
    const form = input().closest('form')!
    const external = {
      types: ['Files'],
      items: [
        {
          kind: 'file',
          getAsFile: () => ({ path: '/elsewhere/notes.md' }),
          webkitGetAsEntry: () => ({ isDirectory: false, isFile: true }),
        },
      ],
      files: [],
      getData: () => '',
      dropEffect: 'none',
    }
    fireEvent.drop(form, { dataTransfer: external })
    expect(input().value).toBe('')
    expect(await screen.findByText('只能引用当前工作空间里的文件。')).toBeTruthy()
  })

  it('does not start a plan turn while one is running', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    await userEvent.type(input(), '/plan 接着做')
    await userEvent.keyboard('{Enter}')
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())
    // 草稿保留，运行的这一轮仍可以停下；ModeMenu 开计划后发正文不走 /plan 这条。
    expect(input().value).toBe('/plan 接着做')
    expect(stopButton()).not.toBeNull()
  })

  it('ignores a drop while a prompt is being sent', async () => {
    const { open } = setup({
      history: HISTORY,
      // 发送一直不返回：输入框保持“发送中”
      handlers: { 'session.prompt': () => new Promise(() => {}) },
    })
    await open()
    await userEvent.type(input(), '你好{Enter}')
    expect(input().value).toBe('')
    const form = input().closest('form')!
    const dataTransfer = {
      types: [FILE_DRAG_TYPE],
      getData: () => JSON.stringify({ path: 'docs/a.md', kind: 'file' }),
      dropEffect: 'none',
    }
    fireEvent.dragOver(form, { dataTransfer })
    expect(form.className.split(' ')).not.toContain('ring-2')
    fireEvent.drop(form, { dataTransfer })
    expect(input().value).toBe('')
  })

  it('shows the turn as running between sending and turn.started', async () => {
    const { request, store, open, emit } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '你好{Enter}')
    // 排队或宿主启动中：还没有 turn.started
    expect(stopButton()).toBeTruthy()
    await userEvent.type(input(), '下一句')
    // 发送与停止是同一个按钮：运行中它变成停止，发送仍可走 Enter（引导注入当前轮）
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
    await userEvent.type(input(), '{Enter}')
    expect(request.mock.calls.filter(([m]) => m === 'session.prompt')).toHaveLength(2)
    expect(store.getState().sessions[0]?.status).toBe('running')
    // 刷新列表时同样保留
    await act(() => store.getState().refreshSessions())
    expect(store.getState().sessions[0]?.status).toBe('running')
    // 中途的其他事件不清除等待
    emit(userMessage(9, 'm3', '你好'))

    emit(ev(10, 'turn.started', {}, 't2'), state(11, 'completed', 'thinking'))
    expect(store.getState().awaitingTurn).toEqual({})
    emit(ev(12, 'turn.completed', { durationMs: 10 }, 't2'), state(13, 'thinking', 'completed'))
    expect(stopButton()).toBeNull()
    expect(request.mock.calls.filter(([m]) => m === 'session.prompt')).toHaveLength(2)
  })

  it('cancels a queued prompt with the stop button', async () => {
    const { request, store, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '你好{Enter}')
    await userEvent.click(stopButton()!)
    expect(request).toHaveBeenCalledWith('session.abort', { sessionId: 's1' })
    // 取消排队中的输入不会产生事件，由停止成功清除等待
    expect(stopButton()).toBeNull()
    expect(store.getState().sessions[0]?.status).toBe('idle')
  })

  it('keeps waiting when stopping fails', async () => {
    const { store, open } = setup({
      history: HISTORY,
      handlers: {
        'session.abort': () => {
          throw new RpcError('rpc.timeout', { timeoutMs: 1 })
        },
      },
    })
    await open()
    await userEvent.type(input(), '你好{Enter}')
    await userEvent.click(stopButton()!)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(store.getState().awaitingTurn).toEqual({ s1: true })
  })

  it('ignores Enter while sending and keeps a newer draft when sending fails', async () => {
    let fail!: () => void
    const { request, open } = setup({
      history: HISTORY,
      handlers: {
        'session.prompt': () =>
          new Promise((_resolve, reject) => (fail = () => reject(new RpcError('run.busy')))),
      },
    })
    await open()
    await userEvent.type(input(), '你好{Enter}')
    await userEvent.type(input(), '新的{Enter}')
    expect(request.mock.calls.filter(([m]) => m === 'session.prompt')).toHaveLength(1)
    await act(async () => fail())
    expect(input().value).toBe('新的')
    // 发送失败后不再等待
    expect(sendButton()!.disabled).toBe(false)
  })

  it('restores the draft and shows the error when sending fails', async () => {
    const { request, open } = setup({
      history: HISTORY,
      handlers: {
        'session.prompt': () => {
          throw new RpcError('run.busy', { sessionId: 's1' })
        },
      },
    })
    await open()
    await userEvent.type(input(), '你好{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('当前运行正忙，请稍后再试')
    expect(request).toHaveBeenCalledWith('session.prompt', expect.anything())
    expect(input().value).toBe('你好')
  })

  it('ellipsizes a long session title in the header', async () => {
    const long =
      '你好，请先用两三句话做一个简洁的自我介绍，介绍你是谁以及你擅长什么，然后再给出一小段实用的 TypeScript 代码示例'
    const { open } = setup({ title: long })
    await open()
    const heading = document.getElementById('chat-title')
    expect(heading?.textContent).toBe(long)
    expect(heading?.getAttribute('title')).toBe(long)
    expect(heading?.className).toContain('truncate')
    expect(heading?.className).toContain('basis-0')
    expect(heading?.className).toContain('min-w-0')
  })

  it('shows the git branch in the top bar instead of above the composer', async () => {
    renderActiveChat(() => ({ branch: 'main', branches: ['main', 'feature/x'] }))
    const branch = await screen.findByLabelText('当前分支：main')
    expect(screen.getByRole('banner').contains(branch)).toBe(true)
    expect(input().closest('form')?.contains(branch)).toBe(false)
    expect(screen.queryByRole('button', { name: /^工作空间/ })).toBeNull()
  })

  it('hides the branch chip when the workspace is not a git repository', async () => {
    renderActiveChat(() => ({}))
    await waitFor(() => expect(screen.queryByLabelText(/^当前分支/)).toBeNull())
    expect(screen.getByRole('banner')).toBeTruthy()
  })

  it('stops the running turn', async () => {
    let finishAbort!: () => void
    const { request, open, emit } = setup({
      history: RUNNING,
      handlers: { 'session.abort': () => new Promise<object>((r) => (finishAbort = () => r({}))) },
    })
    await open()
    await userEvent.click(stopButton()!)
    expect(request).toHaveBeenCalledWith('session.abort', { sessionId: 's1' })
    expect(stopButton()!.disabled).toBe(true)
    await act(async () => finishAbort())
    expect(stopButton()!.disabled).toBe(false)

    emit(state(12, 'thinking', 'aborting'))
    expect(stopButton()!.disabled).toBe(true)

    emit(
      ev(
        13,
        'message.assistant.completed',
        { messageId: 'm4', content: text('说到'), model, incomplete: true },
        't2',
      ),
      ev(14, 'turn.aborted', { reason: 'user' }, 't2'),
      state(15, 'aborting', 'idle'),
    )
    expect(stopButton()).toBeNull()
    // 已输出的部分保留，并只显示一条未完成提示（不再叠一条「已停止」）。
    expect(messages().at(-1)).toContain('已停止 — 回复未完成')
    expect(screen.queryAllByText('已停止')).toHaveLength(0)
  })

  it.each([
    [
      '达到步数限额',
      [
        ev(12, 'turn.limit_reached', { limit: 'maxStepsPerTurn', value: 50 }, 't2'),
        ev(13, 'turn.failed', { error: { code: 'run.limit_reached' }, retryable: true }, 't2'),
        state(14, 'thinking', 'failed'),
      ],
      '已达到本轮最多 50 步，可以继续执行。',
    ],
    [
      '工具连续失败',
      [
        ev(12, 'turn.limit_reached', { limit: 'maxConsecutiveToolErrors', value: 5 }, 't2'),
        ev(13, 'turn.failed', { error: { code: 'run.limit_reached' }, retryable: true }, 't2'),
        state(14, 'thinking', 'failed'),
      ],
      '工具调用连续失败 5 次，本轮已停止，可以继续执行。',
    ],
    [
      '单轮时长',
      [
        ev(12, 'turn.limit_reached', { limit: 'maxTurnDurationMs', value: 600_000 }, 't2'),
        ev(13, 'turn.failed', { error: { code: 'run.limit_reached' }, retryable: true }, 't2'),
        state(14, 'thinking', 'failed'),
      ],
      '本轮已运行超过 10 分钟，可以继续执行。',
    ],
    [
      '模型失败',
      [
        ev(12, 'turn.failed', { error: { code: 'model.unknown_error' }, retryable: false }, 't2'),
        state(13, 'thinking', 'failed'),
      ],
      '本轮失败：模型请求失败',
    ],
    [
      '宿主崩溃',
      [ev(12, 'session.crashed', { error: { code: 'host.exited' } })],
      'Agent 进程意外退出，可以从最后保存的位置继续。',
    ],
    [
      '应用退出后中断',
      [
        ev(12, 'turn.aborted', { reason: 'shutdown' }, 't2'),
        ev(13, 'run.state.changed', { from: 'thinking', to: 'interrupted', reason: 'app_restart' }),
      ],
      '本轮已中断，可以继续对话。',
    ],
  ])('explains how the last turn ended: %s', async (_name, events, note) => {
    const { open, emit } = setup({ history: RUNNING })
    await open()
    emit(...events)
    expect(screen.getByText(note)).toBeTruthy()
    expect(stopButton()).toBeNull()
    expect(sendButton()!.disabled).toBe(true)
    await userEvent.type(input(), '继续')
    expect(sendButton()!.disabled).toBe(false)
  })

  it('continues with one click after a limit stopped the turn', async () => {
    const { open, emit, request } = setup({ history: RUNNING })
    await open()
    emit(
      ev(12, 'turn.limit_reached', { limit: 'maxStepsPerTurn', value: 50 }, 't2'),
      ev(13, 'turn.failed', { error: { code: 'run.limit_reached' }, retryable: true }, 't2'),
      state(14, 'thinking', 'failed'),
    )
    await userEvent.click(screen.getByRole('button', { name: '继续' }))
    expect(request).toHaveBeenCalledWith(
      'session.prompt',
      expect.objectContaining({ sessionId: 's1', content: [{ type: 'text', text: '继续' }] }),
    )
  })

  it('offers no continue button when a turn failed for another reason', async () => {
    const { open, emit } = setup({ history: RUNNING })
    await open()
    emit(
      ev(12, 'turn.failed', { error: { code: 'model.unknown_error' }, retryable: false }, 't2'),
      state(13, 'thinking', 'failed'),
    )
    expect(screen.queryByRole('button', { name: '继续' })).toBeNull()
  })

  it('shows that a failed model request is being retried', async () => {
    const { open, emit } = setup({ history: RUNNING })
    await open()
    const retry = {
      attempt: 1,
      maxRetries: 3,
      delayMs: 1500,
      error: { code: 'model.rate_limited' },
    }
    // 剩余秒数按事件时间算，用真实时间戳，否则倒计时已经是 0
    emit({ ...ev(12, 'model.retry', retry, 't2'), ts: Date.now() } as EventEnvelope)
    const note = '模型请求失败（请求过于频繁，已被模型服务限流），2 秒后重试（第 1/3 次）'
    expect(screen.getByText(note)).toBeTruthy()
    expect(stopButton()).toBeTruthy()
    emit({ ...ev(13, 'step.started', { model }, 't2'), stepId: 'st2' } as EventEnvelope)
    expect(screen.queryByText(note)).toBeNull()
  })

  it('falls back to defaults for a session missing from the list', async () => {
    const { store } = setup({
      handlers: {
        'session.list': () => ({ sessions: [] }),
        'session.subscribe': () => new Promise(() => {}),
      },
    })
    await act(async () => void store.getState().selectSession('s1'))
    expect(screen.getByRole('heading', { level: 2, name: '未命名会话' })).toBeTruthy()
  })

  it('uses the current language', async () => {
    const { open } = setup({ history: RUNNING, locale: 'en-US' })
    await open()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(screen.getByLabelText('Message').getAttribute('placeholder')).toBe(
      'Type a message. Enter to send, Shift+Enter for a new line',
    )
  })
})

describe('tool calls and undo turn', () => {
  const call = { id: 'c1', name: 'run_command', input: { command: 'npm   test' } }
  const toolTurn = (...tail: EventEnvelope[]): EventEnvelope[] => [
    created('工具'),
    runCreated(2),
    userMessage(3, 'm1', '跑测试'),
    ev(4, 'turn.started', {}),
    state(5, 'idle', 'thinking'),
    completed(6, 'm2', '', { toolCalls: [call] }),
    ev(7, 'tool.requested', { toolCallId: 'c1', name: 'run_command', input: call.input }),
    ev(8, 'tool.started', { toolCallId: 'c1' }),
    ...tail,
  ]
  const card = () => screen.getByRole('region', { name: '调用工具：run_command' })
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')

  it('shows the tool name, argument summary, status and the first output lines', async () => {
    const { open } = setup({
      history: toolTurn(
        ev(9, 'tool.completed', {
          toolCallId: 'c1',
          output: text(lines(8)),
          truncated: true,
          durationMs: 5,
        }),
      ),
    })
    await open()
    // 组头默认折叠，点开后检查步骤本身。
    await userEvent.click(screen.getByRole('button', { name: /运行 npm test/ }))
    expect(card().textContent).toBe('运行 npm test完成 5ms')
    expect(card().dataset.status).toBe('completed')
    const row = within(card()).getByRole('button')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(within(card()).queryByText(/line 1/)).toBeNull()
    // 展开后显示参数与完整输出
    await userEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(within(card()).getByText(/line 1/).textContent).toBe(lines(8))
    expect(within(card()).getByText(/"command": "npm test"/)).toBeTruthy()
    expect(within(card()).getByText('（输出过长，交给模型时已截断）')).toBeTruthy()
    await userEvent.click(row)
    expect(within(card()).queryByText(/line 1/)).toBeNull()
  })

  it('shows live output in a terminal card while running and the error when failed', async () => {
    const { open, emit } = setup({ history: toolTurn() })
    await open()
    // 组头默认折叠：先展开这一组，才能看到正在执行的那一步。
    await userEvent.click(screen.getByRole('button', { name: /运行 npm test/ }))
    expect(card().textContent).toContain('执行中')
    await userEvent.click(within(card()).getByRole('button'))
    expect(within(card()).getByRole('figure', { name: '终端：npm test' })).toBeTruthy()
    emit({
      ...ev(9, 'tool.output.delta', { toolCallId: 'c1', stream: 'stdout', text: lines(7) }),
    })
    const log = within(card()).getByRole('log', { name: '命令输出' })
    expect(log.textContent).toContain('line 1')
    expect(log.textContent).toContain('line 7')
    emit(ev(9, 'tool.failed', { toolCallId: 'c1', error: { code: 'tool.denied' } }))
    expect(within(card()).queryByRole('figure')).toBeNull()
    expect(card().textContent).toContain('失败')
    expect(within(card()).getByRole('note').textContent).not.toBe('')
  })

  const CHECKPOINT = 'a'.repeat(40)
  const finished = (...tail: EventEnvelope[]) =>
    toolTurn(
      ev(9, 'tool.completed', { toolCallId: 'c1', output: text('ok'), durationMs: 5 }),
      completed(10, 'm3', '完成'),
      ev(11, 'turn.completed', { durationMs: 10 }),
      state(12, 'tooling', 'completed'),
      ...tail,
    )
  const BEFORE = 'b'.repeat(40)
  const checkpoint = (seq: number, checkpointId = CHECKPOINT, turnId = 't1') =>
    ev(seq, 'checkpoint.created', { checkpointId, reason: 'turn_start' }, turnId)
  const plan = {
    before: BEFORE,
    files: [
      { path: 'src/new.ts', status: 'deleted' },
      { path: 'src/app.ts', status: 'modified' },
      { path: 'src/gone.ts', status: 'added' },
    ],
  }
  const dialog = (name: string) => screen.findByRole('dialog', { name })

  it('shows the files a checkpoint skipped and its warnings in the undo dialog (P1-6)', async () => {
    const { open } = setup({
      history: finished(
        ev(
          13,
          'checkpoint.created',
          {
            checkpointId: CHECKPOINT,
            reason: 'turn_start',
            skippedLarge: ['dist/app.zip', 'assets/video.mp4'],
            warnings: 'could not stage node_modules',
          },
          't1',
        ),
      ),
      handlers: { 'checkpoint.preview': () => plan },
    })
    await open()
    await userEvent.click(screen.getByRole('button', { name: '撤销本轮' }))
    const confirm = await dialog('撤销第 1 轮的改动？')
    expect(within(confirm).getByText(/2 个文件因为太大没有纳入检查点/)).toBeTruthy()
    expect(within(confirm).getByText('dist/app.zip, assets/video.mp4')).toBeTruthy()
    expect(within(confirm).getByText(/创建检查点时有警告/)).toBeTruthy()
    expect(within(confirm).getByText('could not stage node_modules')).toBeTruthy()
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }))
  })

  it('opens the undo dialog for the last turn with /undo', async () => {
    const { open, request } = setup({
      history: finished(checkpoint(13)),
      handlers: { 'checkpoint.preview': () => plan },
    })
    await open()
    await userEvent.type(input(), '/undo{Enter}')
    const confirm = await dialog('撤销第 1 轮的改动？')
    expect(request).toHaveBeenCalledWith('checkpoint.preview', {
      sessionId: 's1',
      checkpointId: CHECKPOINT,
    })
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('undoes the turn and then the restore', async () => {
    const { open, request, emit } = setup({
      history: finished(checkpoint(13)),
      handlers: {
        'checkpoint.preview': () => plan,
        'checkpoint.restore': () => plan,
      },
    })
    await open()
    // 第一轮不显示检查点分隔线，避免对话开头多一行提示。
    expect(screen.queryByRole('separator', { name: /^第 1 轮前已保存检查点 · / })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '撤销本轮' }))
    const confirm = await dialog('撤销第 1 轮的改动？')
    expect(within(confirm).getByText(/对话记录保留/)).toBeTruthy()
    expect(
      within(within(confirm).getByRole('list', { name: '受影响的文件' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['src/app.ts恢复原内容', 'src/gone.ts恢复', 'src/new.ts删除'])
    expect(request).not.toHaveBeenCalledWith('checkpoint.restore', expect.anything())
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: '撤销本轮' }))
    await userEvent.click(
      within(await dialog('撤销第 1 轮的改动？')).getByRole('button', { name: '撤销 3 个文件' }),
    )
    expect(request).toHaveBeenCalledWith(
      'checkpoint.restore',
      {
        sessionId: 's1',
        checkpointId: CHECKPOINT,
      },
      { timeoutMs: 0 },
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 主进程写入恢复事件后显示恢复标记，可以撤销这次恢复
    emit(ev(14, 'checkpoint.created', { checkpointId: BEFORE, reason: 'before_restore' }))
    emit(ev(15, 'checkpoint.restored', { checkpointId: CHECKPOINT, truncateConversation: false }))
    expect(await screen.findByText(/^已撤销到第 1 轮开始之前 · /)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '撤销这次恢复' }))
    await userEvent.click(
      within(await dialog('撤销这次恢复？')).getByRole('button', { name: '撤销 3 个文件' }),
    )
    expect(request).toHaveBeenCalledWith(
      'checkpoint.restore',
      {
        sessionId: 's1',
        checkpointId: BEFORE,
      },
      { timeoutMs: 0 },
    )
    emit(ev(16, 'checkpoint.created', { checkpointId: 'c'.repeat(40), reason: 'before_restore' }))
    emit(ev(17, 'checkpoint.restored', { checkpointId: BEFORE, truncateConversation: false }))
    expect(await screen.findByText(/^已撤销上一次恢复 · /)).toBeTruthy()
    // 只有最近一次恢复可以撤销
    expect(screen.getAllByRole('button', { name: '撤销这次恢复' })).toHaveLength(1)
  })

  it('does not show a checkpoint divider between turns', async () => {
    const { open } = setup({
      history: [
        ...HISTORY,
        ev(9, 'message.user', { messageId: 'm3', content: text('继续') }, 't2'),
        ev(10, 'turn.started', {}, 't2'),
        ev(11, 'checkpoint.created', { checkpointId: CHECKPOINT, reason: 'turn_start' }, 't2'),
      ],
    })
    await open()
    expect(screen.getAllByRole('separator').filter((s) => s.tabIndex !== 0)).toEqual([])
    // 撤销入口仍在：左侧对话导航条可以回到某一轮之前。
    expect(screen.getByRole('navigation', { name: '对话导航' })).toBeTruthy()
  })

  it('cannot confirm when no file needs restoring', async () => {
    const { open } = setup({
      history: finished(checkpoint(13)),
      handlers: { 'checkpoint.preview': () => ({ before: BEFORE, files: [] }) },
    })
    await open()
    await userEvent.click(screen.getByRole('button', { name: '撤销本轮' }))
    const confirm = await dialog('撤销第 1 轮的改动？')
    expect(await within(confirm).findByText('文件和检查点时一样，没有需要恢复的。')).toBeTruthy()
    expect(
      (within(confirm).getByRole('button', { name: '撤销 0 个文件' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })

  it('reports a failed preview or restore', async () => {
    let failPreview = true
    const { open, store } = setup({
      history: finished(checkpoint(13)),
      handlers: {
        'checkpoint.preview': () => {
          if (failPreview) throw new RpcError('checkpoint.not_found')
          return plan
        },
        'checkpoint.restore': () => {
          throw new RpcError('run.busy')
        },
      },
    })
    await open()
    await userEvent.click(screen.getByRole('button', { name: '撤销本轮' }))
    await waitFor(() => expect(store.getState().error).toEqual({ code: 'checkpoint.not_found' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    failPreview = false
    await userEvent.click(screen.getByRole('button', { name: '撤销本轮' }))
    await userEvent.click(
      within(await dialog('撤销第 1 轮的改动？')).getByRole('button', { name: '撤销 3 个文件' }),
    )
    await waitFor(() => expect(store.getState().error).toEqual({ code: 'run.busy' }))
  })

  it('navigates turns from the rail and goes back to before a turn', async () => {
    const { open, request } = setup({
      history: finished(
        checkpoint(13),
        ev(14, 'message.user', { messageId: 'm4', content: text('再改一次') }, 't2'),
        ev(15, 'turn.started', {}, 't2'),
        checkpoint(16, 'd'.repeat(40), 't2'),
        ev(
          17,
          'message.assistant.completed',
          { messageId: 'm5', content: text('好'), model },
          't2',
        ),
        ev(18, 'turn.completed', { durationMs: 1 }, 't2'),
        ev(19, 'run.state.changed', { from: 'thinking', to: 'completed' }, 't2'),
      ),
      handlers: {
        'checkpoint.preview': () => plan,
        'changes.list': () => ({
          changes: [
            {
              changeId: 'x1',
              sessionId: 's1',
              turnId: 't1',
              path: 'a.ts',
              kind: 'modify',
              status: 'pending',
              added: 1,
              removed: 0,
              createdAt: 1,
            },
          ],
        }),
      },
    })
    await open()
    // 不再显示轮次之间的检查点分隔线；左侧导航条提供同等入口。
    expect(screen.getAllByRole('separator').filter((s) => s.tabIndex !== 0)).toEqual([])
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const first = within(rail).getByRole('button', { name: '跳到第 1 轮：跑测试' })
    const scrolled = vi.fn()
    const target = document.querySelector<HTMLElement>('[data-turn="t1"]')!
    target.scrollIntoView = scrolled
    // 消息列之外（例如委派面板）也可能有同名的 [data-turn]，跳转必须限定在当前滚动容器内
    const decoy = document.createElement('div')
    decoy.dataset['turn'] = 't1'
    const decoyScrolled = vi.fn()
    decoy.scrollIntoView = decoyScrolled
    document.body.prepend(decoy)
    await userEvent.click(first)
    expect(scrolled).toHaveBeenCalled()
    expect(decoyScrolled).not.toHaveBeenCalled()
    decoy.remove()

    await userEvent.hover(first)
    const preview = within(rail).getByRole('group', { name: '第 1 轮' })
    const list = rail.querySelector('ol')!
    // 预览浮层必须挂在滚动列表 <ol> 之外，避免撑出横向/纵向滚动条或被裁剪。
    expect(list.contains(preview)).toBe(false)
    expect(list.className).toContain('scrollbar-none')
    expect(preview.textContent).toContain('1 / 2')
    expect(preview.textContent).toContain('改动了 1 个文件')
    expect(preview.textContent).toContain('跑测试')
    expect(preview.textContent).toContain('完成')
    fireEvent.scroll(list)
    await userEvent.click(within(preview).getByRole('button', { name: '回到这一轮之前' }))
    expect(await dialog('撤销第 1 轮及之后的改动？')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('checkpoint.preview', {
      sessionId: 's1',
      checkpointId: CHECKPOINT,
    })
    await userEvent.keyboard('{Escape}')
    await userEvent.unhover(first)
    expect(within(rail).queryByRole('group')).toBeNull()

    // 键盘方向键 / Home / End 切换轮次焦点，Escape 收起预览卡片，失焦自动关闭
    const second = within(rail).getByRole('button', { name: '跳到第 2 轮：再改一次' })
    act(() => first.focus())
    expect(within(rail).getByRole('group', { name: '第 1 轮' })).toBeTruthy()
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(second)
    expect(within(rail).getByRole('group', { name: '第 2 轮' })).toBeTruthy()
    await userEvent.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(first)
    await userEvent.keyboard('{End}')
    expect(document.activeElement).toBe(second)
    await userEvent.keyboard('{Home}')
    expect(document.activeElement).toBe(first)
    await userEvent.keyboard('{Escape}')
    expect(within(rail).queryByRole('group')).toBeNull()
    await userEvent.keyboard('{Escape}')
    fireEvent.scroll(list)
    act(() => second.focus())
    expect(within(rail).getByRole('group', { name: '第 2 轮' })).toBeTruthy()
    // 键盘焦点打开的预览不因鼠标移出而关闭；焦点离开导航条后才收起
    await userEvent.hover(second)
    await userEvent.unhover(second)
    expect(within(rail).getByRole('group', { name: '第 2 轮' })).toBeTruthy()
    // 滚轮浏览导航条时先收起预览，避免卡片停在旧的刻度上
    fireEvent.wheel(list)
    expect(within(rail).queryByRole('group')).toBeNull()
    act(() => screen.getByLabelText('输入消息').focus())
    expect(within(rail).queryByRole('group')).toBeNull()
  })

  it('has no rail with a single turn and no undo button without checkpoints', async () => {
    const { open } = setup({ history: finished() })
    await open()
    expect(screen.queryByRole('button', { name: '撤销本轮' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: '对话导航' })).toBeNull()
  })

  it('disables undo while the session is running', async () => {
    const { open } = setup({ history: [...finished(checkpoint(13))] })
    await open()
    expect((screen.getByRole('button', { name: '撤销本轮' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
    await userEvent.type(screen.getByLabelText('输入消息'), '继续{Enter}')
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '撤销本轮' }) as HTMLButtonElement).disabled).toBe(
        true,
      ),
    )
  })
})

describe('Composer (M2-04)', () => {
  const capabilities = {
    contextWindow: 100_000,
    maxOutputTokens: 8_000,
    supportsTools: true,
    supportsParallelToolCalls: true,
    supportsReasoning: false,
  }
  const providers = [
    {
      id: 'fake',
      kind: 'openai',
      displayName: '测试供应商',
      baseUrl: 'https://example.com',
      models: [
        { id: 'fake-1', displayName: '快', ...capabilities },
        { id: 'fake-2', displayName: '强', ...capabilities },
      ],
    },
  ]
  const withModel = [
    ev(1, 'session.created', {
      projectId: 'p1',
      projectPath: '/work',
      workspacePath: '/work',
      title: '修复登录',
      model,
    }),
    ...HISTORY.slice(1, 6),
    ev(7, 'usage.reported', { model, usage: { inputTokens: 20_000, outputTokens: 5_000 } }),
    ev(8, 'turn.completed', { durationMs: 10 }),
    state(9, 'thinking', 'completed'),
  ]

  it('switches the session model for the next turn', async () => {
    let settings: object = { providers, permissionMode: 'ask' }
    const { request, open, emit } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => settings,
        'settings.update': (patch: object) => (settings = { ...settings, ...patch }),
      },
    })
    await open()
    const trigger = await screen.findByRole('button', { name: '模型：测试供应商 · 快' })
    expect(trigger.textContent).toContain('快')
    expect(trigger.textContent).not.toContain('测试供应商')
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole('option', { name: /强/ }))
    expect(request).toHaveBeenCalledWith('session.setModel', {
      sessionId: 's1',
      model: { providerId: 'fake', modelId: 'fake-2' },
    })
    emit(ev(10, 'session.model.changed', { model: { providerId: 'fake', modelId: 'fake-2' } }))
    const next = await screen.findByRole('button', { name: '模型：测试供应商 · 强' })
    expect(next.textContent).toContain('强')
    expect(next.textContent).not.toContain('测试供应商')
  })

  it('switches the session agent from the composer picker (M6-08)', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
      {
        agentId: 'b',
        name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 2,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'agent.list': () => ({ agents }) },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '切换 Agent：编程助手' }))
    await userEvent.click(await screen.findByRole('option', { name: /代码审查员/ }))
    expect(request).toHaveBeenCalledWith('session.setAgent', {
      sessionId: 's1',
      agent: { id: 'b', version: 2 },
    })
  })

  it('keeps an archived current agent visible in the picker', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: true,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: HISTORY,
      handlers: { 'agent.list': () => ({ agents }) },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '切换 Agent：编程助手' }))
    expect(await screen.findByRole('option', { name: /编程助手/ })).toBeTruthy()
    expect(screen.getByText('已归档')).toBeTruthy()
  })

  it('opens Agents settings from the picker footer', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents }),
        'settings.get': () => ({ providers, permissionMode: 'ask' }),
      },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '切换 Agent：编程助手' }))
    await userEvent.click(await screen.findByRole('button', { name: '管理 Agents' }))
    expect(await screen.findByRole('heading', { name: 'Agents' })).toBeTruthy()
  })

  it('cannot switch the agent while the session is running', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: RUNNING,
      status: 'running',
      handlers: { 'agent.list': () => ({ agents }) },
    })
    await open()
    const trigger = await screen.findByRole('button', { name: '切换 Agent：编程助手' })
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
    expect(trigger.getAttribute('title')).toBe('运行结束后可切换')
  })

  it('sets the session thinking level from the model menu', async () => {
    const reasoning = [
      {
        ...providers[0]!,
        models: providers[0]!.models.map((model) => ({ ...model, supportsReasoning: true })),
      },
    ]
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: reasoning }) },
    })
    await open()
    await userEvent.click(await screen.findByRole('button', { name: '模型：测试供应商 · 快' }))
    const slider = await screen.findByRole('slider', { name: '思考强度' })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(request).toHaveBeenCalledWith('session.setThinkingLevel', {
      sessionId: 's1',
      thinkingLevel: 'medium',
    })
  })

  it('hides disabled models from the menu but keeps the current name (M2-10)', async () => {
    const disabled = [
      {
        ...providers[0]!,
        models: providers[0]!.models.map((m) => ({ ...m, enabled: false })),
      },
    ]
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: disabled }) },
    })
    await open()
    const trigger = await screen.findByRole('button', { name: '模型：测试供应商 · 快' })
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
  })

  it('changes the permission mode and shows the context usage', async () => {
    let settings: object = { providers }
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => settings,
        'settings.update': (patch: object) => (settings = { ...settings, ...patch }),
      },
    })
    await open()
    expect(
      await screen.findByRole('button', {
        name: '上下文已用 25%（25,000 / 100,000 tokens）',
      }),
    ).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '权限模式：完全访问' }))
    // Anchor at start: goal-mode hint also contains「自动」in its accessible name.
    await userEvent.click(await screen.findByRole('menuitem', { name: /^自动/ }))
    expect(request).toHaveBeenCalledWith('settings.update', { permissionMode: 'auto' })
    expect(await screen.findByRole('button', { name: '权限模式：自动' })).toBeTruthy()
  })

  it('opens the context breakdown without listing individual skills', async () => {
    const snapshot = {
      snapshotId: 'snap1',
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      model,
      createdAt: 8,
      tokens: 100,
      systemPrompt: [
        { title: 'Base prompt', text: 'base', tokens: 52 },
        { title: 'Skills', text: '- tdd: 测试驱动', tokens: 30 },
      ],
      skills: [{ name: 'tdd', description: '测试驱动', pinned: false, tokens: 30 }],
      tools: [{ name: 'read_file', description: 'read', tokens: 10 }],
      history: { messages: 1, tokens: 8, preview: [] },
    }
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
          snapshots: [snapshot],
          settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
        }),
      },
    })
    await open()
    await userEvent.click(
      await screen.findByRole('button', {
        name: '上下文已用 25%（25,000 / 100,000 tokens）',
      }),
    )
    expect(await screen.findByRole('list', { name: '上下文 token 明细' })).toBeTruthy()
    expect(screen.getByText('模型报告的占用')).toBeTruthy()
    expect(screen.getByText('25.0K')).toBeTruthy()
    expect(screen.getByText(/\/ 100K tokens/)).toBeTruthy()
    expect(screen.getByText('系统提示词')).toBeTruthy()
    expect(screen.getByText('技能')).toBeTruthy()
    expect(screen.getByText('工具定义')).toBeTruthy()
    expect(screen.getByText('历史消息')).toBeTruthy()
    expect(screen.queryByText('tdd')).toBeNull()
    expect(screen.queryByText('测试驱动')).toBeNull()
    expect(request).toHaveBeenCalledWith('run.inspect', { sessionId: 's1' })
  })

  it('stops with Esc while running', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(request).toHaveBeenCalledWith('session.abort', { sessionId: 's1' }))
  })

  it('does not stop on Esc when idle', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(request).not.toHaveBeenCalledWith('session.abort', expect.anything())
  })

  it('toggles plan mode and sends the next turn in plan mode', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    expect(planOn()).toBe(false)
    await userEvent.type(input(), '/plan{Enter}')
    expect(planOn()).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: /计划模式已开启/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /计划模式/ }))
    expect(planOn()).toBe(false)
    await userEvent.type(input(), '/plan{Enter}')
    expect(input().placeholder).toBe('描述要做的事。这一轮只会阅读项目并提出计划')
    await userEvent.type(input(), '先看看{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: [{ type: 'text', text: '先看看' }],
      mode: 'plan',
    })
    // 计划模式消息发出后自动退出计划模式
    expect(planOn()).toBe(false)
  })

  it('runs /plan with args and exits plan mode after sending', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan 直接以计划发送{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: [{ type: 'text', text: '直接以计划发送' }],
      mode: 'plan',
    })
    expect(planOn()).toBe(false)
  })

  it('toggles plan mode with Ctrl+Shift+P and leaves Shift+Tab to focus navigation', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    const pressed = () => String(planOn())
    expect(pressed()).toBe('false')

    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
    expect(pressed()).toBe('false')

    fireEvent.keyDown(document.body, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(pressed()).toBe('true')
    fireEvent.keyDown(document.body, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(pressed()).toBe('false')

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const inside = document.createElement('button')
    dialog.append(inside)
    document.body.append(dialog)
    fireEvent.keyDown(inside, { key: 'P', ctrlKey: true, shiftKey: true })
    dialog.remove()
    expect(pressed()).toBe('false')

    const prevented = new KeyboardEvent('keydown', {
      key: 'P',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
      bubbles: true,
    })
    prevented.preventDefault()
    window.dispatchEvent(prevented)
    expect(pressed()).toBe('false')
  })

  it('keeps the draft and plan mode when the composer remounts', async () => {
    const { store, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '这段还没发出')
    fireEvent.keyDown(document.body, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(planOn()).toBe(true)

    // 打开设置再回来时会话页整体重新挂载，输入框是新的组件实例。
    cleanup()
    render(<App i18n={createI18n('zh-CN')} store={store} />)
    await open()

    expect(input().value).toBe('这段还没发出')
    expect(planOn()).toBe(true)
  })

  it('uses warning and danger context tones and falls back to the model id', async () => {
    const unnamed = [
      {
        ...providers[0]!,
        models: [{ ...providers[0]!.models[0]!, displayName: undefined }],
      },
    ]
    const { emit, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: unnamed }) },
    })
    await open()
    expect(await screen.findByRole('button', { name: '模型：测试供应商 · fake-1' })).toBeTruthy()
    emit(ev(10, 'usage.reported', { model, usage: { inputTokens: 75_000, outputTokens: 0 } }))
    expect(
      await screen.findByRole('button', { name: '上下文已用 75%（75,000 / 100,000 tokens）' }),
    ).toBeTruthy()
    emit(ev(11, 'usage.reported', { model, usage: { inputTokens: 95_000, outputTokens: 0 } }))
    expect(
      await screen.findByRole('button', { name: '上下文已用 95%（95,000 / 100,000 tokens）' }),
    ).toBeTruthy()
  })

  it('opens the slash command panel and filters commands', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/')
    const list = await screen.findByRole('listbox', { name: '输入指令' })
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.id),
    ).toEqual(
      [
        'help',
        'plan',
        'goal',
        'model',
        'agent',
        'permissions',
        'context',
        'status',
        'stop',
        'compact',
        'undo',
        'new',
        'clear',
        'rename',
        'search',
        'files',
        'diff',
        'brief',
        'memory',
        'delegation',
        'settings',
        'mcp',
        'skills',
        'providers',
      ].map((id) => `composer-command-${id}`),
    )
    await userEvent.type(input(), 'mod')
    const options = within(list).getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]?.textContent).toContain('/model')
  })

  it('highlights the command, urls and code behind the draft', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    const draft = '/plan 看 https://a.dev 和 `x`'
    await userEvent.type(input(), draft)
    const layer = document.querySelector('[data-composer-highlight]')
    expect(layer?.textContent).toBe(draft)
    expect(
      [...(layer?.querySelectorAll('[data-token]') ?? [])].map((el) =>
        el.getAttribute('data-token'),
      ),
    ).toEqual(['command', 'url', 'code'])
    expect(input().value).toBe(draft)
  })

  it('runs /plan from the command panel', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan{Enter}')
    expect(planOn()).toBe(true)
    expect(input().value).toBe('')
    expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull()
  })

  it('runs /compact from the command panel', async () => {
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'session.compact': () => ({ compacted: true }) },
    })
    await open()
    await userEvent.type(input(), '/compact{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.compact', { sessionId: 's1' }),
    )
    expect((await screen.findByText(/已压缩当前会话/)).textContent).toContain('/compact')
    expect(input().value).toBe('')
  })

  it('reports when there is nothing to compact', async () => {
    const { request, open } = setup({
      history: HISTORY,
      handlers: { 'session.compact': () => ({ compacted: false }) },
    })
    await open()
    await userEvent.type(input(), '/compact{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.compact', { sessionId: 's1' }),
    )
    expect((await screen.findByText(/没有可压缩的内容/)).textContent).toContain('/compact')
    expect(input().value).toBe('')
  })

  it('opens the model picker from the command panel', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/model{Enter}')
    const menu = await screen.findByRole('listbox', { name: '下一轮使用的模型' })
    expect(within(menu).getByRole('option', { name: /强/ })).toBeTruthy()
    expect(input().value).toBe('')
  })

  it('sends an unmatched slash draft as a normal message', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/foo{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.prompt', {
        sessionId: 's1',
        content: [{ type: 'text', text: '/foo' }],
      }),
    )
  })

  it('completes a command with Tab and closes the panel with Escape', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/mo')
    await userEvent.keyboard('{Tab}')
    // 收参数的指令补全时带一个空格，面板随之收起，可以接着写参数。
    expect(input().value).toBe('/model ')
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull())
    await userEvent.clear(input())
    await userEvent.type(input(), '/comp')
    await userEvent.keyboard('{Tab}')
    expect(input().value).toBe('/compact')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull())
    expect(input().value).toBe('/compact')
  })

  it('moves the highlight with arrow keys', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(planOn()).toBe(true)
  })

  it('runs commands with arguments typed after the name', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan 重构输入框{Enter}')
    expect(request).toHaveBeenCalledWith(
      'session.prompt',
      expect.objectContaining({ sessionId: 's1', content: text('重构输入框'), mode: 'plan' }),
    )
    expect(planOn()).toBe(false)

    await userEvent.type(input(), '/model 强{Enter}')
    expect(request).toHaveBeenCalledWith('session.setModel', {
      sessionId: 's1',
      model: { providerId: 'fake', modelId: 'fake-2' },
    })
    expect(await screen.findByText('已切换到 强')).toBeTruthy()

    await userEvent.type(input(), '/model 不存在{Enter}')
    expect(await screen.findByRole('listbox', { name: '下一轮使用的模型' })).toBeTruthy()
    expect(screen.getByText(/没有找到“不存在”/)).toBeTruthy()
    await userEvent.keyboard('{Escape}')
  })

  it('sends a no-argument command followed by text as a normal message', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/files 在哪{Enter}')
    expect(request).toHaveBeenCalledWith('session.prompt', {
      sessionId: 's1',
      content: text('/files 在哪'),
    })
  })

  it('opens panels, settings and a new chat from commands', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/files{Enter}')
    expect(await screen.findByRole('tab', { name: /文件/, selected: true })).toBeTruthy()

    await userEvent.type(input(), '/settings mcp{Enter}')
    expect(await screen.findByRole('heading', { name: 'MCP 服务' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'MCP 服务' })).toBeNull())

    await userEvent.type(input(), '/settings 权限{Enter}')
    expect(await screen.findByRole('heading', { name: '权限与审批' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    await userEvent.type(input(), '/new{Enter}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '修复登录' })).toBeNull())
  })

  it('opens the command help from /help', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/help{Enter}')
    const dialog = await screen.findByRole('dialog', { name: '指令与快捷键' })
    expect(within(dialog).getByText('/plan')).toBeTruthy()
    expect(within(dialog).getByText('/memory')).toBeTruthy()
    expect(within(dialog).getByText('Enter')).toBeTruthy()
    // 没有可撤销轮次时 /undo 显示为不可用。
    expect(within(dialog).getByText('没有可以撤销的轮次')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '指令与快捷键' })).toBeNull())
  })

  it('opens the context breakdown from /context', async () => {
    const snapshot = {
      snapshotId: 'snap1',
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      model,
      createdAt: 8,
      tokens: 100,
      systemPrompt: [{ title: 'Base prompt', text: 'base', tokens: 100 }],
      skills: [],
      tools: [],
      history: { messages: 0, tokens: 0, preview: [] },
    }
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'r1', generatedAt: 1, runs: [] },
          snapshots: [snapshot],
          settings: { projectPath: '.', workspacePath: '.', permissionRules: [] },
        }),
      },
    })
    await open()
    await userEvent.type(input(), '/context{Enter}')
    expect(await screen.findByText('模型报告的占用')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('run.inspect', { sessionId: 's1' })
  })

  it('shows the current model, agent and permission mode from /status', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers, permissionMode: 'auto' }) },
    })
    await open()
    await userEvent.type(input(), '/status{Enter}')
    expect(await screen.findByText(/模型 测试供应商 · 快 · Agent a · 权限 自动/)).toBeTruthy()
    expect(screen.getByText(/上下文 25.0K/)).toBeTruthy()
  })

  it('stops the running reply from /stop', async () => {
    const { request, open } = setup({ history: RUNNING })
    await open()
    await userEvent.type(input(), '/stop{Enter}')
    await waitFor(() => expect(request).toHaveBeenCalledWith('session.abort', { sessionId: 's1' }))
  })

  it('starts a new chat from /clear', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/clear{Enter}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '修复登录' })).toBeNull())
  })

  it('renames the chat from /rename and keeps the draft without a title', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }), 'session.rename': () => true },
    })
    await open()
    await userEvent.type(input(), '/rename 新的标题{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.rename', {
        sessionId: 's1',
        title: '新的标题',
      }),
    )
    expect(await screen.findByText('已重命名为“新的标题”')).toBeTruthy()

    await userEvent.type(input(), '/rename{Enter}')
    expect(await screen.findByText(/写上新的标题/)).toBeTruthy()
    expect(input().value).toBe('/rename')
  })

  it('opens session search from /search', async () => {
    const { open } = setup({ history: withModel })
    await open()
    await userEvent.type(input(), '/search{Enter}')
    expect(await screen.findByRole('dialog', { name: '搜索对话' })).toBeTruthy()
  })

  it('opens the memory and delegation panels from commands', async () => {
    const { open, store } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => ({
          tree: { sessionId: 's1', rootRunId: 'c1', generatedAt: 1, runs: [] },
          snapshots: [],
          settings: { projectPath: '/work', workspacePath: '/work', permissionRules: [] },
        }),
      },
    })
    await open()
    await userEvent.type(input(), '/memory{Enter}')
    expect(await screen.findByRole('tab', { name: /记忆/, selected: true })).toBeTruthy()

    const base = store.getState().views.s1!
    act(() =>
      store.setState({
        views: {
          s1: {
            ...base,
            delegations: [
              {
                childRunId: 'c1',
                parentRunId: 'r1',
                agent: { id: 'builtin.explorer', version: 1 },
                task: '探索目录树',
                workspace: 'shared',
                workspacePath: undefined,
                budget: undefined,
                turnId: undefined,
                createdAt: 1,
                completed: {
                  status: 'completed',
                  summary: '看完了',
                  usage: undefined,
                  changeSetId: undefined,
                  issues: undefined,
                },
              },
            ],
          },
        },
      }),
    )
    await userEvent.type(input(), '/delegation{Enter}')
    expect(await screen.findByRole('tab', { name: /委派/, selected: true })).toBeTruthy()
    // 有委派时自动选中最近一条，而不是空白「还没有选择子 Agent」。
    const panel = screen.getByRole('region', { name: '委派' })
    expect(panel.textContent).toContain('探索目录树')
    expect(panel.textContent).not.toContain('还没有选择子 Agent')
  })

  it('opens settings sections from /mcp, /skills and /providers', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/mcp{Enter}')
    expect(await screen.findByRole('heading', { name: 'MCP 服务' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    await userEvent.type(input(), '/skills{Enter}')
    expect(await screen.findByRole('heading', { name: '技能' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    await userEvent.type(input(), '/providers{Enter}')
    expect(await screen.findByRole('heading', { name: '模型供应商' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())
  })

  // 这个用例连续执行多条指令，全量并行时偶尔超过默认的 5 秒。
  it('switches agent and permission mode from commands', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
      {
        agentId: 'b',
        name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 2,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    let settings: object = { providers, permissionMode: 'ask' }
    const { request, open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents }),
        'settings.get': () => settings,
        'settings.update': (patch: object) => (settings = { ...settings, ...patch }),
      },
    })
    await open()
    await userEvent.type(input(), '/agent 代码审查员{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('session.setAgent', {
        sessionId: 's1',
        agent: { id: 'b', version: 2 },
      }),
    )
    expect(await screen.findByText(/已切换到 代码审查员/)).toBeTruthy()

    await userEvent.type(input(), '/agent 不存在{Enter}')
    expect(await screen.findByText(/没有找到 Agent“不存在”/)).toBeTruthy()

    await userEvent.type(input(), '/agent{Enter}')
    expect(await screen.findByRole('option', { name: /代码审查员/ })).toBeTruthy()
    await userEvent.keyboard('{Escape}')

    await userEvent.type(input(), '/permissions 自动{Enter}')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('settings.update', { permissionMode: 'auto' }),
    )
    expect(await screen.findByText(/权限模式已改为自动/)).toBeTruthy()

    await userEvent.type(input(), '/permissions 不存在{Enter}')
    expect(await screen.findByText(/没有找到权限模式“不存在”/)).toBeTruthy()

    await userEvent.type(input(), '/permissions{Enter}')
    expect(await screen.findByRole('menu')).toBeTruthy()
    expect(await screen.findByRole('menuitem', { name: /只读/ })).toBeTruthy()
    // 计划模式并进了同一个菜单，`/permissions` 打开后也能直接切换。
    expect(screen.getByRole('menuitem', { name: /计划模式/ })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
  }, 15_000)

  it('reports a failed agent or permission switch', async () => {
    const agents = [
      {
        agentId: 'a',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
        description: {},
        source: 'builtin',
        archived: false,
        status: 'published',
        version: 1,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ]
    const { open } = setup({
      history: HISTORY,
      handlers: {
        'agent.list': () => ({ agents }),
        'settings.get': () => ({ providers, permissionMode: 'ask' }),
        'session.setAgent': () => {
          throw new Error('switch failed')
        },
        'settings.update': () => {
          throw new Error('update failed')
        },
      },
    })
    await open()
    await userEvent.type(input(), '/agent 编程助手{Enter}')
    expect(await screen.findByText('切换 Agent 失败')).toBeTruthy()

    await userEvent.type(input(), '/permissions 自动{Enter}')
    expect(await screen.findByText('修改权限模式失败')).toBeTruthy()
  })

  it('shows defaults in /status before anything has run', async () => {
    const { open } = setup({
      history: [],
      handlers: { 'settings.get': () => ({ providers, permissionMode: 'ask' }) },
    })
    await open()
    await userEvent.type(input(), '/status{Enter}')
    expect(
      await screen.findByText('模型 未配置模型 · Agent 编程助手 · 权限 询问 · 上下文 尚无用量'),
    ).toBeTruthy()
  })

  it('opens the general settings from /settings without a section', async () => {
    const { open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'settings.shell': () => ({ detected: 'bash', options: ['auto', 'bash'] }),
      },
    })
    await open()
    await userEvent.type(input(), '/settings{Enter}')
    expect(await screen.findByRole('heading', { name: '通用与外观', level: 2 })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByLabelText('输入消息')).toBeTruthy())

    // 未知分类也退回通用设置，而不是停在一个空页面上。
    await userEvent.type(input(), '/settings 不存在{Enter}')
    expect(await screen.findByRole('heading', { name: '通用与外观', level: 2 })).toBeTruthy()
  })

  it('offers a retry when the context snapshot cannot be read', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: {
        'settings.get': () => ({ providers }),
        'run.inspect': () => {
          throw new Error('inspect failed')
        },
      },
    })
    await open()
    await userEvent.type(input(), '/context{Enter}')
    const retry = await screen.findByRole('button', { name: '重试' })
    await userEvent.click(retry)
    await waitFor(() =>
      expect(request.mock.calls.filter(([method]) => method === 'run.inspect')).toHaveLength(2),
    )
  })

  it('greys out commands that cannot run now and keeps the draft', async () => {
    const { open } = setup({ history: RUNNING })
    await open()
    await userEvent.type(input(), '/')
    const list = await screen.findByRole('listbox', { name: '输入指令' })
    const compact = within(list).getByRole('option', { name: /\/compact/ })
    expect(compact.getAttribute('aria-disabled')).toBe('true')
    expect(compact.textContent).toContain('运行中不可用')
    expect(
      within(list)
        .getByRole('option', { name: /\/undo/ })
        .getAttribute('aria-disabled'),
    ).toBe('true')
    expect(
      within(list)
        .getByRole('option', { name: /\/files/ })
        .getAttribute('aria-disabled'),
    ).toBe('false')
    await userEvent.type(input(), 'compact{Enter}')
    expect(input().value).toBe('/compact')
    expect(
      await screen.findByText('运行中不可用', { selector: '[role="status"] *, [role="status"]' }),
    ).toBeTruthy()
  })

  it('keeps an unmatched command draft and focuses the composer from its background', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/zzz')
    await userEvent.keyboard('{ArrowDown}{ArrowUp}{Tab}')
    expect(input().value).toBe('/zzz')

    await userEvent.clear(input())
    await userEvent.type(input(), '/p')
    await userEvent.keyboard('{ArrowUp}')
    const form = document.querySelector('form')
    expect(form).toBeTruthy()
    fireEvent.click(form!)
    expect(document.activeElement).toBe(input())
  })

  it('does not open the model picker when no model is available', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers: [] }) },
    })
    await open()
    await userEvent.type(input(), '/model{Enter}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('runs the highlighted command from the send button', async () => {
    const { request, open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/plan')
    await userEvent.click(sendButton())
    expect(planOn()).toBe(true)
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())
  })

  it('reopens the panel after the draft leaves the slash form', async () => {
    const { open } = setup({
      history: withModel,
      handlers: { 'settings.get': () => ({ providers }) },
    })
    await open()
    await userEvent.type(input(), '/pl')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: '输入指令' })).toBeNull()
    await userEvent.clear(input())
    await userEvent.type(input(), '/')
    expect(await screen.findByRole('listbox', { name: '输入指令' })).toBeTruthy()
  })

  it('does not run or send on Enter while composing', async () => {
    const { request, open } = setup({ history: HISTORY })
    await open()
    await userEvent.type(input(), '/plan')
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    expect(input().value).toBe('/plan')
    expect(request).not.toHaveBeenCalledWith('session.prompt', expect.anything())
    expect(request).not.toHaveBeenCalledWith('session.compact', expect.anything())
  })
})

describe('file changes (M2-07)', () => {
  const change = {
    changeId: 'c1',
    path: 'src/app.ts',
    kind: 'modify',
    status: 'pending',
    turnId: 't1',
    hunks: [],
    added: 3,
    removed: 1,
    createdAt: 1,
  }

  it('shows session changes in the right panel and the turn changes under the last reply', async () => {
    const { open } = setup({
      history: HISTORY,
      handlers: { 'changes.list': () => ({ changes: [change] }) },
    })
    await open()
    const list = screen.getByRole('list', { name: '消息' })
    const turn = within(list).getByRole('region', { name: '本轮变更' })
    expect(within(turn).getByRole('button', { name: /src\/app\.ts/ })).toBeTruthy()
    // 改动入口在对话里：面板收起时点「本轮变更」标题直接在右侧打开改动页面。
    await userEvent.click(within(turn).getByRole('button', { name: '在右侧查看全部改动' }))
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByRole('tab', { name: '改动' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(await within(panel).findByRole('region', { name: '本会话的改动' })).toBeTruthy()
  })

  it('hides both while the session has no changes', async () => {
    const { open } = setup({ history: HISTORY })
    await open()
    expect(screen.queryByRole('region', { name: '本轮变更' })).toBeNull()
    await showPanel()
    const panel = screen.getByRole('dialog', { name: '会话信息' })
    expect(within(panel).queryByText('还没有文件改动。')).toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: '打开其他面板' }))
    expect(await screen.findByRole('menuitem', { name: '文件' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '改动' })).toBeNull()
  })
})

describe('delegation stream', () => {
  it('hides child task prompts, skips delegation cards, and shows child approvals above the composer', async () => {
    const childApproval = {
      approvalId: 'a1',
      toolCallId: 'tc1',
      runId: 'c1',
      parentRunId: 'r1',
      agent: { id: 'builtin.reviewer', version: 1 },
      tool: { name: 'write_file', category: 'write' as const },
      input: { path: 'src/a.ts' },
      targets: { paths: ['src/a.ts'] },
      kind: 'tool' as const,
      preview: { summary: '写入 src/a.ts' },
      reasonCode: 'permission.category_default',
      matchedRuleIds: [],
    }
    const delegated = [
      created('修复登录'),
      runCreated(2),
      userMessage(3, 'm1', '你好'),
      ev(4, 'turn.started', {}),
      state(5, 'idle', 'thinking'),
      completed(6, 'm2', '你好！'),
      ev(7, 'run.delegated', {
        childRunId: 'c1',
        agent: { id: 'builtin.reviewer', version: 1 },
        task: '检查登录流程',
        workspace: 'shared',
      }),
      {
        ...ev(
          8,
          'run.created',
          {
            agent: { id: 'builtin.reviewer', version: 1 },
            model,
            mode: 'unattended',
            limits,
          },
          'ct1',
        ),
        runId: 'c1',
        parentRunId: 'r1',
      } as EventEnvelope,
      {
        ...ev(9, 'message.user', { messageId: 'cm1', content: text('子任务输入') }, 'ct1'),
        runId: 'c1',
        parentRunId: 'r1',
      } as EventEnvelope,
      {
        ...completed(10, 'cm2', '审查完成'),
        turnId: 'ct1',
        runId: 'c1',
        parentRunId: 'r1',
      } as EventEnvelope,
    ]
    const { open } = setup({
      history: delegated,
      handlers: {
        'approval.pending': () => ({ approvals: [childApproval] }),
      },
    })
    await open()
    expect(screen.queryByRole('article', { name: '委派任务：检查登录流程' })).toBeNull()
    expect(screen.queryByText('子任务输入')).toBeNull()
    expect(screen.queryByText('审查完成')).toBeNull()
    expect(screen.getAllByRole('article', { name: '需要审批：write_file' })).toHaveLength(1)
  })

  it('shows the goal bar above the composer and opens the goal panel', async () => {
    const user = userEvent.setup()
    const { open } = setup({ history: GOAL_HISTORY })
    await open()
    expect(screen.getByRole('button', { name: '测试全部通过' })).toBeTruthy()
    expect(screen.getAllByText('准备继续').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '测试全部通过' }))
    const panel = await screen.findByRole('dialog', { name: '会话信息' })
    expect(within(panel).getByText('测试全部通过')).toBeTruthy()
    expect(within(panel).getByText(/1 \/ 20 轮/)).toBeTruthy()
    expect(within(panel).getByText('还差测试')).toBeTruthy()
    expect(within(panel).getByText(/判定只依据应用内的对话/)).toBeTruthy()
  })
})
