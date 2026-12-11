import { describe, expect, it } from 'vitest'
import { packSnapshotForSubscribe } from './renderer-gateway-snapshot.js'

describe('packSnapshotForSubscribe', () => {
  it('omits payload when the client is already caught up', () => {
    expect(
      packSnapshotForSubscribe({ seq: 10, version: 1, payload: '{"lastSeq":10}' }, 10),
    ).toEqual({ seq: 10, version: 1 })
  })

  it('includes compressed payload for cold subscribe', () => {
    const packed = packSnapshotForSubscribe(
      { seq: 1, version: 1, payload: `{"x":${JSON.stringify('z'.repeat(80_000))}}` },
      0,
    )
    expect(packed.seq).toBe(1)
    expect('payloadEncoding' in packed && packed.payloadEncoding).toBe('gzip-base64')
  })
})