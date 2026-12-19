/**
 * 会话投影快照仓储（ADR-0064）：每个会话只保留最新一份。
 *
 * 快照只是缓存；版本校验与反序列化由 `@cairn/core` 负责，这里只存取原始 payload。
 */
import {
  StorageError,
  StorageErrorCode,
  type SaveSessionViewSnapshotInput,
  type SessionViewSnapshotRecord,
  type Storage,
} from '../../types.js'
import type { SqliteContext } from './context.js'

interface SessionViewSnapshotRow {
  session_id: string
  seq: number
  version: number
  payload: string
  created_at: number
}

const toRecord = (row: SessionViewSnapshotRow): SessionViewSnapshotRecord => ({
  sessionId: row.session_id,
  seq: row.seq,
  version: row.version,
  payload: row.payload,
  createdAt: row.created_at,
})

/** 会话投影快照（公开签名见 `Storage`）。 */
export function createSessionViewSnapshotsStore({
  db,
  now,
  sessionExists,
}: SqliteContext): Pick<Storage, 'sessionViewSnapshots'> {
  const q = {
    bySession: db.prepare<[string], SessionViewSnapshotRow>(
      'SELECT * FROM session_view_snapshots WHERE session_id = ?',
    ),
    save: db.prepare(
      `INSERT INTO session_view_snapshots (session_id, seq, version, payload, created_at)
       VALUES (@sessionId, @seq, @version, @payload, @at)
       ON CONFLICT (session_id) DO UPDATE SET
         seq = excluded.seq,
         version = excluded.version,
         payload = excluded.payload,
         created_at = excluded.created_at`,
    ),
    delete: db.prepare('DELETE FROM session_view_snapshots WHERE session_id = ?'),
  }

  const save = db.transaction((input: SaveSessionViewSnapshotInput): SessionViewSnapshotRecord => {
    if (!sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    q.save.run({ ...input, at: now() })
    return toRecord(q.bySession.get(input.sessionId)!)
  })

  return {
    sessionViewSnapshots: {
      get(sessionId) {
        const row = q.bySession.get(sessionId)
        return row && toRecord(row)
      },
      save: (input) => save(input),
      delete(sessionId) {
        q.delete.run(sessionId)
      },
    },
  }
}
