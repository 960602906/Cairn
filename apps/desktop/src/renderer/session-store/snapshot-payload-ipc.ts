import { gunzipSync, strFromU8 } from 'fflate'
import type { SessionViewPayloadEncoding } from '@cairn/protocol'

const base64ToBytes = (encoded: string): Uint8Array =>
  Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))

export function decodeSnapshotPayloadFromIpc(
  payload: string,
  encoding?: SessionViewPayloadEncoding,
): string {
  if (encoding === undefined) return payload
  if (encoding === 'gzip-base64') {
    return strFromU8(gunzipSync(base64ToBytes(payload)))
  }
  return payload
}
