// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { Reasoning } from './message-stream/AssistantMessageItem.js'
import { groupMessages, liveAssistantParts } from './message-stream/model.js'
import { MessageStream } from './MessageStream.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(cleanup)

const model = { providerId: 'openai', modelId: 'gpt-test' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (t: string) => [{ type: 'text' as const, text: t }]

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const evStep = (
  seq: number,
  type: string,
  payload: object,
  turnId = 't1',
  stepId = 'st1',
): EventEnvelope => ({ ...ev(seq, type, payload, turnId), stepId }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

const START: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', {
    agent: { id: 'builtin.coder', version: 1 },
    model,
    mode: 'interactive',
    limits,
  }),
  ev(3, 'message.user', { messageId: 'u1', content: text('修一下这里的测试') }),
  ev(4, 'turn.started', {}),
]

const START_WITH_STEP: EventEnvelope[] = [
  ...START,
  ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' }),
  evStep(6, 'step.started', { model }),
]

const completeToolRound = (seq: number, toolCallId = 'tc1'): EventEnvelope[] => [
  ev(seq, 'tool.requested', { toolCallId, name: 'read_file', input: { path: 'a.ts' } }),
  ev(seq + 1, 'tool.completed', {
    toolCallId,
    output: text('ok'),
    truncated: false,
    durationMs: 1,
  }),
]

const emptyStore = () =>
  createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    awaitingTurn: {},
    approvals: {},
    changes: {},
    settings: { providers: [] },
    agents: [],
    sendPrompt: vi.fn(),
  })) as unknown as SessionStore

const renderStream = (stream: SessionView) =>
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={emptyStore()}>
        <MessageStream view={stream} onOpenPlan={vi.fn()} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )

describe('liveAssistantParts', () => {
  it('keeps every content-channel delta in the body, including mid-turn planning', () => {
    const session = view(START_WITH_STEP)
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, session.messages, session)).toEqual({
      answerText: live.text,
      reasoningText: '',
    })
  })

  it('splits think tags into reasoning and body without moving prose to thinking', () => {
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '<thinking>Planning steps.</thinking>Shipped the patch.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live)).toEqual({
      answerText: 'Shipped the patch.',
      reasoningText: 'Planning steps.',
    })
  })

  it('does not duplicate identical reasoning and content into the body', () => {
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Overlap duplicate.',
      reasoning: 'Overlap duplicate.',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live)).toEqual({
      answerText: '',
      reasoningText: 'Overlap duplicate.',
    })
  })

  it('strips a shared reasoning prefix from streamed content', () => {
    const prefix = 'Planning pass. '
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: `${prefix}Here is the fix.`,
      reasoning: prefix,
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live)).toEqual({
      answerText: 'Here is the fix.',
      reasoningText: prefix,
    })
  })
})

describe('Reasoning presentation', () => {
  it('is collapsed by default and mounts the hidden body only when requested', () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Reasoning text="Plan the next step." mountCollapsed />
      </I18nextProvider>,
    )
    const trigger = screen.getByRole('button', { name: '思考过程' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    const body = container.querySelector('[data-thinking-body]')
    expect(body).toBeTruthy()
    expect(body?.closest('.hidden')).toBeTruthy()
  })

  it('expands on click without a background fill or border', async () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Reasoning text="Plan the next step." streaming />
      </I18nextProvider>,
    )
    const trigger = screen.getByRole('button', { name: '思考过程' })
    await userEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const body = container.querySelector('[data-thinking-body]')
    expect(body).toBeTruthy()
    expect(body?.className).toMatch(/border-l/)
    expect(body?.className).not.toMatch(/bg-sunk/)
    expect(body?.className).not.toMatch(/border-hairline/)
    expect(body?.className).toContain('[overflow-wrap:anywhere]')
    expect(container.querySelector('.stream-caret')).toBeTruthy()
  })
})

describe('MessageStream thinking display', () => {
  it('streams prose in the body even during a tool-capable turn', () => {
    const stream = view(START_WITH_STEP)
    const live = reduceSessionEvents(stream, [
      ev(7, 'message.assistant.delta', {
        messageId: 'm1',
        text: '我先读一下差异，确认改动范围。',
      }),
    ])
    const { container } = renderStream(live)
    const streamItem = container.querySelector('[data-stream-item][aria-busy="true"]')
    expect(streamItem?.textContent).toContain('我先读一下差异')
    expect(screen.queryByRole('button', { name: /思考/ })).toBeNull()
  })

  it('keeps streaming reasoning collapsed by default and does not auto-expand while running', async () => {
    const base = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        reasoning: { type: 'text', text: '推理中' },
        toolCalls: [],
        model,
      }),
    ])
    const running = {
      ...base,
      runs: {
        ...base.runs,
        r1: { ...base.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 1 } },
      },
    } as unknown as SessionView
    const store = emptyStore()
    const ui = (stream: SessionView) => (
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <MessageStream view={stream} />
        </SessionStoreProvider>
      </I18nextProvider>
    )
    const rendered = render(ui(running))
    const trigger = screen.getByRole('button', { name: /思考/ })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('推理中')
    expect(document.querySelector('[data-thinking-body]')?.closest('.hidden')).toBeTruthy()

    await userEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[data-thinking-body]')?.textContent).toContain('推理中')

    // 轮次状态变化不再自动把它翻回去。
    rendered.rerender(ui(base))
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the activity group collapsed while tools run and after the turn completes', async () => {
    const running = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(7, 'tool.started', { toolCallId: 'tc1' }),
      ev(8, 'message.reasoning.delta', { messageId: 'a2', text: 'Checking results.' }),
    ])
    const withRunningTurn = {
      ...running,
      runs: {
        ...running.runs,
        r1: { ...running.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 2 } },
      },
    } as unknown as SessionView
    renderStream(withRunningTurn)
    const group = screen.getByRole('button', { name: /读取/ })
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[data-activity-group]')?.getAttribute('aria-expanded')).toBe(
      'false',
    )

    await userEvent.click(group)
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByText(/Checking results\./).length).toBeGreaterThan(0)
  })

  it('renders mid-turn prose outside the activity group and hides only thinking/tools', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('我先看一下配置。'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: [],
        toolCalls: [{ id: 'tc2', name: 'search', input: { query: 'x' } }],
        model,
      }),
      ev(7, 'message.assistant.completed', {
        messageId: 'a3',
        content: text('改好了。'),
        model,
      }),
      ev(8, 'turn.completed', { durationMs: 10 }),
    ])
    renderStream(stream)
    expect(screen.getByText('我先看一下配置。')).toBeTruthy()
    expect(screen.getByText('改好了。')).toBeTruthy()
    const group = containerActivityGroup()
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('[data-activity-group]')).toHaveLength(1)
  })

  it('puts thinking before prose and tool calls after it without folding prose', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('最终说明放在正文。'),
        reasoning: { text: '先想一想', providerId: 'openai' },
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'turn.completed', { durationMs: 10 }),
    ])
    renderStream(stream)
    const thinking = screen.getByRole('button', { name: /思考/ })
    expect(thinking.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('最终说明放在正文。')).toBeTruthy()
    const group = containerActivityGroup()
    expect(group.getAttribute('aria-expanded')).toBe('false')
  })

  it('does not leak delegated child live text into the parent stream body', () => {
    const parent = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc-delegate', name: 'delegate', input: { task: '子任务' } }],
        model,
      }),
    ])
    const withChild = {
      ...parent,
      runs: {
        ...parent.runs,
        'r-child': { runId: 'r-child', parentRunId: 'r1' },
      },
      live: {
        'l-child': {
          messageId: 'l-child',
          runId: 'r-child',
          turnId: 't-child',
          text: '子 Agent 正文',
          reasoning: '',
          lastDeltaSeq: 1,
          startedAt: 1,
        },
      },
    } as unknown as SessionView
    renderStream(withChild)
    expect(screen.queryByText('子 Agent 正文')).toBeNull()
  })
})

function containerActivityGroup(): HTMLElement {
  const node = document.querySelector<HTMLElement>('[data-activity-group]')
  expect(node).toBeTruthy()
  return node!
}

describe('message-stream grouping', () => {
  it('keeps all assistant prose outside activity groups', () => {
    const session = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Interim planning only.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Final user-visible conclusion.'),
        toolCalls: [{ id: 'tc2', name: 'read_file', input: { path: 'b.ts' } }],
        model,
      }),
      ...completeToolRound(7, 'tc1'),
    ])
    const items = groupMessages(session.messages)
    expect(
      items.map((item) => (item.kind === 'message' ? `m:${item.message.messageId}` : 'activity')),
    ).toEqual(['m:u1', 'm:a1', 'activity', 'm:a2', 'activity'])
  })

  it('renders standalone user messages outside activity groups', () => {
    const session = view(START_WITH_STEP)
    const items = groupMessages(session.messages)
    expect(items[0]?.kind).toBe('message')
    expect(items[0]?.kind === 'message' && items[0].message.role).toBe('user')
  })

  it('joins assistant steps with tools into one activity group', () => {
    const session = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: [],
        toolCalls: [{ id: 'tc2', name: 'search', input: { query: 'x' } }],
        model,
      }),
    ])
    const items = groupMessages(session.messages)
    const activities = items.filter((item) => item.kind === 'activity_group')
    expect(activities).toHaveLength(1)
  })
})
