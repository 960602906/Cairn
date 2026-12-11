import { afterEach, describe, expect, it, vi } from 'vitest'
import { logSessionSubscribePerf } from './renderer-gateway-perf.js'

describe('logSessionSubscribePerf', () => {
  afterEach(() => vi.restoreAllMocks())

  it('logs subscribe stats', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    logSessionSubscribePerf(
      'session-1',
      { events: [], lastSeq: 3, snapshot: { seq: 3, version: 1, payload: 'x' } },
      performance.now() - 5,
    )
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('[cairn-perf] session.subscribe session-1'),
    )
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('snapshotBytes=1'))
  })

  it('counts gzip snapshot payload length', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    logSessionSubscribePerf(
      's3',
      {
        events: [],
        lastSeq: 2,
        snapshot: { seq: 2, version: 1, payload: 'abcd', payloadEncoding: 'gzip-base64' },
      },
      1,
    )
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('snapshotBytes=4'))
  })

  it('handles metadata-only snapshots', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    logSessionSubscribePerf('s2', { events: [], lastSeq: 1, snapshot: { seq: 1, version: 1 } }, 0)
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('snapshotBytes=0'))
  })
})
