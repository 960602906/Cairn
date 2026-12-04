// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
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
