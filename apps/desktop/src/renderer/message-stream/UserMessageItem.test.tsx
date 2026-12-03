// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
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

describe('用户消息操作栏', () => {
  it('轮次开头的用户消息显示编辑、复制和删除，且不复用助手栏复制标签', () => {
    renderStream(finished())
    expect(screen.getAllByRole('button', { name: '编辑消息' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '复制' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '删除本轮' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '复制本轮回复' })).toHaveLength(2)
  })

  it('复制只写入本条用户消息正文', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderStream(finished())
    const copies = screen.getAllByRole('button', { name: '复制' })
    await userEvent.click(copies[1]!)
    expect(writeText).toHaveBeenCalledWith('第二轮问题')
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy()
  })

  it('点击删除显示内联确认条；取消回到三个图标', async () => {
    renderStream(finished())
    const deleteButtons = screen.getAllByRole('button', { name: '删除本轮' })
    await userEvent.click(deleteButtons[1]!)
    expect(screen.getByText('删除这一轮？')).toBeTruthy()
    expect(screen.getByText('这条消息和本轮回复都会移除。工作区文件不会自动恢复。')).toBeTruthy()
    const userItems = screen.getAllByRole('listitem').filter((item) =>
      within(item).queryByText('第二轮问题'),
    )
    expect(within(userItems[0]!).queryByRole('button', { name: '编辑消息' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getAllByRole('button', { name: '删除本轮' })).toHaveLength(2)
  })

  it('确认删除调用 deleteTurn，重新生成仍在助手栏', async () => {
    const deleteTurn = vi.fn(async () => true)
    renderStream(finished(), { deleteTurn })
    const userItems = screen
      .getAllByRole('listitem')
      .filter((item) => within(item).queryByText('第二轮问题'))
    await userEvent.click(within(userItems[0]!).getByRole('button', { name: '删除本轮' }))
    const confirmBar = screen.getByText('删除这一轮？').parentElement!.parentElement!
    await userEvent.click(within(confirmBar).getByRole('button', { name: '删除' }))
    expect(deleteTurn).toHaveBeenCalledWith('u2')
    expect(screen.getAllByRole('button', { name: '重新生成' })).toHaveLength(2)
  })

  it('运行中禁用用户消息操作', () => {
    renderStream(finished(), {}, true)
    for (const name of ['编辑消息', '复制', '删除本轮']) {
      for (const button of screen.getAllByRole('button', { name })) {
        expect((button as HTMLButtonElement).disabled).toBe(true)
      }
    }
  })
})
