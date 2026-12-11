import type { SessionViewPayloadEncoding } from '@cairn/protocol'
import { gzipSync, strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { decodeSnapshotPayloadFromIpc } from './snapshot-payload-ipc.js'

describe('decodeSnapshotPayloadFromIpc', () => {
  it('returns plain payloads unchanged', () => {
    expect(decodeSnapshotPayloadFromIpc('{"lastSeq":1}')).toBe('{"lastSeq":1}')
  })

  it('decodes gzip-base64 payloads', () => {
    const raw = '{"lastSeq":42}'
    const compressed = gzipSync(strToU8(raw))
    const encoded = btoa(String.fromCharCode(...compressed))
    expect(decodeSnapshotPayloadFromIpc(encoded, 'gzip-base64')).toBe(raw)
  })

  it('returns the payload unchanged for unrecognized encodings', () => {
    const payload = '{"lastSeq":3}'
    expect(decodeSnapshotPayloadFromIpc(payload, 'legacy' as SessionViewPayloadEncoding)).toBe(
      payload,
    )
  })
})
