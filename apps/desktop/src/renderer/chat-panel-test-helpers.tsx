// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createSessionView } from '@cairn/core'
import { createI18n, type Locale } from '@cairn/i18n'
import { RpcError, type EventEnvelope, type SessionSummary, EventTypes } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { App } from './App.js'
import { ChatPanel } from './ChatPanel.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { TooltipProvider } from './ui/index.js'

export type Listener = (data: { sessionId: string; events: EventEnvelope[] }) => void

export const summary = (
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

export const model = { providerId: 'fake', modelId: 'fake-1' }
export const limits = {
  maxStepsPerTurn: 50,
  maxTurnDurationMs: 1_800_000,
  maxConsecutiveToolErrors: 5,
}
export const text = (t: string) => [{ type: 'text' as const, text: t }]

/** Git 分支条走 `window.cairn`（与真实桌面一致），测试里单独装桥。 */
export function installGitBridge(
  handler: (method: string, params: Record<string, unknown>) => unknown,
) {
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

export function renderActiveChat(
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
export function installFileBridge(request: (method: string, params: unknown) => unknown) {
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: async (method: string, params: unknown) => ({
      ok: true,
      result: await request(method, params),
    }),
    on: () => () => undefined,
  }
}

export const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

export const created = (title: string) =>
  ev(1, EventTypes.SESSION_CREATED, {
    projectId: 'p1',
    projectPath: '/work',
    workspacePath: '/work',
    title,
  })
export const runCreated = (seq: number) =>
  ev(seq, EventTypes.RUN_CREATED, {
    agent: { id: 'a', version: 1 },
    model,
    mode: 'interactive',
    limits,
  })
export const state = (seq: number, from: string, to: string) =>
  ev(seq, EventTypes.RUN_STATE_CHANGED, { from, to })
export const userMessage = (seq: number, messageId: string, t: string) =>
  ev(seq, EventTypes.MESSAGE_USER, { messageId, content: text(t) })
export const completed = (seq: number, messageId: string, t: string, extra: object = {}) =>
  ev(seq, EventTypes.MESSAGE_ASSISTANT_COMPLETED, { messageId, content: text(t), model, ...extra })

/** 一轮完整对话：用户“你好”，助手“你好！” */
export const HISTORY: EventEnvelope[] = [
  created('修复登录'),
  runCreated(2),
  userMessage(3, 'm1', '你好'),
  ev(4, EventTypes.TURN_STARTED, {}),
  state(5, 'idle', 'thinking'),
  completed(6, 'm2', '你好！'),
  ev(7, EventTypes.TURN_COMPLETED, { durationMs: 10 }),
  state(8, 'thinking', 'completed'),
]

/** 正在进行第二轮。 */
export const RUNNING: EventEnvelope[] = [
  ...HISTORY,
  userMessage(9, 'm3', '再说一次'),
  ev(10, EventTypes.TURN_STARTED, {}, 't2'),
  state(11, 'completed', 'thinking'),
]

/** 一个未结束、刚被判定为“未达成”的目标（显示目标条与面板）。 */
export const GOAL_HISTORY: EventEnvelope[] = [
  created('修复登录'),
  runCreated(2),
  ev(3, EventTypes.GOAL_CREATED, {
    goalId: 'g1',
    condition: '测试全部通过',
  }),
  userMessage(4, 'm1', '测试全部通过'),
  ev(5, EventTypes.TURN_STARTED, {}),
  completed(6, 'm2', '做完了'),
  ev(7, EventTypes.GOAL_EVALUATED, {
    goalId: 'g1',
    verdict: 'not_met',
    reason: '还差测试',
    evidence: [],
    model: { providerId: 'fake', modelId: 'judge' },
  }),
  ev(8, EventTypes.TURN_COMPLETED, { durationMs: 10 }),
]

export function setup({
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
export const messages = () =>
  [
    ...screen
      .getByRole('list', { name: '消息' })
      .querySelectorAll<HTMLElement>('[data-stream-item]'),
  ].map((item) => item.textContent)
export const input = () => screen.getByLabelText('输入消息') as HTMLTextAreaElement
/** 运行中发送按钮换成停止按钮，此时为 null。 */
export const sendButton = () => screen.queryByRole('button', { name: '发送' }) as HTMLButtonElement
export const stopButton = () =>
  screen.queryByRole('button', { name: '停止' }) as HTMLButtonElement | null
/** 计划模式开启时，Agent/模式选择器的读屏名称会切换为「切换 Agent：计划」。 */
export const planOn = () => screen.queryByRole('button', { name: '切换 Agent：计划' }) !== null
/** 右侧会话信息栏默认收起，交互前先打开（窄窗口时它不再在可访问树里）。 */
export const showPanel = async () => {
  const toggle = screen.getByRole('button', { name: '会话信息' })
  if (toggle.getAttribute('aria-expanded') === 'false') await userEvent.click(toggle)
}
