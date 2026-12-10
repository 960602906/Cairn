/**
 * 运行快照仓储（M11-06）：每次运行保留最近 20 份。
 *
 * 从 `storage.ts` 原样搬出；事务与裁剪顺序不变。
 */
import {
  StorageError,
  StorageErrorCode,
  type AddRunSnapshotInput,
  type RunSnapshotRecord,
  type Storage,
} from '../../types.js'
import type { SqliteContext } from './context.js'
import { toRunSnapshot, type RunSnapshotRow } from './row-mappers.js'

/** 运行快照（公开签名见 `Storage`）。 */
export function createRunSnapshotsStore({
  db,
  now,
  sessionExists,
}: SqliteContext): Pick<Storage, 'runSnapshots'> {
  const q = {
    runSnapshotById: db.prepare<[string], RunSnapshotRow>(
      'SELECT * FROM run_snapshots WHERE snapshot_id = ?',
    ),
    insertRunSnapshot: db.prepare(
      `INSERT INTO run_snapshots
         (snapshot_id, session_id, run_id, parent_run_id, turn_id, step_id, created_at, tokens, data)
       VALUES (@snapshotId, @sessionId, @runId, @parentRunId, @turnId, @stepId, @at, @tokens, @data)`,
    ),
    runSnapshotsByRun: db.prepare<[string, number], RunSnapshotRow>(
      'SELECT * FROM run_snapshots WHERE run_id = ? ORDER BY created_at, rowid LIMIT ?',
    ),
    pruneRunSnapshots: db.prepare(
      `DELETE FROM run_snapshots WHERE run_id = @runId AND snapshot_id NOT IN (
         SELECT snapshot_id FROM run_snapshots WHERE run_id = @runId
         ORDER BY created_at DESC, rowid DESC LIMIT 20
       )`,
    ),
  }

  const addRunSnapshot = db.transaction((input: AddRunSnapshotInput): RunSnapshotRecord => {
    if (!sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.runSnapshotById.get(input.snapshotId)) {
      throw new StorageError(StorageErrorCode.Conflict, { snapshotId: input.snapshotId })
    }
    q.insertRunSnapshot.run({
      snapshotId: input.snapshotId,
      sessionId: input.sessionId,
      runId: input.runId,
      parentRunId: input.parentRunId ?? null,
      turnId: input.turnId ?? null,
      stepId: input.stepId ?? null,
      at: now(),
      tokens: input.tokens,
      data: JSON.stringify(input.data),
    })
    q.pruneRunSnapshots.run({ runId: input.runId })
    return toRunSnapshot(q.runSnapshotById.get(input.snapshotId)!)
  })

  return {
    runSnapshots: {
      add: (input) => addRunSnapshot(input),
      list: (runId, limit = 20) => q.runSnapshotsByRun.all(runId, limit).map(toRunSnapshot),
    },
  }
}
