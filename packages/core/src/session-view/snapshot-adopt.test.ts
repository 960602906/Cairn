import type { PersistedEvent } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import { createSessionView, reduceSessionEvents } from '../session-view.js'
import { adoptSessionViewSnapshot, encodeSessionView } from './snapshot.js'

describe('adoptSessionViewSnapshot', () => {
  it('accepts structured-clone view objects without JSON roundtrip', () => {
    const events: PersistedEvent[] = [
      {
        v: 1,
        seq: 1,
        ts: 1,
        sessionId: 's1',
        runId: 'r1',
        type: 'session.created',
        payload: {
          projectId: 'p1',
          projectPath: '/p',
          workspacePath: '/p',
          title: 'T',
        },
      },
    ]
    const view = reduceSessionEvents(createSessionView('s1'), events)
    const adopted = adoptSessionViewSnapshot('s1', {
      seq: view.lastSeq,
      version: 1,
      view: JSON.parse(encodeSessionView(view)),
    })
    expect(adopted?.messages.length).toBe(0)
    expect(adopted?.lastSeq).toBe(1)
  })
})
