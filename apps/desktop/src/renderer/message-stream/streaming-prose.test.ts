import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import * as agentToolExposure from './agent-tool-exposure.js'
import {
  classifyStreamingAssistantProse,
  liveAssistantParts,
  liveOnStepAfterCompletedToolRound,
  liveOnStepAfterPriorAssistantMessage,
  liveStreamingShowsAnswerChannel,
  turnHasProseOnlyAssistantAfterLastCompletedToolBoundary,
  turnHasToolActivityAfterLastCompletedToolBoundary,
} from './streaming-prose.js'
import {
  userTurnMayLeadToToolSteps,
  userTurnStreamsBodyByUserConstraint,
} from './user-turn-signals.js'
import type { AssistantMessageView, LiveMessageView } from '@cairn/core'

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
  it('promotes first-stream live prose when the run does not expose model tools', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.chat', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', {
        messageId: 'u1',
        content: text('explain what Cairn does'),
      }),
      ev(4, 'turn.started', {}),
    ])
    const live: LiveMessageView = {
      messageId: 'a1',
      runId: 'r1',
      turnId: 't1',
      text: 'Cairn is a local agent workbench.',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    try {
      expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps first-stream prose in thinking when a tool was already requested on the turn', () => {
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
    const live: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Starting the read.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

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

  it('streams prose-plus-tools finals in the body once the next step.started follows one completed tool step', () => {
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
        content: text('给我讲讲 Cairn 是做什么的'),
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

  it('streams prose-plus-tools finals in the body after interim planning and the next step.started', () => {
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
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
        session,
        session.messages,
        't1',
        'r1',
      ),
    ).toBe(true)
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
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
      ev(11, 'message.assistant.completed', {
        messageId: 'a1b',
        content: text('Read complete.'),
        toolCalls: [],
        model,
      }),
      evStep(12, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st2'),
      evStep(13, 'step.started', { model }, 't1', 'st3'),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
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

  it('streams prose-only finals after a prose-only follow-up once step.started follows tools', () => {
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
        content: text('这个项目是做什么的'),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Scanning the repo layout first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'README.md' } }],
        model,
      }),
      ...completeToolRound(7, 'tc1'),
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
        content: text('Here is what I learned.'),
        toolCalls: [],
        model,
      }),
      evStep(12, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st2'),
      evStep(13, 'step.started', { model }, 't1', 'st3'),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: '这是一个帮助你在本地运行编码 Agent 的工作台。',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('classifies streamed prose as answer once the turn has completed', () => {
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
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Planning only.'),
        toolCalls: [],
        model,
      }),
      ev(6, 'turn.completed', { durationMs: 1 }),
    ])
    const live: LiveMessageView = {
      messageId: 'a1',
      runId: 'r1',
      turnId: 't1',
      text: 'Planning only.',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('classifies empty streamed prose as thinking', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('解释一下') }),
      ev(4, 'turn.started', {}),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '   ',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('promotes CJK ordinary turns through liveStreamingShowsAnswerChannel on the first stream', () => {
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
        content: text('为什么界面会闪一下？只回答，不要调用工具'),
      }),
      ev(4, 'turn.started', {}),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '通常与列表重排有关。',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
  })

  it('keeps prose-plus-tools interim planning in thinking before the next step starts', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me inspect the locale paths first.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Next I will patch the fallback chain.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('promotes post-tool finals for non-coding turns through liveStreamingShowsAnswerChannel', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.chat', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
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
      text: 'Summary for the user.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
  })

  it('leaves structured JSON deltas on the answer channel', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('review') }),
      ev(4, 'turn.started', {}),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '{"findings":[]}',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe('{"findings":[]}')
  })

  it('parses think tags in streamed content before routing', () => {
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
        content: text('implement feature x under packages/desktop/src'),
      }),
      ev(4, 'turn.started', {}),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: '<thinking>Planning steps.</thinking>Shipped the patch.',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    const parts = liveAssistantParts(live, session.messages, session)
    expect(parts.reasoningText).toContain('Planning steps.')
    expect(parts.reasoningText).toContain('Shipped the patch.')
    expect(parts.answerText).toBe('')
  })

  it('promotes post-tool streaming through liveStreaming when the run exposes no model tools', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.chat', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Scanning.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: {} }],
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
      text: 'Final summary.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    const spy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    try {
      expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('classifies persisted-turn prose as answer even on tool-capable agents', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('implement x') }),
      ev(4, 'turn.started', {}),
      ev(5, 'turn.completed', { durationMs: 1 }),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Done.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('returns thinking from liveStreamingShowsAnswerChannel when prior assistants never used tools', () => {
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
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Draft only.'),
        toolCalls: [],
        model,
      }),
    ])
    const live = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Follow-on.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('requires step.started after the last completed tool for liveOnStepAfter', () => {
    const base = view([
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Follow-on',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(liveOnStepAfterCompletedToolRound(base, live)).toBe(false)
  })

  it('detects liveOnStepAfter when the completed tool round ended in failed status', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(8, 'tool.failed', {
        toolCallId: 'tc1',
        error: 'boom',
        durationMs: 1,
      }),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Recovering from the failure.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(true)
  })

  it('detects liveOnStepAfter once step.started follows a completed tool round', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Summary',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(true)
  })

  it('returns false from liveOnStepAfter when the turn has finished', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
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
      ev(11, 'turn.completed', { durationMs: 1 }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Late stream',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(false)
  })

  it('returns false from liveOnStepAfter while tool work is still open', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'While tool runs',
      reasoning: '',
      lastDeltaSeq: 8,
      startedAt: 8,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(false)
  })

  it('returns false from liveOnStepAfter when the active step is not running', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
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
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Between steps',
      reasoning: '',
      lastDeltaSeq: 10,
      startedAt: 10,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(false)
  })

  it('returns false from liveOnStepAfter when no completed tools exist on the turn', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
      ev(4, 'turn.started', {}),
    ])
    const live: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Body',
      reasoning: '',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(false)
  })

  it('returns false from liveOnStepAfter when the live turn id does not match the running turn', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't2',
      text: 'Wrong turn',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(false)
  })

  it('routes first-stream prose to thinking when the turn already requested tools', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('implement the fold') }),
      ev(4, 'turn.started', {}),
      ev(5, 'tool.requested', { toolCallId: 'tc0', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Reading workspace files.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('keeps mid-turn prose in thinking when prior assistants exist without a completed tool round', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts paths') }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Draft'),
        toolCalls: [],
        model,
      }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'More draft',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('promotes tool-only post-tool finals for non-coding agents via liveStreaming', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.chat', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: {} }],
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Here is the answer.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
  })

  it('routes first-stream prose to thinking when tools were requested before the live stream started', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('implement fold') }),
      ev(4, 'turn.started', {}),
      ev(5, 'tool.requested', { toolCallId: 'tc0', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Still planning.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 20,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('does not promote live streaming when a completed tool round never invoked tools', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Noise'),
        toolCalls: [],
        model,
      }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Tool-less second step'),
        toolCalls: [],
        model,
      }),
    ])
    const live: LiveMessageView = {
      messageId: 'a3',
      runId: 'r1',
      turnId: 't1',
      text: 'Third step',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('deduplicates identical reasoning and content into the reasoning channel only', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
      ev(4, 'turn.started', {}),
    ])
    const live: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Trace',
      reasoning: 'Trace',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    const parts = liveAssistantParts(live, session.messages, session)
    expect(parts.answerText).toBe('')
    expect(parts.reasoningText).toContain('Trace')
  })

  it('leaves live text unmodified when no session view is provided', () => {
    const live: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Unrouted body',
      reasoning: '',
      lastDeltaSeq: 1,
      startedAt: 1,
    }
    expect(liveAssistantParts(live).answerText).toBe('Unrouted body')
  })

  it('strips a shared reasoning prefix before routing streamed content', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
      ev(4, 'turn.started', {}),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Prefix tail only.',
      reasoning: 'Prefix',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe('tail only.')
  })

  it('keeps parallel reasoning and content when both channels differ', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
      ev(4, 'turn.started', {}),
    ])
    const live = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Body text separate from reasoning.',
      reasoning: 'Hidden reasoning trace.',
      lastDeltaSeq: 5,
      startedAt: 5,
    }
    const parts = liveAssistantParts(live, session.messages, session)
    expect(parts.reasoningText).toContain('Hidden reasoning trace.')
    expect(parts.answerText).toBe('Body text separate from reasoning.')
  })

  it('promotes live streaming after a prose-only assistant step once tools completed', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Reading locales.'),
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
        messageId: 'a2',
        content: text('Locales are under packages/i18n.'),
        toolCalls: [],
        model,
      }),
    ])
    const live: LiveMessageView = {
      messageId: 'a3',
      runId: 'r1',
      turnId: 't1',
      text: 'Done adjusting fallbacks.',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('streams tool-only post-tool prose in the body when the user turn forbids tools', () => {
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Summary in one sentence.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(userTurnStreamsBodyByUserConstraint(session.messages, 't1')).toBe(true)
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('keeps tool-only follow-on planning in thinking before the next step starts', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Found locales under packages/i18n.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('returns false from liveOnStepAfter while open tool work exists on the turn', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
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
      ev(11, 'tool.requested', { toolCallId: 'tc2', name: 'read_file', input: { path: 'b.ts' } }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Planning more reads.',
      reasoning: '',
      lastDeltaSeq: 12,
      startedAt: 12,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(false)
  })

  it('promotes live streaming when the run exposes no model tools after tools', () => {
    const agentSpy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.chat', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('hello') }),
      ev(4, 'turn.started', {}),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: {} }],
        model,
      }),
      ...completeToolRound(7),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Plain answer.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
    agentSpy.mockRestore()
  })

  it('returns false from turnHasToolActivityAfterLastCompletedToolBoundary with no completed tools', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('hello') }),
      ev(4, 'turn.started', {}),
    ])
    expect(turnHasToolActivityAfterLastCompletedToolBoundary(session, 't1', 'r1')).toBe(false)
  })

  it('does not promote liveStreaming while a tool round is still open without completion', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Waiting on the tool.',
      reasoning: '',
      lastDeltaSeq: 8,
      startedAt: 8,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('does not promote liveStreaming for tool-only post-tool finals before the next step starts', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('handles prose-only prior steps when prose cannot follow the prior stream', () => {
    const build = (userText: string): ReturnType<typeof view> =>
      view([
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
        ev(3, 'message.user', { messageId: 'u1', content: text(userText) }),
        ev(4, 'turn.started', {}),
        evStep(5, 'step.started', { model }),
        ev(6, 'message.assistant.completed', {
          messageId: 'a1',
          content: text('Scanning locale paths.'),
          toolCalls: [],
          model,
        }),
        evStep(7, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st1'),
        evStep(8, 'step.started', { model }, 't1', 'st2'),
      ])
    const constrained = build('fix packages/i18n/locales please reply only')
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Here is the answer.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(
      classifyStreamingAssistantProse(constrained.messages, live, constrained, live.text),
    ).toBe('answer')

    const coding = build('fix locale paths under packages/i18n/locales')
    const earlierLive: LiveMessageView = { ...live, startedAt: 6 }
    expect(classifyStreamingAssistantProse(coding.messages, earlierLive, coding, live.text)).toBe(
      'thinking',
    )
  })

  it('streams answer after a prose-only assistant step once the next step has started', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Scanning locale paths.'),
        toolCalls: [],
        model,
      }),
      evStep(7, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st1'),
      evStep(8, 'step.started', { model }, 't1', 'st2'),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Here is the final summary.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
  })

  it('keeps prose-plus-tools planning in thinking on step two before interim planning exists', () => {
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
    const live: LiveMessageView = {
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

  it('streams coding finals in the body after prose and tools once interim planning completed', () => {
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 14,
      startedAt: 14,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
    expect(liveAssistantParts(live, session.messages, session).answerText).toBe(live.text)
  })

  it('does not duplicate liveStreaming promotion when classify already streams prose-plus-tools finals in the body', () => {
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
        content: text('给我讲讲 Cairn 是做什么的'),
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Locale fallbacks now match the approved chain.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('promotes liveStreaming after a prose-and-tools round on non-coding turns', () => {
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
        content: text('Answer in one sentence without tools. 给我讲讲 Cairn 是做什么的'),
      }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Let me read the README.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'README.md' } }],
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Cairn is a local agent workbench.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(false)
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
  })

  it('promotes liveStreaming after tools when the run no longer exposes model tools', () => {
    const agentSpy = vi.spyOn(agentToolExposure, 'agentExposesModelTools').mockReturnValue(false)
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.chat', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
      ev(3, 'message.user', { messageId: 'u1', content: text('hello') }),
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Summary.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
    agentSpy.mockRestore()
  })

  it('promotes reply-only constraints through liveStreaming after a completed tool round', () => {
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
        content: text('Scanning.'),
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
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Done.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
  })

  it('does not promote reply-only constraints through liveStreaming before a tool round completes', () => {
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
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Drafting.'),
        toolCalls: [],
        model,
      }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'More drafting.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(false)
  })

  it('keeps classify in thinking when prior assistant prose never completed a tool round', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('check packages/app') }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Drafting only.'),
        toolCalls: [],
        model,
      }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Follow-on drafting.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 6,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })

  it('detects follow-on tool requests after the last completed tool boundary', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Inspecting.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      ev(11, 'tool.requested', { toolCallId: 'tc2', name: 'read_file', input: { path: 'b.ts' } }),
    ])
    expect(turnHasToolActivityAfterLastCompletedToolBoundary(session, 't1', 'r1')).toBe(true)
  })

  it('covers prose-only boundary checks with tool-bearing and empty assistant steps', () => {
    const preamble = (): EventEnvelope[] => [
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
    ]
    const withoutTools = view([
      ...preamble(),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Done.'),
        toolCalls: [],
        model,
      }),
    ])
    expect(
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
        withoutTools,
        withoutTools.messages,
        't1',
        'r1',
      ),
    ).toBe(false)

    const withNonProseCandidates = [
      ...preamble(),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Reading.'),
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      ev(9, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Next tool.'),
        toolCalls: [{ id: 'tc2', name: 'read_file', input: { path: 'b.ts' } }],
        model,
      }),
      ev(10, 'message.assistant.completed', {
        messageId: 'a3',
        content: [],
        toolCalls: [],
        model,
      }),
    ]
    const nonProse = view(withNonProseCandidates)
    expect(
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
        nonProse,
        nonProse.messages,
        't1',
        'r1',
      ),
    ).toBe(false)

    const withProse = view([
      ...withNonProseCandidates,
      ev(11, 'message.assistant.completed', {
        messageId: 'a4',
        content: text('Final prose.'),
        toolCalls: [],
        model,
      }),
    ])
    expect(
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
        withProse,
        withProse.messages,
        't1',
        'r1',
      ),
    ).toBe(true)
  })

  it('routes a tool-only latest step as answer once interim prose exists after tools', () => {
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
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ...completeToolRound(7),
      ev(9, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Interim summary.'),
        toolCalls: [],
        model,
      }),
      ev(10, 'message.assistant.completed', {
        messageId: 'a3',
        content: [],
        toolCalls: [{ id: 'tc2', name: 'read_file', input: { path: 'b.ts' } }],
        model,
      }),
      evStep(11, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st1'),
      evStep(12, 'step.started', { model }, 't1', 'st2'),
    ])
    const live: LiveMessageView = {
      messageId: 'a4',
      runId: 'r1',
      turnId: 't1',
      text: 'Final summary.',
      reasoning: '',
      lastDeltaSeq: 13,
      startedAt: 13,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
    expect(liveStreamingShowsAnswerChannel(session.messages, live, session)).toBe(true)
  })

  it('treats a cancelled tool round as settled for step boundary checks', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(8, 'tool.cancelled', { toolCallId: 'tc1', reason: 'cancelled' }),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Summary after cancel.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }
    expect(liveOnStepAfterCompletedToolRound(session, live)).toBe(true)
    expect(
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
        session,
        session.messages,
        't1',
        'r1',
      ),
    ).toBe(false)
  })

  it('detects follow-on tool activity for every tool status after the boundary', () => {
    const preamble = (): EventEnvelope[] => [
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      ev(5, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(6, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc2', name: 'read_file', input: { path: 'b.ts' } }),
    ]
    const requested = view(preamble())
    expect(turnHasToolActivityAfterLastCompletedToolBoundary(requested, 't1', 'r1')).toBe(true)

    const running = view([...preamble(), ev(8, 'tool.started', { toolCallId: 'tc2' })])
    expect(turnHasToolActivityAfterLastCompletedToolBoundary(running, 't1', 'r1')).toBe(true)

    const completed = view([
      ...preamble(),
      ev(8, 'tool.completed', {
        toolCallId: 'tc2',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
    ])
    expect(turnHasToolActivityAfterLastCompletedToolBoundary(completed, 't1', 'r1')).toBe(false)
  })

  it('routes first-stream prose by tool request timing on ordinary turns', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('explain what Cairn does') }),
      ev(4, 'turn.started', {}),
      ev(5, 'tool.requested', { toolCallId: 'tc0', name: 'read_file', input: { path: 'a.ts' } }),
      ev(6, 'tool.completed', {
        toolCallId: 'tc0',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
    ])
    const sameTime: LiveMessageView = {
      messageId: 'm1',
      runId: 'r1',
      turnId: 't1',
      text: 'Starting.',
      reasoning: '',
      lastDeltaSeq: 6,
      startedAt: 5,
    }
    expect(
      classifyStreamingAssistantProse(session.messages, sameTime, session, sameTime.text),
    ).toBe('thinking')
    const later: LiveMessageView = { ...sameTime, lastDeltaSeq: 9, startedAt: 9 }
    expect(classifyStreamingAssistantProse(session.messages, later, session, later.text)).toBe(
      'thinking',
    )
  })

  it('routes live prose after tool rounds for ordinary, reply-only, and tool-only turns', () => {
    const baseEvents = (userText: string, toolOnlyPrior: boolean): EventEnvelope[] => [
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
      ev(3, 'message.user', { messageId: 'u1', content: text(userText) }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: toolOnlyPrior ? [] : text('Scanning.'),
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
    ]
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Final answer.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 11,
    }

    const ordinaryToolOnly = view(baseEvents('这个项目是做什么的', true))
    expect(
      classifyStreamingAssistantProse(ordinaryToolOnly.messages, live, ordinaryToolOnly, live.text),
    ).toBe('answer')
    expect(liveStreamingShowsAnswerChannel(ordinaryToolOnly.messages, live, ordinaryToolOnly)).toBe(
      false,
    )

    const codingToolOnly = view(baseEvents('fix locale paths under packages/i18n/locales', true))
    expect(liveStreamingShowsAnswerChannel(codingToolOnly.messages, live, codingToolOnly)).toBe(
      false,
    )

    const noAssistantToolStep = view([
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
      ev(3, 'message.user', { messageId: 'u1', content: text('implement fold') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Scanning.'),
        toolCalls: [],
        model,
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(8, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
      evStep(
        9,
        'step.completed',
        { model, finishReason: 'tool_calls', durationMs: 1 },
        't1',
        'st1',
      ),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    expect(
      liveStreamingShowsAnswerChannel(noAssistantToolStep.messages, live, noAssistantToolStep),
    ).toBe(false)
  })

  it('routes live prose to answer after a prose-only assistant once the next step starts', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Draft.'),
        toolCalls: [],
        model,
      }),
      evStep(7, 'step.completed', { model, finishReason: 'stop', durationMs: 1 }, 't1', 'st1'),
      evStep(8, 'step.started', { model }, 't1', 'st2'),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'Patching.',
      reasoning: '',
      lastDeltaSeq: 9,
      startedAt: 9,
    }
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'answer',
    )
  })

  it('returns false from liveOnStepAfterPriorAssistantMessage when the turn is not running', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      ev(5, 'message.assistant.completed', {
        messageId: 'a1',
        content: text('Draft.'),
        toolCalls: [],
        model,
      }),
      ev(6, 'turn.completed', { durationMs: 1 }),
    ])
    const live: LiveMessageView = {
      messageId: 'a2',
      runId: 'r1',
      turnId: 't1',
      text: 'More.',
      reasoning: '',
      lastDeltaSeq: 7,
      startedAt: 7,
    }
    expect(
      liveOnStepAfterPriorAssistantMessage(
        session,
        live,
        session.messages[0] as AssistantMessageView,
      ),
    ).toBe(false)
  })

  it('keeps post-tool live prose in thinking when it predates the prior prose-only assistant ts', () => {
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
      ev(3, 'message.user', { messageId: 'u1', content: text('fix a.ts') }),
      ev(4, 'turn.started', {}),
      evStep(5, 'step.started', { model }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
      }),
      ev(7, 'message.assistant.completed', {
        messageId: 'a2',
        content: text('Read finished.'),
        toolCalls: [],
        model,
      }),
      ev(8, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(9, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 1,
      }),
      evStep(10, 'step.started', { model }, 't1', 'st2'),
    ])
    const live: LiveMessageView = {
      messageId: 'a3',
      runId: 'r1',
      turnId: 't1',
      text: 'Patching next.',
      reasoning: '',
      lastDeltaSeq: 11,
      startedAt: 6,
    }
    expect(
      turnHasProseOnlyAssistantAfterLastCompletedToolBoundary(
        session,
        session.messages,
        't1',
        'r1',
      ),
    ).toBe(false)
    expect(classifyStreamingAssistantProse(session.messages, live, session, live.text)).toBe(
      'thinking',
    )
  })
})
