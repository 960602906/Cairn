/**
 * 内存存储的快照仓储（M11-06）：运行上下文快照与会话投影快照。
 *
 * 从 `memory.ts` 提取，行为与事务回滚语义不变：都通过传入的 `live()`/`copy` 访问当前状态。
 */
import {
  StorageError,
  StorageErrorCode,
  type AddRunSnapshotInput,
  type RunSnapshotRecord,
  type SaveSessionViewSnapshotInput,
  type SessionViewSnapshotRecord,
  type Storage,
} from './types.js'

interface SnapshotState {
  readonly sessions: ReadonlyMap<string, unknown>
  readonly runSnapshots: Map<string, RunSnapshotRecord>
  readonly sessionViewSnapshots: Map<string, SessionViewSnapshotRecord>
}

interface SnapshotDeps<S extends SnapshotState> {
  readonly live: () => S
  readonly requireSession: (sessionId: string) => unknown
  readonly now: () => number
  readonly copy: <T>(value: T) => T
}

export function createMemorySnapshotStores<S extends SnapshotState>(
  deps: SnapshotDeps<S>,
): Pick<Storage, 'runSnapshots' | 'sessionViewSnapshots'> {
  return {
    runSnapshots: {
      add(input: AddRunSnapshotInput) {
        const state = deps.live()
        deps.requireSession(input.sessionId)
        if (state.runSnapshots.has(input.snapshotId)) {
          throw new StorageError(StorageErrorCode.Conflict, { snapshotId: input.snapshotId })
        }
        const record: RunSnapshotRecord = { ...deps.copy(input), createdAt: deps.now() }
        state.runSnapshots.set(record.snapshotId, record)
        const forRun = [...state.runSnapshots.values()]
          .filter((item) => item.runId === input.runId)
          .sort((a, b) => a.createdAt - b.createdAt)
        for (const old of forRun.slice(0, Math.max(0, forRun.length - 20))) {
          state.runSnapshots.delete(old.snapshotId)
        }
        return deps.copy(record)
      },
      list(runId, limit = 20) {
        return [...deps.live().runSnapshots.values()]
          .filter((item) => item.runId === runId)
          .sort((a, b) => a.createdAt - b.createdAt)
          .slice(0, limit)
          .map(deps.copy)
      },
    },

    sessionViewSnapshots: {
      get(sessionId) {
        const record = deps.live().sessionViewSnapshots.get(sessionId)
        return record && deps.copy(record)
      },
      save(input: SaveSessionViewSnapshotInput) {
        const state = deps.live()
        deps.requireSession(input.sessionId)
        const record: SessionViewSnapshotRecord = { ...deps.copy(input), createdAt: deps.now() }
        state.sessionViewSnapshots.set(input.sessionId, record)
        return deps.copy(record)
      },
      delete(sessionId) {
        deps.live().sessionViewSnapshots.delete(sessionId)
      },
    },
  }
}
