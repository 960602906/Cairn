// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { SessionMessage, SessionSummary } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { MessagesPanel, messageErrorKey } from './MessagesPanel.js'
import type { SessionMessages } from './session-store/messages-slice.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const view = {
  ...createSessionView('s1'),
  info: {
    projectId: 'p1',
    projectPath: '/work/a',
    workspacePath: '/work/a',
    title: '会话一',
    model: undefined,
    thinkingLevel: undefined,
    team: undefined,
    createdAt: 0,
  },
}

const session = (
  sessionId: string,
  title: string,
  projectPath = '/work/a',
  status: SessionSummary['status'] = 'idle',
): SessionSummary => ({
  sessionId,
  title,
  projectPath,
  status,
  createdAt: 1,
  updatedAt: 1,
})

const sessions: readonly SessionSummary[] = [
  session('s1', '会话一'),
  session('s2', '会话二'),
  session('s3', '别的项目', '/work/b'),
  session('s4', '已归档', '/work/a', 'archived'),
  session('s5', '   '),
]

const message = (overrides: Partial<SessionMessage> = {}): SessionMessage => ({
  messageId: 'msg-1',
  fromSessionId: 's2',
  toSessionId: 's1',
  kind: 'request',
  title: '帮我修一下',
  content: '请修复 src/a.ts',
  status: 'unread',
  createdAt: 1_700_000_000_000,
  ...overrides,
})

interface StoreOptions {
  readonly pair?: SessionMessages
  readonly sessions?: readonly SessionSummary[]
  readonly listMessages?: (sessionId: string) => Promise<SessionMessages | undefined>
  readonly sendMessage?: (...args: unknown[]) => Promise<unknown>
  readonly markMessageRead?: (sessionId: string, messageId: string) => Promise<boolean>
  readonly setAutoHandleInbox?: (sessionId: string, enabled: boolean) => Promise<boolean>
}

function makeStore(options: StoreOptions = {}) {
  const listMessages = options.listMessages ?? vi.fn(async () => options.pair)
  const sendMessage = options.sendMessage ?? vi.fn(async () => ({ ok: true, result: message() }))
  const markMessageRead = options.markMessageRead ?? vi.fn(async () => true)
  const setAutoHandleInbox = options.setAutoHandleInbox ?? vi.fn(async () => true)
  const store = createStore<Record<string, unknown>>(() => ({
    sessions: options.sessions ?? sessions,
    messages: options.pair === undefined ? {} : { s1: options.pair },
    listMessages,
    sendMessage,
    markMessageRead,
    setAutoHandleInbox,
  })) as unknown as SessionStore
  return { store, listMessages, sendMessage, markMessageRead, setAutoHandleInbox }
}

const wrap = (ui: ReactNode, store: SessionStore) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )

afterEach(cleanup)

describe('MessagesPanel（ADR-0067）', () => {
  it('lists inbox messages with sender titles, unread badge and kind', async () => {
    const { store } = makeStore({
      pair: {
        inbox: [
          message(),
          message({
            messageId: 'msg-2',
            kind: 'note',
            title: undefined,
            content: '已合并',
            status: 'read',
          }),
        ],
        sent: [],
      },
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    const inboxTab = screen.getByRole('radio', { name: /收到的消息/ })
    expect(within(inboxTab).getByText('1')).toBeTruthy()
    expect(await screen.findByText('帮我修一下')).toBeTruthy()
    expect(screen.getByText('请修复 src/a.ts')).toBeTruthy()
    expect(screen.getAllByText('来自 会话二')).toHaveLength(2)
    expect(screen.getByText('无标题消息')).toBeTruthy()
    expect(screen.getByText('请求')).toBeTruthy()
    expect(screen.getAllByText('通知').length).toBeGreaterThan(0)
    // 已读消息不显示未读圆点，也不再出现「标为已读」。
    expect(screen.getAllByRole('button', { name: '标为已读' })).toHaveLength(1)
  })

  it('switches to the sent list and shows recipient titles', async () => {
    const user = userEvent.setup()
    const { store } = makeStore({
      pair: {
        inbox: [],
        sent: [message({ toSessionId: 's2', fromSessionId: 's1' })],
      },
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    await user.click(screen.getByRole('radio', { name: '已发送' }))
    expect(await screen.findByText('发给 会话二')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '标为已读' })).toBeNull()
    expect(screen.queryByRole('button', { name: '回复' })).toBeNull()
  })

  it('marks a message read and shows an error when marking fails', async () => {
    const user = userEvent.setup()
    const markMessageRead = vi.fn(async () => true)
    const { store } = makeStore({ pair: { inbox: [message()], sent: [] }, markMessageRead })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    await user.click(await screen.findByRole('button', { name: '标为已读' }))
    expect(markMessageRead).toHaveBeenCalledWith('s1', 'msg-1')

    const failing = makeStore({
      pair: { inbox: [message()], sent: [] },
      markMessageRead: vi.fn(async () => false),
    })
    cleanup()
    wrap(<MessagesPanel sessionId="s1" view={view} active />, failing.store)
    await user.click(await screen.findByRole('button', { name: '标为已读' }))
    expect((await screen.findByRole('alert')).textContent).toContain('标记已读失败，请重试。')
  })

  it('sends a message to a same-project session and clears the form', async () => {
    const user = userEvent.setup()
    const sendMessage = vi.fn(async () => ({
      ok: true as const,
      result: message({ messageId: 'msg-new' }),
    }))
    const { store } = makeStore({
      pair: { inbox: [], sent: [] },
      sendMessage,
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)

    await user.click(screen.getByRole('button', { name: '写消息' }))
    const target = screen.getByLabelText('目标会话') as HTMLSelectElement
    // 只列出同项目、未归档的其他会话。
    expect([...target.options].map((option) => option.textContent)).toEqual([
      '选择同项目的会话',
      '会话二',
      's5',
    ])
    await user.selectOptions(target, 's2')
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '  请帮忙  ' } })
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: '  请修复 src/a.ts  ' } })
    const submit = screen.getByRole('button', { name: '发送' })
    expect((submit as HTMLButtonElement).disabled).toBe(false)
    await user.click(submit)

    expect(sendMessage).toHaveBeenCalledWith({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      title: '请帮忙',
      content: '请修复 src/a.ts',
    })
    expect(await screen.findByText('消息已发送')).toBeTruthy()
    expect((screen.getByLabelText('内容') as HTMLTextAreaElement).value).toBe('')
  })

  it('uses the shared select styling and lets the auto-handle label wrap', async () => {
    const user = userEvent.setup()
    const { store } = makeStore({ pair: { inbox: [], sent: [] } })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)

    const checkbox = screen.getByRole('checkbox', { name: '空闲时自动处理收到的请求' })
    const row = checkbox.closest('label')!
    expect(row.className).not.toContain('shrink-0')
    expect(row.querySelector('span')?.className).toContain('min-w-0')

    await user.click(screen.getByRole('button', { name: '写消息' }))
    expect(screen.getByLabelText('目标会话').className).toContain('select-chevron')
  })

  it('replies to an inbox message with replyToMessageId prefilled', async () => {
    const user = userEvent.setup()
    const sendMessage = vi.fn(async () => ({
      ok: true as const,
      result: message({ messageId: 'msg-reply' }),
    }))
    const { store } = makeStore({
      pair: { inbox: [message()], sent: [] },
      sendMessage,
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    await user.click(await screen.findByRole('button', { name: '回复' }))
    expect(screen.getByText('回复 会话二')).toBeTruthy()
    expect((screen.getByLabelText('目标会话') as HTMLSelectElement).value).toBe('s2')
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: '好的，我来处理' } })
    await user.click(screen.getByRole('button', { name: '发送' }))
    expect(sendMessage).toHaveBeenCalledWith({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: '好的，我来处理',
      replyToMessageId: 'msg-1',
    })
    // 取消回复后不再附带 replyToMessageId。
    await user.click(await screen.findByRole('button', { name: '回复' }))
    await user.click(screen.getByRole('button', { name: '取消回复' }))
    expect(screen.queryByText('回复 会话二')).toBeNull()
  })

  it('shows a readable error when sending is rejected', async () => {
    const user = userEvent.setup()
    const sendMessage = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'session_message.cross_project' },
    }))
    const { store } = makeStore({ pair: { inbox: [], sent: [] }, sendMessage })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    await user.click(screen.getByRole('button', { name: '写消息' }))
    await user.selectOptions(screen.getByLabelText('目标会话'), 's2')
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: '跨项目' } })
    await user.click(screen.getByRole('button', { name: '发送' }))
    expect((await screen.findByRole('alert')).textContent).toContain('只能给同一项目的会话发消息。')
    expect(messageErrorKey('session_message.target_not_found')).toBe(
      'messages.error.targetNotFound',
    )
    expect(messageErrorKey('session_message.self_send')).toBe('messages.error.selfSend')
    expect(messageErrorKey('rpc.internal')).toBe('messages.error.failed')
  })

  it('shows loading, failure with retry, and empty states', async () => {
    const user = userEvent.setup()
    const listMessages = vi.fn(async () => undefined)
    const { store } = makeStore({ listMessages })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    expect(await screen.findByText('读取消息失败。')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(listMessages).toHaveBeenCalledTimes(2))

    cleanup()
    const empty = makeStore({ pair: { inbox: [], sent: [] } })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, empty.store)
    expect(await screen.findByText('还没有收到消息')).toBeTruthy()
    await user.click(screen.getByRole('radio', { name: '已发送' }))
    expect(await screen.findByText('还没有发出消息')).toBeTruthy()
  })

  it('stays idle when inactive or when optional message actions are missing', async () => {
    const listMessages = vi.fn(async () => ({ inbox: [], sent: [] }))
    const inactive = makeStore({ listMessages })
    wrap(<MessagesPanel sessionId="s1" view={view} active={false} />, inactive.store)
    expect(listMessages).not.toHaveBeenCalled()
    expect(screen.getByText('正在读取消息…')).toBeTruthy()

    cleanup()
    const readOnlyStore = createStore<Record<string, unknown>>(() => ({
      sessions: [],
      messages: { s1: { inbox: [message()], sent: [] } },
    })) as unknown as SessionStore
    wrap(<MessagesPanel sessionId="s1" view={createSessionView('s1')} active />, readOnlyStore)
    expect(await screen.findByText('帮我修一下')).toBeTruthy()
    // 没有 markMessageRead 时点击不会崩溃。
    await userEvent.setup().click(screen.getByRole('button', { name: '标为已读' }))
    // 没有 sendMessage / listMessages 时仍能打开表单并看到空目标提示。
    await userEvent.setup().click(screen.getByRole('button', { name: '写消息' }))
    expect(screen.getByText('这个项目里还没有其他会话。')).toBeTruthy()
  })

  it('shows system conflict reports with the system sender and no reply button', async () => {
    const { store } = makeStore({
      pair: {
        inbox: [
          message({
            fromSessionId: undefined,
            title: 'Merge conflict in 1 file: src/a.ts',
            content: '请读取主工作区版本后重新编辑',
          }),
        ],
        sent: [],
      },
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    expect(await screen.findByText('来自 系统合并器')).toBeTruthy()
    expect(screen.getByText('请读取主工作区版本后重新编辑')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '回复' })).toBeNull()
    expect(screen.getByRole('button', { name: '标为已读' })).toBeTruthy()
  })

  it('toggles auto-handling of incoming requests and shows failures', async () => {
    const user = userEvent.setup()
    const setAutoHandleInbox = vi.fn(async () => true)
    const { store } = makeStore({ pair: { inbox: [], sent: [] }, setAutoHandleInbox })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    const box = screen.getByRole('checkbox', { name: /自动处理/ }) as HTMLInputElement
    expect(box.checked).toBe(false)
    await user.click(box)
    expect(setAutoHandleInbox).toHaveBeenCalledWith('s1', true)

    cleanup()
    const enabled = makeStore({
      pair: { inbox: [], sent: [] },
      sessions: sessions.map((item) =>
        item.sessionId === 's1' ? { ...item, autoHandleInbox: true } : item,
      ),
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, enabled.store)
    expect((screen.getByRole('checkbox', { name: /自动处理/ }) as HTMLInputElement).checked).toBe(
      true,
    )

    cleanup()
    const failing = makeStore({
      pair: { inbox: [], sent: [] },
      setAutoHandleInbox: vi.fn(async () => false),
    })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, failing.store)
    await user.click(screen.getByRole('checkbox', { name: /自动处理/ }))
    expect((await screen.findByRole('alert')).textContent).toContain('没能更新自动处理开关')
  })

  it('disables sending and shows progress while the message is in flight', async () => {
    const user = userEvent.setup()
    let resolveSend: ((value: unknown) => void) | undefined
    const sendMessage = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve
        }),
    )
    const { store } = makeStore({ pair: { inbox: [], sent: [] }, sendMessage })
    wrap(<MessagesPanel sessionId="s1" view={view} active />, store)
    await user.click(screen.getByRole('button', { name: '写消息' }))
    await user.selectOptions(screen.getByLabelText('目标会话'), 's2')
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: '稍后发送' } })
    await user.click(screen.getByRole('button', { name: '发送' }))
    expect(await screen.findByRole('button', { name: '正在发送…' })).toBeTruthy()
    resolveSend?.({ ok: true, result: message({ messageId: 'msg-slow' }) })
    expect(await screen.findByText('消息已发送')).toBeTruthy()
  })
})
