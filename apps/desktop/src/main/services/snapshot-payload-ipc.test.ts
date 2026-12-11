import { describe, expect, it } from 'vitest'
import { packSnapshotPayloadForIpc } from './snapshot-payload-ipc.js'

describe('packSnapshotPayloadForIpc', () => {
  it('gzip-base64 encodes large snapshots', () => {
    const raw = `{"sessionId":"s1","pad":${JSON.stringify('z'.repeat(80_000))}}`
    const packed = packSnapshotPayloadForIpc(raw)
    expect(packed.payloadEncoding).toBe('gzip-base64')
    expect(packed.payload.length).toBeLessThan(raw.length * 0.5)
  })

  it('keeps small payloads plain', () => {
    const packed = packSnapshotPayloadForIpc('{"lastSeq":1}')
    expect(packed.payloadEncoding).toBeUndefined()
  })
})
