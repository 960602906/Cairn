/**
 * 文件改动与改动集仓储（M11-06）：`file_changes`/`hunks` 与 `change_sets`/`change_set_files`。
 *
 * 从 `storage.ts` 原样搬出；事务边界、SQL 与错误语义不变。
 */
import type { FileChangeStatus } from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type AddChangeSetFileInput,
  type ChangeSetFileRecord,
  type ChangeSetRecord,
  type CreateChangeSetInput,
  type CreateFileChangeInput,
  type FileChangeRecord,
  type Storage,
} from '../../types.js'
import type { SqliteContext } from './context.js'
import {
  toChangeSet,
  toChangeSetFile,
  toFileChange,
  type ChangeSetFileRow,
  type ChangeSetRow,
  type FileChangeRow,
  type HunkRow,
} from './row-mappers.js'

/** 文件改动与改动集（公开签名见 `Storage`）。 */
export function createChangesStores({
  db,
  now,
  sessionExists,
}: SqliteContext): Pick<Storage, 'changes' | 'changeSets'> {
  const q = {
    changeById: db.prepare<[string], FileChangeRow>(
      'SELECT * FROM file_changes WHERE change_id = ?',
    ),
    changesBySession: db.prepare<[string], FileChangeRow>(
      'SELECT * FROM file_changes WHERE session_id = ? ORDER BY rowid',
    ),
    hunksByChange: db.prepare<[string], HunkRow>(
      'SELECT * FROM hunks WHERE change_id = ? ORDER BY position',
    ),
    hunksBySession: db.prepare<[string], HunkRow>(
      `SELECT h.* FROM hunks h JOIN file_changes c ON c.change_id = h.change_id
       WHERE c.session_id = ? ORDER BY h.change_id, h.position`,
    ),
    insertChange: db.prepare(
      `INSERT INTO file_changes
         (change_id, session_id, run_id, turn_id, tool_call_id, path, kind, before_hash,
          after_hash, revert_of, status, added, removed, created_at)
       VALUES (@changeId, @sessionId, @runId, @turnId, @toolCallId, @path, @kind, @beforeHash,
          @afterHash, @revertOf, 'pending', @added, @removed, @at)`,
    ),
    insertHunk: db.prepare(
      `INSERT INTO hunks (change_id, position, old_start, old_lines, new_start, new_lines, status)
       VALUES (@changeId, @position, @oldStart, @oldLines, @newStart, @newLines, 'pending')`,
    ),
    setChangeStatus: db.prepare('UPDATE file_changes SET status = ? WHERE change_id = ?'),
    setHunkStatus: db.prepare('UPDATE hunks SET status = ? WHERE change_id = ?'),
    setHunkAt: db.prepare('UPDATE hunks SET status = ? WHERE change_id = ? AND position = ?'),
    changeSetById: db.prepare<[string], ChangeSetRow>(
      'SELECT * FROM change_sets WHERE change_set_id = ?',
    ),
    changeSetsBySession: db.prepare<[string], ChangeSetRow>(
      'SELECT * FROM change_sets WHERE session_id = ? ORDER BY created_at, rowid',
    ),
    insertChangeSet: db.prepare(
      `INSERT INTO change_sets
         (change_set_id, session_id, run_id, parent_run_id, base_commit, base_created_at, git_dir,
          workspace_path, status, created_at, merged_at, checkpoint_commit)
       VALUES (@changeSetId, @sessionId, @runId, @parentRunId, @baseCommit, @baseCreatedAt, @gitDir,
         @workspacePath, @status, @createdAt, NULL, NULL)`,
    ),
    setChangeSetStatus: db.prepare(
      `UPDATE change_sets
       SET status = @status,
           merged_at = CASE WHEN @status = 'applied' THEN @at ELSE merged_at END
       WHERE change_set_id = @changeSetId`,
    ),
    setChangeSetCheckpoint: db.prepare(
      'UPDATE change_sets SET checkpoint_commit = @commit WHERE change_set_id = @changeSetId',
    ),
    changeSetFiles: db.prepare<[string], ChangeSetFileRow>(
      'SELECT * FROM change_set_files WHERE change_set_id = ? ORDER BY path',
    ),
    changeSetFile: db.prepare<[string, string], ChangeSetFileRow>(
      'SELECT * FROM change_set_files WHERE change_set_id = ? AND path = ?',
    ),
    insertChangeSetFile: db.prepare(
      `INSERT INTO change_set_files
         (change_set_id, path, status, kind, added, removed, patch, binary, large, base_hash,
          content_hash)
       VALUES (@changeSetId, @path, 'pending', @kind, @added, @removed, @patch, @binary, @large,
         @baseHash, @contentHash)`,
    ),
    setChangeSetFileStatus: db.prepare(
      `UPDATE change_set_files SET status = @status
       WHERE change_set_id = @changeSetId AND path = @path`,
    ),
  }

  const createChangeSet = db.transaction((input: CreateChangeSetInput): ChangeSetRecord => {
    if (!sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.changeSetById.get(input.changeSetId)) {
      throw new StorageError(StorageErrorCode.Conflict, { changeSetId: input.changeSetId })
    }
    q.insertChangeSet.run({
      changeSetId: input.changeSetId,
      sessionId: input.sessionId,
      runId: input.runId,
      parentRunId: input.parentRunId ?? null,
      baseCommit: input.baseCommit,
      baseCreatedAt: input.baseCreatedAt ?? null,
      gitDir: input.gitDir,
      workspacePath: input.workspacePath,
      status: 'pending',
      createdAt: now(),
    })
    return toChangeSet(q.changeSetById.get(input.changeSetId)!)
  })

  const requireChangeSet = (changeSetId: string): ChangeSetRow => {
    const row = q.changeSetById.get(changeSetId)
    if (!row) throw new StorageError(StorageErrorCode.NotFound, { changeSetId })
    return row
  }

  const addChangeSetFile = db.transaction((input: AddChangeSetFileInput): ChangeSetFileRecord => {
    requireChangeSet(input.changeSetId)
    if (q.changeSetFile.get(input.changeSetId, input.path)) {
      throw new StorageError(StorageErrorCode.Conflict, {
        changeSetId: input.changeSetId,
        path: input.path,
      })
    }
    q.insertChangeSetFile.run({
      changeSetId: input.changeSetId,
      path: input.path,
      kind: input.kind,
      added: input.added,
      removed: input.removed,
      patch: input.patch ?? null,
      binary: input.binary ? 1 : 0,
      large: input.large ? 1 : 0,
      baseHash: input.baseHash ?? null,
      contentHash: input.contentHash ?? null,
    })
    return toChangeSetFile(q.changeSetFile.get(input.changeSetId, input.path)!)
  })

  const getChange = (changeId: string): FileChangeRecord | undefined => {
    const row = q.changeById.get(changeId)
    return row && toFileChange(row, q.hunksByChange.all(changeId))
  }

  const createChange = db.transaction((input: CreateFileChangeInput): FileChangeRecord => {
    if (!sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.changeById.get(input.changeId)) {
      throw new StorageError(StorageErrorCode.Conflict, { changeId: input.changeId })
    }
    if (input.revertOf !== undefined && !q.changeById.get(input.revertOf)) {
      throw new StorageError(StorageErrorCode.NotFound, { changeId: input.revertOf })
    }
    q.insertChange.run({
      changeId: input.changeId,
      sessionId: input.sessionId,
      runId: input.runId ?? null,
      turnId: input.turnId ?? null,
      toolCallId: input.toolCallId ?? null,
      path: input.path,
      kind: input.kind,
      beforeHash: input.beforeHash ?? null,
      afterHash: input.afterHash ?? null,
      revertOf: input.revertOf ?? null,
      added: input.added,
      removed: input.removed,
      at: now(),
    })
    input.hunks.forEach((hunk, position) =>
      q.insertHunk.run({
        changeId: input.changeId,
        position,
        oldStart: hunk.oldStart,
        oldLines: hunk.oldLines,
        newStart: hunk.newStart,
        newLines: hunk.newLines,
      }),
    )
    return getChange(input.changeId)!
  })

  const setChangeStatus = db.transaction(
    (changeId: string, status: FileChangeStatus): FileChangeRecord => {
      const { changes } = q.setChangeStatus.run(status, changeId)
      if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { changeId })
      q.setHunkStatus.run(status, changeId)
      return getChange(changeId)!
    },
  )

  const setOneHunkStatus = db.transaction(
    (changeId: string, hunkIndex: number, status: FileChangeStatus): FileChangeRecord => {
      const current = getChange(changeId)
      if (!current || !Number.isInteger(hunkIndex) || hunkIndex < 0 || !current.hunks[hunkIndex]) {
        throw new StorageError(StorageErrorCode.NotFound, { changeId, hunkIndex })
      }
      q.setHunkAt.run(status, changeId, hunkIndex)
      const next = getChange(changeId)!
      const allReverted = next.hunks.every((hunk) => hunk.status === 'reverted')
      const changeStatus = allReverted
        ? 'reverted'
        : next.status === 'reverted'
          ? 'pending'
          : next.status
      if (changeStatus !== next.status) q.setChangeStatus.run(changeStatus, changeId)
      return changeStatus === next.status ? next : getChange(changeId)!
    },
  )

  return {
    changes: {
      create: (input) => createChange(input),
      get: getChange,
      list(sessionId) {
        const hunks = new Map<string, HunkRow[]>()
        for (const row of q.hunksBySession.all(sessionId)) {
          const list = hunks.get(row.change_id) ?? []
          list.push(row)
          hunks.set(row.change_id, list)
        }
        return q.changesBySession
          .all(sessionId)
          .map((row) => toFileChange(row, hunks.get(row.change_id) ?? []))
      },
      setStatus: (changeId, status) => setChangeStatus(changeId, status),
      setHunkStatus: (changeId, hunkIndex, status) => setOneHunkStatus(changeId, hunkIndex, status),
    },

    changeSets: {
      create: (input) => createChangeSet(input),
      get: (changeSetId) => {
        const row = q.changeSetById.get(changeSetId)
        return row && toChangeSet(row)
      },
      listBySession: (sessionId) => q.changeSetsBySession.all(sessionId).map(toChangeSet),
      setStatus(changeSetId, status) {
        requireChangeSet(changeSetId)
        q.setChangeSetStatus.run({ changeSetId, status, at: now() })
        return toChangeSet(q.changeSetById.get(changeSetId)!)
      },
      setCheckpointCommit(changeSetId, commit) {
        requireChangeSet(changeSetId)
        q.setChangeSetCheckpoint.run({ changeSetId, commit })
        return toChangeSet(q.changeSetById.get(changeSetId)!)
      },
      addFile: (input) => addChangeSetFile(input),
      listFiles: (changeSetId) => q.changeSetFiles.all(changeSetId).map(toChangeSetFile),
      setFileStatus(changeSetId, path, status) {
        requireChangeSet(changeSetId)
        if (!q.changeSetFile.get(changeSetId, path)) {
          throw new StorageError(StorageErrorCode.NotFound, { changeSetId, path })
        }
        q.setChangeSetFileStatus.run({ changeSetId, path, status })
        return toChangeSetFile(q.changeSetFile.get(changeSetId, path)!)
      },
    },
  }
}
