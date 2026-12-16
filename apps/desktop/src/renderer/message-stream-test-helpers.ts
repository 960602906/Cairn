// @vitest-environment jsdom
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'

export const model = { providerId: 'fake', modelId: 'fake-1' }
export const limits = {
  maxStepsPerTurn: 50,
  maxTurnDurationMs: 1_800_000,
  maxConsecutiveToolErrors: 5,
}
export const text = (t: string) => [{ type: 'text' as const, text: t }]

export const ev = (seq: number, type: string, payload: object, turnId = 't1'): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

export const view = (events: EventEnvelope[]) =>
  reduceSessionEvents(createSessionView('s1'), events)

export const START: EventEnvelope[] = [
  ev(1, 'session.created', { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' }),
  ev(2, 'run.created', { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits }),
  ev(3, 'message.user', { messageId: 'u1', content: text('你好') }),
  ev(4, 'turn.started', {}),
]
