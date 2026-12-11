import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSessionSubscriptionPayload,
  packSnapshotForSubscribe,
  resolveSessionViewSnapshot,
} from './renderer-gateway-snapshot.js'

describe('resolveSessionViewSnapshot', () => {
  it('deletes corrupted snapshot records', () => {
    const del = vi.fn()
    const store = {
      get: () => ({
        sessionId: 's1',
        seq: 1,
        version: 1,
        payload: 'not-json',
        createdAt: 1,
      }),
      delete: del,
    }
    expect(resolveSessionViewSnapshot(store, 's1', 0)).toBeUndefined()
    expect(del).toHaveBeenCalledWith('s1')
  })

  it('ignores snapshots older than afterSeq', () => {
    const store = {
      get: () => ({
        sessionId: 's1',
        seq: 1,
        version: 1,
        payload: '{"sessionId":"s1"}',
        createdAt: 1,
      }),
      delete: vi.fn(),
    }
    expect(resolveSessionViewSnapshot(store, 's1', 5)).toBeUndefined()
  })
})

describe('packSnapshotForSubscribe', () => {
  it('omits payload when the client is already caught up', () => {
    expect(
      packSnapshotForSubscribe({ seq: 10, version: 1, payload: '{"lastSeq":10}' }, 10),
    ).toEqual({ seq: 10, version: 1 })
  })

  it('logs perf output when CAIRN_PERF is set', () => {
    vi.stubEnv('CAIRN_PERF', '1')
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    buildSessionSubscriptionPayload(undefined, { readAfter: () => [] }, 's-perf', 0)
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('[cairn-perf]'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('includes compressed payload for cold subscribe', () => {
    const packed = packSnapshotForSubscribe(
      { seq: 1, version: 1, payload: `{"x":${JSON.stringify('z'.repeat(80_000))}}` },
      0,
    )
    expect(packed.seq).toBe(1)
    expect('payloadEncoding' in packed && packed.payloadEncoding).toBe('gzip-base64')
  })

  it('keeps small snapshot payloads uncompressed on subscribe', () => {
    expect(packSnapshotForSubscribe({ seq: 1, version: 1, payload: '{"lastSeq":1}' }, 0)).toEqual({
      seq: 1,
      version: 1,
      payload: '{"lastSeq":1}',
    })
  })
})
