import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import {
  classifyStreamingAssistantProse,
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
})
