import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import {
  classifyStreamingAssistantProse,
  liveAssistantParts,
  liveStreamingShowsAnswerChannel,
} from './streaming-prose.js'

const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const model = { providerId: 'openai', modelId: 'gpt-test' }
const text = (t: string) => [{ type: 'text' as const, text: t }]

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const evStep = (seq: number, type: string, payload: object, turnId = 't1', stepId = 'st1') =>
  ({ ...ev(seq, type, payload, turnId), stepId }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

const completeToolRound = (seq: number, toolCallId = 'tc1'): EventEnvelope[] => [
  ev(seq, 'tool.requested', { toolCallId, name: 'read_file', input: { path: 'a.ts' } }),
  ev(seq + 1, 'tool.completed', {
    toolCallId,
    output: text('ok'),
    truncated: false,
    durationMs: 1,
  }),
]

describe('streaming-prose', () => {
  it('keeps mid-turn prose in thinking when tools on the turn started before the live message', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text('fix locale paths under packages/i18n/locales'),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'tool.requested', { toolCallId: 'tc0', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Reading the requested file.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 50,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('does not promote live prose when the prior completed round never invoked tools', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('Cairn 是做什么的') }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me answer that.'),
        toolCalls: [],
        model,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Continuing the reply.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('keeps prose-plus-tools follow-on planning in thinking after step.started on the next step', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text(
          'Please read the checkpoint chain and fix locale paths under packages/i18n/locales.',
        ),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Next I will patch the fallback chain.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe('')
  })

  it('promotes prose-plus-tools finals through liveStreaming when a second prior assistant exists', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text(
          'Please read the checkpoint chain and fix locale paths under packages/i18n/locales.',
        ),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
      ev(11, 'message.assistant.completed', {
        messageId: 'a1b',
        content: text('Next I will patch the fallback chain.'),
        toolCalls: [],
        model,
      }),
      evStep(12, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st2'),
      evStep(13, 'step.started', { model }, 't1', 'st3'),
    ])
    const live = {
      messageId: 'a3',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
  })

  it('streams tool-only finals in the body once step.started follows the completed tool round', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text(
          'Please read the checkpoint chain and fix locale paths under packages/i18n/locales.',
        ),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
  })

  it('streams post-tool prose in the body when the user turn requested reply-only', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text('Answer in one sentence; do not use tools.'),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Summary only.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('streams prose-only finals after two prior assistants when tools already finished', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text('Cairn 是做什么的'),
      }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Scanning the repo layout first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'README.md' } }],
        model,
      }),
      ...completeToolRound(6, 'tc1'),
      ev(8, 'message.assistant.completed', {
        messageId: 'a1b',
        content: text('Here is what I learned.'),
        toolCalls: [],
        model,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Cairn 帮助你在本地项目里运行编码 Agent。',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })
})
