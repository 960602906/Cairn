// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { Reasoning } from './message-stream/AssistantMessageItem.js'
import { classifyStreamingAssistantProse, liveAssistantParts } from './message-stream/model.js'
import { MessageStream } from './MessageStream.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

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
  ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
  ev(4, 'turn.started', {}),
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

describe('classifyStreamingAssistantProse', () => {
  it('treats mid-turn English narration as thinking while the turn is running', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the diff.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
    ]).messages
    const base = view([...START])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Still exploring the diff.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    const session = {
      ...base,
      runs: {
        ...base.runs,
        r1: { ...base.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 1 } },
      },
      live: { a2: live },
    } as unknown as SessionView
    expect(
      classifyStreamingAssistantProse(messages, live, session, 'Still exploring the diff.'),
    ).toBe('thinking')
  })

  it('streams the English final reply as answer after a tool-only assistant step', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
    ]).messages
    const base = view([...START])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'All checks pass; here is the summary.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    const session = {
      ...base,
      runs: {
        ...base.runs,
        r1: { ...base.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 2 } },
      },
      live: { a2: live },
    } as unknown as SessionView
    expect(
      classifyStreamingAssistantProse(
        messages,
        live,
        session,
        'All checks pass; here is the summary.',
      ),
    ).toBe('answer')
  })

  it('streams the final reply as answer after a tool-only assistant step', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
    ]).messages
    const base = view([...START])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '两个问题都已修复。',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    const session = {
      ...base,
      runs: {
        ...base.runs,
        r1: { ...base.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 2 } },
      },
      live: { a2: live },
    } as unknown as SessionView
    expect(classifyStreamingAssistantProse(messages, live, session, '两个问题都已修复。')).toBe(
      'answer',
    )
  })

  it('treats first-stream English planning as thinking', () => {
    const messages = view(START).messages
    const session = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })

  it('treats first-stream Chinese planning in the content channel as thinking', () => {
    const messages = view(START).messages
    const session = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '我先读一下差异，确认改动范围。',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(messages, live, session, live.text)).toBe('thinking')
  })
})

describe('liveAssistantParts', () => {
  it('folds assistant-channel planning into reasoning while streaming', () => {
    const messages = view(START).messages
    const session = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Now P1-6. Let me read the checkpoint chain.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '',
      reasoningText: 'Now P1-6. Let me read the checkpoint chain.',
    })
  })

  it('keeps the final reply in the answer channel after a completed tool round', () => {
    const messages = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
    ]).messages
    const session = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '你好，改动已经就绪。',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '你好，改动已经就绪。',
      reasoningText: '',
    })
  })

  it('routes Chinese planning in the content channel to the thinking region while streaming', () => {
    const messages = view(START).messages
    const session = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '我先读一下差异，确认改动范围。',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveAssistantParts(live, messages, session)).toEqual({
      answerText: '',
      reasoningText: '我先读一下差异，确认改动范围。',
    })
  })
})

describe('Reasoning presentation', () => {
  it('renders expanded thinking without a background fill or border', () => {
    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Reasoning text="Plan the next step." expandedWhileActive />
      </I18nextProvider>,
    )
    const body = container.querySelector('[data-thinking-body]')
    expect(body).toBeTruthy()
    expect(body?.className).toMatch(/border-l/)
    expect(body?.className).not.toMatch(/bg-sunk/)
    expect(body?.className).not.toMatch(/border-hairline/)
  })
})

describe('MessageStream thinking display', () => {
  it('shows streaming thinking in the thinking region instead of the body', () => {
    const stream = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = reduceSessionEvents(stream, [
      ev(6, 'message.assistant.delta', {
        messageId: 'm1',
        text: 'Now P1-6. Let me read the checkpoint chain.',
      }),
    ])
    renderStream(live)
    const thinking = screen.getByRole('button', { name: /思考/ })
    expect(thinking.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
    expect(screen.queryAllByText('Now P1-6. Let me read the checkpoint chain.')).toHaveLength(1)
  })

  it('streams an English final reply in the body after a tool round', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(6, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
    ])
    const live = reduceSessionEvents(stream, [
      ev(7, 'message.assistant.delta', {
        messageId: 'a2',
        text: 'All checks pass; here is the summary.',
      }),
    ])
    const { container } = renderStream(live)
    const streamItem = container.querySelector('[data-stream-item][aria-busy="true"]')
    expect(streamItem?.textContent).toContain('All checks pass')
    expect(container.querySelector('.stream-caret')).toBeTruthy()
    expect(screen.queryByText('All checks pass', { selector: '[data-thinking-body]' })).toBeNull()
  })

  it('shows Chinese planning in the thinking region instead of the body', () => {
    const stream = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = reduceSessionEvents(stream, [
      ev(6, 'message.assistant.delta', {
        messageId: 'm1',
        text: '我先读一下差异，确认改动范围。',
      }),
    ])
    renderStream(live)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/我先读一下差异/)).toBeTruthy()
    expect(document.querySelector('[data-stream-item][aria-busy="true"]')).toBeNull()
  })

  it('expands the activity group while running so thinking stays visible above tool rows', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.started', { toolCallId: 'tc1' }),
    ])
    const live = reduceSessionEvents(stream, [
      ev(8, 'message.reasoning.delta', { messageId: 'a3', text: 'Checking results.' }),
    ])
    const running = {
      ...live,
      runs: {
        ...live.runs,
        r1: { ...live.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 2 } },
      },
    } as unknown as SessionView
    renderStream(running)
    const group = screen.getByRole('button', { name: /读取/ })
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Now P1-6/)).toBeTruthy()
    expect(screen.getByText(/Checking results/)).toBeTruthy()
    expect(screen.getAllByText(/a\.ts/).length).toBeGreaterThan(0)
  })

  it('collapses thinking after the final answer is persisted', () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('两个小修复已经做完。'),
        model,
      }),
      ev(7, 'turn.completed', { durationMs: 10 }),
    ])
    renderStream(stream)
    const collapsed = screen.getByRole('button', { name: /思考/ })
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(collapsed.textContent).toMatch(/Now P1-6/)
    expect(screen.getByText('两个小修复已经做完。')).toBeTruthy()
    const thinkingBody = document.querySelector('[data-thinking-body]')
    expect(thinkingBody === null || thinkingBody.closest('.hidden') !== null).toBe(true)
  })

  it('keeps thinking expanded while the turn is still running', async () => {
    const base = view([...START, ev(5, 'run.state.changed', { from: 'idle', to: 'thinking' })])
    const live = reduceSessionEvents(base, [
      ev(6, 'message.reasoning.delta', { messageId: 'm1', text: '推理中' }),
    ])
    const running = {
      ...live,
      runs: {
        ...live.runs,
        r1: { ...live.runs.r1!, turn: { turnId: 't1', status: 'running', stepCount: 1 } },
      },
    } as unknown as SessionView
    renderStream(running)
    expect(screen.getByRole('button', { name: /思考/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('does not auto-collapse thinking after the user expands it', async () => {
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Now P1-6. Let me read the checkpoint chain.'),
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('两个小修复已经做完。'),
        model,
      }),
      ev(7, 'turn.completed', { durationMs: 10 }),
    ])
    renderStream(stream)
    const trigger = screen.getByRole('button', { name: /思考/ })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await act(async () => {})
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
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
