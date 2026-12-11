import type { PersistedEvent } from '@cairn/protocol'
import { createSessionView, encodeSessionView, reduceSessionEvents } from '@cairn/core'
import { gzipSync, strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { sessionViewFromSubscribeSnapshot } from './snapshot-from-subscribe.js'

describe('sessionViewFromSubscribeSnapshot', () => {
  it('decodes payload strings from subscribe', () => {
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
    const parsed = sessionViewFromSubscribeSnapshot('s1', {
      seq: view.lastSeq,
      version: 1,
      payload: encodeSessionView(view),
    })
    expect(parsed?.lastSeq).toBe(1)
  })

  it('adopts structured view snapshots', () => {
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
    const parsed = sessionViewFromSubscribeSnapshot('s1', {
      seq: view.lastSeq,
      version: 1,
      view: JSON.parse(encodeSessionView(view)),
    })
    expect(parsed?.lastSeq).toBe(1)
  })

  it('returns undefined for metadata-only snapshots', () => {
    expect(sessionViewFromSubscribeSnapshot('s1', { seq: 1, version: 1 })).toBeUndefined()
  })

  it('decodes gzip-base64 string payloads', () => {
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
    const raw = encodeSessionView(view)
    const compressed = gzipSync(strToU8(raw))
    const encoded = btoa(String.fromCharCode(...compressed))
    const parsed = sessionViewFromSubscribeSnapshot('s1', {
      seq: view.lastSeq,
      version: 1,
      payload: encoded,
      payloadEncoding: 'gzip-base64',
    })
    expect(parsed?.lastSeq).toBe(1)
  })
})
