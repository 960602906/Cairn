import { gzipSync, strToU8 } from 'fflate'

const MIN_GZIP_BYTES = 64 * 1024

export function packSnapshotPayloadForIpc(payload: string): {
  readonly payload: string
  readonly payloadEncoding?: 'gzip-base64'
} {
  if (payload.length < MIN_GZIP_BYTES) return { payload }
  const compressed = gzipSync(strToU8(payload))
  const encoded = Buffer.from(compressed).toString('base64')
  if (encoded.length >= payload.length) return { payload }
  return { payload: encoded, payloadEncoding: 'gzip-base64' }
}
