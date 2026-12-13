import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import {
  runHadAssistantToolCallsBeforeTurn,
  userTurnMayLeadToToolSteps,
  userTurnOrdinaryBodyReplyTurn,
  userTurnRequestsReplyOnly,
  userTextReferencesWorkspace,
} from './user-turn-signals.js'

const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const view = (events: EventEnvelope[]) => reduceSessionEvents(createSessionView('s1'), events)

const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const model = { providerId: 'openai', modelId: 'gpt-test' }

describe('userTurnOrdinaryBodyReplyTurn', () => {
  it('accepts Latin conversational prompts without workspace references', () => {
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
        content: [{ type: 'text', text: 'summarize this change' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(true)
    expect(
      userTurnMayLeadToToolSteps(session.messages, 't1', session.runs.r1, session.messages, 'r1'),
    ).toBe(false)
  })

  it('rejects Latin prompts that mention failures or fixes', () => {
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
        content: [{ type: 'text', text: 'how do I fix the failing tests' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })

  it('accepts Chinese explanation and blurb prompts as ordinary body turns', () => {
    for (const prompt of ['解释一下这段逻辑', '写一段项目说明']) {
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
        ev(3, 'message.user', { messageId: 'u1', content: [{ type: 'text', text: prompt }] }),
        ev(4, 'turn.started', {}),
      ])
      expect(
        userTurnOrdinaryBodyReplyTurn(
          session.messages,
          't1',
          session.runs.r1,
          session.messages,
          'r1',
        ),
      ).toBe(true)
    }
  })

  it('accepts Chinese prompts that end with 吗 or ask what something is', () => {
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
        content: [{ type: 'text', text: '这样可以吗' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(true)
  })

  it('detects workspace-shaped user text as non-ordinary', () => {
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
        content: [{ type: 'text', text: 'check packages/i18n/locales' }],
      }),
      ev(4, 'turn.started', {}),
    ])
    expect(userTextReferencesWorkspace(session.messages, 't1')).toBe(true)
    expect(
      userTurnOrdinaryBodyReplyTurn(
        session.messages,
        't1',
        session.runs.r1,
        session.messages,
        'r1',
      ),
    ).toBe(false)
  })
})

describe('runHadAssistantToolCallsBeforeTurn', () => {
  it('returns false when no assistant used tools on the run', () => {
    const session = view([
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'a', version: 1 },
        model,
        mode: 'interactive',
        limits,
      }),
    ]) as SessionView
    expect(runHadAssistantToolCallsBeforeTurn(session.messages, 't1', 'r1')).toBe(false)
    expect(userTurnRequestsReplyOnly(session.messages, 't1')).toBe(false)
  })
})
