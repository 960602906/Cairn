/** 把 `session.subscribe` 返回的快照解析为 `SessionView`。 */
import { adoptSessionViewSnapshot, decodeSessionViewSnapshot, type SessionView } from '@cairn/core'
import type { SessionViewSnapshot } from '@cairn/protocol'
import { decodeSnapshotPayloadFromIpc } from './snapshot-payload-ipc.js'

export function sessionViewFromSubscribeSnapshot(
  sessionId: string,
  snapshot: SessionViewSnapshot,
): SessionView | undefined {
  if (typeof snapshot.payload === 'string') {
    const payload = decodeSnapshotPayloadFromIpc(snapshot.payload, snapshot.payloadEncoding)
    return decodeSessionViewSnapshot({
      sessionId,
      seq: snapshot.seq,
      version: snapshot.version,
      payload,
    })
  }
  if (snapshot.view !== undefined) {
    return adoptSessionViewSnapshot(sessionId, {
      seq: snapshot.seq,
      version: snapshot.version,
      view: snapshot.view,
    })
  }
  return undefined
}
