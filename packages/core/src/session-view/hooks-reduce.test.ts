import { describe, expect, it } from 'vitest'
import { EventTypes, type PersistedEvent } from '@cairn/protocol'
import { createSessionView, reduceSession } from '../session-view.js'

const header = (seq: number) => ({
  v: 1 as const,
  sessionId: 's1',
  runId: 'r1',
  turnId: 't1',
  seq,
  ts: 1_000 + seq,
})

describe('session-view hook execution reducer', () => {
  it('tracks hook.started and updates to hook.finished by hookExecutionId', () => {
    const events: PersistedEvent[] = [
      {
        ...header(1),
        type: EventTypes.HOOK_STARTED,
        payload: {
          hookExecutionId: 'he1',
          hookId: 'protect-migrations',
          eventName: 'beforeToolCall',
          scope: 'project',
          toolCallId: 'c1',
          toolName: 'edit_file',
        },
      },
      // duplicate hook.started is ignored
      {
        ...header(2),
        type: EventTypes.HOOK_STARTED,
        payload: {
          hookExecutionId: 'he1',
          hookId: 'protect-migrations',
          eventName: 'beforeToolCall',
          scope: 'project',
          toolCallId: 'c1',
          toolName: 'edit_file',
        },
      },
      {
        ...header(3),
        type: EventTypes.HOOK_FINISHED,
        payload: {
          hookExecutionId: 'he1',
          hookId: 'protect-migrations',
          eventName: 'beforeToolCall',
          scope: 'project',
          decision: 'block',
          durationMs: 35,
          exitCode: 2,
          reasonSummary: 'migrations locked',
          toolCallId: 'c1',
          toolName: 'edit_file',
        },
      },
      // standalone hook.finished without prior started
      {
        ...header(4),
        type: EventTypes.HOOK_FINISHED,
        payload: {
          hookExecutionId: 'he2',
          hookId: 'stop-gate',
          eventName: 'stop',
          scope: 'global',
          decision: 'block',
          durationMs: 120,
          limitReached: true,
        },
      },
    ]

    const view = events.reduce(reduceSession, createSessionView('s1'))
    expect(view.hookExecutions).toEqual([
      {
        hookExecutionId: 'he1',
        hookId: 'protect-migrations',
        eventName: 'beforeToolCall',
        scope: 'project',
        status: 'block',
        durationMs: 35,
        exitCode: 2,
        reasonSummary: 'migrations locked',
        toolCallId: 'c1',
        toolName: 'edit_file',
        seq: 1,
        runId: 'r1',
        turnId: 't1',
      },
      {
        hookExecutionId: 'he2',
        hookId: 'stop-gate',
        eventName: 'stop',
        scope: 'global',
        status: 'block',
        durationMs: 120,
        limitReached: true,
        seq: 4,
        runId: 'r1',
        turnId: 't1',
      },
    ])
  })
})
