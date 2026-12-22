// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSessionView,
  reduceSessionEvents,
  type SessionView,
  type UserMessageView,
} from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { UserMessage } from './UserMessageItem.js'
import { MessageStream } from '../MessageStream.js'

afterEach(cleanup)

const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (t: string) => [{ type: 'text' as const, text: t }]

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

const START: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
  ev(3, 'message.user', { messageId: 'u1', content: text('第一轮问题') }),
  ev(4, 'turn.started', {}),
]

const finished = () =>
  view([
    ...START,
    ev(5, 'message.assistant.completed', { messageId: 'a1', content: text('回答一'), model }),
    ev(6, 'turn.completed', { durationMs: 5 }),
    ev(7, 'message.user', { messageId: 'u2', content: text('第二轮问题') }, 't2'),
    ev(8, 'turn.started', {}, 't2'),
    ev(9, 'message.assistant.completed', { messageId: 'a2', content: text('回答二'), model }, 't2'),
    ev(10, 'turn.completed', { durationMs: 5 }, 't2'),
  ])

function renderStream(
  stream: SessionView,
  actions: {
    editMessage?: ReturnType<typeof vi.fn>
    regenerate?: ReturnType<typeof vi.fn>
    deleteTurn?: ReturnType<typeof vi.fn>
  } = {},
  awaiting = false,
) {
  const store = createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    awaitingTurn: awaiting ? { s1: true } : {},
    approvals: {},
    changes: {},
    projects: [],
    agents: [],
    settings: { providers: [] },
    sendPrompt: vi.fn(),
    editMessage: actions.editMessage ?? vi.fn(async () => true),
    regenerate: actions.regenerate ?? vi.fn(async () => true),
    deleteTurn: actions.deleteTurn ?? vi.fn(async () => true),
  })) as unknown as SessionStore
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <MessageStream view={stream} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

function userTurnGroup(messageText: string) {
  const item = screen.getAllByRole('listitem').find((li) => within(li).queryByText(messageText))
  expect(item).toBeTruthy()
  return within(item!).getByTestId('user-turn-hover')
}

/** jsdom 不应用 Tailwind group-hover；悬停后再聚焦，与 focus-within 路径一致。 */
async function revealUserActions(messageText: string) {
  const group = userTurnGroup(messageText)
  await userEvent.hover(group)
  within(group).getByRole('button', { name: '编辑消息' }).focus()
}

describe('用户消息气泡宽度', () => {
  const baseView = view([
    ...START.slice(0, 2),
    ev(3, 'message.user', { messageId: 'u1', content: text('短') }),
    ev(4, 'turn.started', {}),
    ev(5, 'message.assistant.completed', { messageId: 'a1', content: text('回答'), model }),
    ev(6, 'turn.completed', { durationMs: 5 }),
  ])

  function renderUserMessage(messageText: string) {
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's1',
      awaitingTurn: {},
      approvals: {},
      changes: {},
      projects: [],
      agents: [],
      settings: { providers: [] },
      sendPrompt: vi.fn(),
      editMessage: vi.fn(async () => true),
      regenerate: vi.fn(async () => true),
      deleteTurn: vi.fn(async () => true),
    })) as unknown as SessionStore
    const message = baseView.messages.find(
      (entry) => entry.role === 'user' && textOfUser(entry) === messageText,
    ) as UserMessageView | undefined
    expect(message).toBeTruthy()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <UserMessage message={message!} view={baseView} canEdit turnNumber={1} turnCount={1} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    return screen.getByTestId('user-turn-hover')
  }

  const textOfUser = (message: { readonly content: readonly { type: string; text?: string }[] }) =>
    message.content
      .flatMap((part) => (part.type === 'text' && part.text ? [part.text] : []))
      .join('')

  it('短正文时气泡随内容收缩（w-fit + max-w）', () => {
    const group = renderUserMessage('短')
    expect(group.className).toContain('w-fit')
    expect(group.className).toContain('max-w-[78%]')
    expect(group.className).not.toContain('w-full')
  })

  it('超长网址在气泡内可换行且仍可点击', () => {
    const longUrl =
      'http://120.78.154.28:40008/doc.html#/jlt/%E6%B1%A1%E6%9F%93%E7%9B%91%E6%B5%8B/%E6%9F%A5%E8%AF%A2%E6%B1%A1%E6%9F%93%E7%89%A9%E5%AE%9E%E6%97%B6%E6%95%B0%E6%8D%AE'
    const group = renderLongUserMessage(`${longUrl}\n根据接口文档修改`)
    const link = within(group).getByRole('link')
    expect(link.getAttribute('href')).toBe(longUrl)
    expect(link.className).toContain('[overflow-wrap:anywhere]')
    expect(group.querySelector('p')?.className).toContain('break-words')
  })

  function renderLongUserMessage(long: string) {
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's1',
      awaitingTurn: {},
      approvals: {},
      changes: {},
      projects: [],
      agents: [],
      settings: { providers: [] },
      sendPrompt: vi.fn(),
      editMessage: vi.fn(async () => true),
      regenerate: vi.fn(async () => true),
      deleteTurn: vi.fn(async () => true),
    })) as unknown as SessionStore
    const longView = view([
      ...START.slice(0, 2),
      ev(3, 'message.user', { messageId: 'u1', content: text(long) }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', { messageId: 'a1', content: text('回答'), model }),
      ev(6, 'turn.completed', { durationMs: 5 }),
    ])
    const message = longView.messages.find((entry) => entry.role === 'user') as UserMessageView
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <UserMessage message={message} view={longView} canEdit turnNumber={1} turnCount={1} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    return screen.getByTestId('user-turn-hover')
  }

  it('长正文仍受 max-w-[78%] 限制', () => {
    const group = renderLongUserMessage('这是一段很长的用户消息，'.repeat(30))
    expect(group.className).toContain('max-w-[78%]')
    expect(group.className).toContain('w-fit')
  })

  it('短消息不出现展开按钮', () => {
    const group = renderUserMessage('短')
    expect(within(group).queryByRole('button', { name: '展开' })).toBeNull()
  })

  it('长消息默认折叠为 8 行，可展开和收起', async () => {
    const group = renderLongUserMessage('这是一段很长的用户消息，'.repeat(30))
    const content = group.querySelector<HTMLElement>('[data-collapsible-content]')
    expect(content).not.toBeNull()
    const expand = within(group).getByRole('button', { name: '展开' })
    expect(expand.getAttribute('aria-expanded')).toBe('false')
    expect(content?.getAttribute('data-collapsed')).toBe('true')
    expect(content?.className).toContain('line-clamp-[8]')

    await userEvent.click(expand)
    expect(content?.getAttribute('data-collapsed')).toBe('false')
    expect(content?.className ?? '').not.toContain('line-clamp-[8]')
    const collapse = within(group).getByRole('button', { name: '收起' })
    expect(collapse.getAttribute('aria-expanded')).toBe('true')

    await userEvent.click(collapse)
    expect(content?.getAttribute('data-collapsed')).toBe('true')
    expect(within(group).getByRole('button', { name: '展开' })).toBeTruthy()
  })

  it('编辑模式仍使用 capped 宽度的编辑区', async () => {
    const group = renderUserMessage('短')
    await userEvent.hover(group)
    within(group).getByRole('button', { name: '编辑消息' }).focus()
    await userEvent.click(within(group).getByRole('button', { name: '编辑消息' }))
    const editor = screen.getByRole('textbox', { name: '编辑消息' }).parentElement as HTMLDivElement
    expect(editor.className).toContain('max-w-[78%]')
    expect(editor.className).toContain('w-full')
    expect(screen.getByRole('textbox', { name: '编辑消息' }).className).toContain('w-full')
  })
})

describe('用户消息操作栏', () => {
  it('默认隐藏图标行，并带悬停 / focus-within 显示样式', () => {
    renderStream(finished())
    const actions = screen.getAllByTestId('user-message-actions')
    expect(actions).toHaveLength(2)
    for (const row of actions) {
      expect(row.className).toContain('opacity-0')
      expect(row.className).toContain('group-hover/user-turn:opacity-100')
      expect(row.className).toContain('group-focus-within/user-turn:opacity-100')
    }
  })

  it('键盘 focus-within 时仍可操作图标按钮', async () => {
    renderStream(finished())
    const group = userTurnGroup('第二轮问题')
    const edit = within(group).getByRole('button', { name: '编辑消息' })
    edit.focus()
    expect(group.contains(document.activeElement)).toBe(true)
    const row = within(group).getByTestId('user-message-actions')
    expect(row.className).toContain('group-focus-within/user-turn:opacity-100')
    await userEvent.click(edit)
    expect(screen.getByRole('textbox', { name: '编辑消息' })).toBeTruthy()
  })

  it('复制只写入本条用户消息正文', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderStream(finished())
    await revealUserActions('第二轮问题')
    await userEvent.click(within(userTurnGroup('第二轮问题')).getByRole('button', { name: '复制' }))
    expect(writeText).toHaveBeenCalledWith('第二轮问题')
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy()
  })

  it('正文为空时禁用复制，编辑和删除仍可用', () => {
    renderStream(
      view([
        ...START.slice(0, 2),
        ev(3, 'message.user', { messageId: 'u1', content: [] }),
        ...START.slice(3),
        ev(5, 'message.assistant.completed', { messageId: 'a1', content: text('回答一'), model }),
        ev(6, 'turn.completed', { durationMs: 5 }),
      ]),
    )
    const group = screen.getAllByTestId('user-turn-hover')[0]!
    expect(
      (within(group).getByRole('button', { name: '复制' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (within(group).getByRole('button', { name: '编辑消息' }) as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  it('删除确认条始终显示，不依赖悬停；取消后回到图标行', async () => {
    renderStream(finished())
    await revealUserActions('第二轮问题')
    const group = userTurnGroup('第二轮问题')
    await userEvent.click(within(group).getByRole('button', { name: '删除本轮' }))
    const confirmBar = screen.getByTestId('user-message-delete-confirm')
    expect(confirmBar.className).not.toContain('opacity-0')
    expect(screen.getByText('删除这一轮？')).toBeTruthy()
    await userEvent.unhover(group)
    expect(screen.getByText('删除这一轮？')).toBeTruthy()
    expect(within(group).queryByRole('button', { name: '编辑消息' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(within(group).getByTestId('user-message-actions')).toBeTruthy()
  })

  it('确认删除调用 deleteTurn，重新生成仍在助手栏', async () => {
    const deleteTurn = vi.fn(async () => true)
    renderStream(finished(), { deleteTurn })
    await revealUserActions('第二轮问题')
    const group = userTurnGroup('第二轮问题')
    await userEvent.click(within(group).getByRole('button', { name: '删除本轮' }))
    const confirmBar = screen.getByTestId('user-message-delete-confirm')
    await userEvent.click(within(confirmBar).getByRole('button', { name: '删除' }))
    expect(deleteTurn).toHaveBeenCalledWith('u2')
    expect(screen.getAllByRole('button', { name: '重新生成' })).toHaveLength(2)
  })

  it('删除进行中重复确认只调用一次', async () => {
    let resolveDelete!: () => void
    const deleteTurn = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveDelete = () => resolve(true)
        }),
    )
    renderStream(finished(), { deleteTurn })
    await revealUserActions('第二轮问题')
    const group = userTurnGroup('第二轮问题')
    await userEvent.click(within(group).getByRole('button', { name: '删除本轮' }))
    const confirm = within(screen.getByTestId('user-message-delete-confirm')).getByRole('button', {
      name: '删除',
    })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(deleteTurn).toHaveBeenCalledTimes(1)
    await act(async () => {
      resolveDelete()
      await Promise.resolve()
    })
  })

  it('运行中禁用用户消息操作', async () => {
    renderStream(finished(), {}, true)
    await revealUserActions('第二轮问题')
    const group = userTurnGroup('第二轮问题')
    for (const name of ['编辑消息', '复制', '删除本轮']) {
      for (const button of within(group).getAllByRole('button', { name })) {
        expect((button as HTMLButtonElement).disabled).toBe(true)
      }
    }
  })
})

describe('@会话 引用', () => {
  const session = (sessionId: string, title: string) => ({
    sessionId,
    title,
    projectPath: '/w',
    status: 'idle' as const,
    createdAt: 1,
    updatedAt: 1,
  })
  const sessionView = view([
    ...START.slice(0, 2),
    ev(3, 'message.user', {
      messageId: 'u1',
      content: text('@会话二 把改动同步过去'),
      sessions: [{ sessionId: 's2', title: '会话二' }],
    }),
    ev(4, 'turn.started', {}),
    ev(5, 'message.assistant.completed', { messageId: 'a1', content: text('好'), model }),
    ev(6, 'turn.completed', { durationMs: 5 }),
  ])

  it('高亮会话引用，编辑重发时保留目标会话', async () => {
    const editMessage = vi.fn(async () => true)
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's1',
      awaitingTurn: {},
      approvals: {},
      changes: {},
      projects: [],
      agents: [],
      sessions: [session('s1', '当前'), session('s2', '会话二')],
      settings: { providers: [] },
      sendPrompt: vi.fn(),
      editMessage,
      regenerate: vi.fn(async () => true),
      deleteTurn: vi.fn(async () => true),
    })) as unknown as SessionStore
    const message = sessionView.messages.find((entry) => entry.role === 'user') as UserMessageView
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <UserMessage message={message} view={sessionView} canEdit turnNumber={1} turnCount={1} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(document.querySelector('[data-token="session"]')?.textContent).toContain('@会话二')
    const group = screen.getByTestId('user-turn-hover')
    await userEvent.hover(group)
    within(group).getByRole('button', { name: '编辑消息' }).focus()
    await userEvent.click(within(group).getByRole('button', { name: '编辑消息' }))
    const editor = screen.getByRole('textbox', { name: '编辑消息' })
    await userEvent.type(editor, ' 补充说明')
    await userEvent.click(screen.getByRole('button', { name: '保存并重发' }))
    await vi.waitFor(() => expect(editMessage).toHaveBeenCalled())
    expect(editMessage).toHaveBeenCalledWith(
      'u1',
      '@会话二 把改动同步过去 补充说明',
      expect.objectContaining({
        sessions: [{ sessionId: 's2', title: '会话二' }],
        sessionNames: expect.arrayContaining(['会话二', 's2']),
      }),
    )
  })
})
