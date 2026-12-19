/**
 * 记忆仓储（M11-06）：提议 / 创建 / 检索 / 使用计数与生命周期操作。
 *
 * 从 `storage.ts` 原样搬出；检索的 FTS/LIKE 回退与排序不变。
 */
import { MEMORY_IMPORTANCE_DEFAULT } from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type CreateMemoryInput,
  type MemoryEntryRecord,
  type ProposeMemoryInput,
  type MemoryRejectionKey,
  type MemoryVectorRecord,
  type SearchMemoryOptions,
  type Storage,
} from '../../types.js'
import {
  checkMemoryContent,
  checkMemoryImportance,
  checkMemoryOwner,
  memoryQueryClauses,
  rankMemorySearchResults,
} from '../../memory-entries.js'
import type { SqliteContext } from './context.js'
import { toMemoryEntry, type MemoryEntryRow } from './row-mappers.js'

/** 记忆（公开签名见 `Storage`）。 */
export function createMemoriesStore({
  db,
  now,
  sessionExists,
  projectExists,
}: SqliteContext): Pick<Storage, 'memories'> {
  const q = {
    memoryById: db.prepare<[string], MemoryEntryRow>(
      'SELECT * FROM memory_entries WHERE memory_id = ?',
    ),
    memories: db.prepare<
      { projectId: string | null; sessionId: string | null; status: string | null },
      MemoryEntryRow
    >(
      `SELECT * FROM memory_entries
       WHERE (@status IS NULL OR status = @status)
         AND superseded_by IS NULL
         AND ((scope = 'session' AND session_id = @sessionId)
           OR (scope = 'project' AND project_id = @projectId)
           OR scope = 'global')
       ORDER BY CASE scope WHEN 'session' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, rowid`,
    ),
    allMemories: db.prepare<{ scope: string | null; status: string | null }, MemoryEntryRow>(
      `SELECT * FROM memory_entries
       WHERE (@status IS NULL OR status = @status) AND (@scope IS NULL OR scope = @scope)
         AND superseded_by IS NULL
       ORDER BY CASE scope WHEN 'session' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, rowid`,
    ),
    insertMemory: db.prepare(
      `INSERT INTO memory_entries
         (memory_id, scope, session_id, project_id, content, status, source, importance,
          source_run_id, source_agent_id, corrects_memory_id, proposal_kind, created_at, updated_at)
       VALUES (@memoryId, @scope, @sessionId, @projectId, @content, @status, @source, @importance,
          @sourceRunId, @sourceAgentId, @correctsMemoryId, @proposalKind, @at, @at)`,
    ),
    insertRejection: db.prepare(
      `INSERT OR IGNORE INTO memory_rejection_tombstones
         (scope, session_id, project_id, content_hash, rejected_at)
       VALUES (@scope, @sessionId, @projectId, @contentHash, @at)`,
    ),
    hasRejection: db.prepare<
      { scope: string; sessionId: string | null; projectId: string | null; contentHash: string },
      { ok: number }
    >(
      `SELECT 1 AS ok FROM memory_rejection_tombstones
       WHERE scope = @scope
         AND session_id IS @sessionId
         AND project_id IS @projectId
         AND content_hash = @contentHash`,
    ),
    setMemoryStatus: db.prepare(
      'UPDATE memory_entries SET status = ?, updated_at = ? WHERE memory_id = ?',
    ),
    setMemoryContent: db.prepare(
      'UPDATE memory_entries SET content = ?, updated_at = ? WHERE memory_id = ?',
    ),
    setMemoryPinned: db.prepare('UPDATE memory_entries SET pinned = ? WHERE memory_id = ?'),
    setMemoryImportance: db.prepare('UPDATE memory_entries SET importance = ? WHERE memory_id = ?'),
    setMemoryUsage: db.prepare(
      'UPDATE memory_entries SET use_count = use_count + 1, last_used_at = ? WHERE memory_id = ?',
    ),
    setMemorySuperseded: db.prepare(
      'UPDATE memory_entries SET superseded_by = ? WHERE memory_id = ?',
    ),
    deleteMemory: db.prepare('DELETE FROM memory_entries WHERE memory_id = ?'),
    clearSupersessionBy: db.prepare(
      'UPDATE memory_entries SET superseded_by = NULL WHERE superseded_by = ?',
    ),
    getVector: db.prepare<
      [string],
      { memory_id: string; model: string; dims: number; vector: string; updated_at: number }
    >('SELECT memory_id, model, dims, vector, updated_at FROM memory_vectors WHERE memory_id = ?'),
    upsertVector: db.prepare(
      `INSERT INTO memory_vectors (memory_id, model, dims, vector, updated_at)
       VALUES (@memoryId, @model, @dims, @vector, @updatedAt)
       ON CONFLICT(memory_id) DO UPDATE SET
         model = excluded.model,
         dims = excluded.dims,
         vector = excluded.vector,
         updated_at = excluded.updated_at`,
    ),
    deleteVector: db.prepare('DELETE FROM memory_vectors WHERE memory_id = ?'),
    countActive: db.prepare<[], { total: number }>(
      `SELECT COUNT(*) AS total FROM memory_entries WHERE status = 'active' AND superseded_by IS NULL`,
    ),
    countIndexed: db.prepare<[string], { indexed: number }>(
      `SELECT COUNT(*) AS indexed
       FROM memory_entries m
       INNER JOIN memory_vectors v ON v.memory_id = m.memory_id
       WHERE m.status = 'active' AND m.superseded_by IS NULL AND v.model = ?`,
    ),
    listUnindexed: db.prepare<[string, number], { memory_id: string }>(
      `SELECT m.memory_id
       FROM memory_entries m
       LEFT JOIN memory_vectors v ON v.memory_id = m.memory_id AND v.model = ?
       WHERE m.status = 'active' AND m.superseded_by IS NULL AND v.memory_id IS NULL
       ORDER BY m.updated_at DESC
       LIMIT ?`,
    ),
  }

  const proposeMemory = db.transaction((input: ProposeMemoryInput): MemoryEntryRecord => {
    checkMemoryOwner(input)
    if (input.sessionId !== undefined && !sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (input.projectId !== undefined && !projectExists(input.projectId)) {
      throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
    }
    if (q.memoryById.get(input.memoryId)) {
      throw new StorageError(StorageErrorCode.Conflict, { memoryId: input.memoryId })
    }
    const importance = input.importance ?? MEMORY_IMPORTANCE_DEFAULT
    checkMemoryImportance(importance)
    q.insertMemory.run({
      memoryId: input.memoryId,
      scope: input.scope,
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      content: input.content,
      status: 'proposed',
      source: input.source ?? 'remember',
      importance,
      sourceRunId: input.sourceRunId ?? null,
      sourceAgentId: input.sourceAgentId ?? null,
      correctsMemoryId: input.correctsMemoryId ?? null,
      proposalKind: input.proposalKind ?? null,
      at: now(),
    })
    return toMemoryEntry(q.memoryById.get(input.memoryId)!)
  })

  const createMemory = db.transaction((input: CreateMemoryInput): MemoryEntryRecord => {
    checkMemoryOwner(input)
    if (input.sessionId !== undefined && !sessionExists(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (input.projectId !== undefined && !projectExists(input.projectId)) {
      throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
    }
    if (q.memoryById.get(input.memoryId)) {
      throw new StorageError(StorageErrorCode.Conflict, { memoryId: input.memoryId })
    }
    const importance = input.importance ?? MEMORY_IMPORTANCE_DEFAULT
    checkMemoryImportance(importance)
    q.insertMemory.run({
      memoryId: input.memoryId,
      scope: input.scope,
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      content: input.content,
      status: 'active',
      source: input.source ?? 'user',
      importance,
      sourceRunId: null,
      sourceAgentId: null,
      correctsMemoryId: null,
      proposalKind: null,
      at: now(),
    })
    return toMemoryEntry(q.memoryById.get(input.memoryId)!)
  })

  const recordRejection = (key: MemoryRejectionKey, at: number): void => {
    q.insertRejection.run({
      scope: key.scope,
      sessionId: key.sessionId ?? null,
      projectId: key.projectId ?? null,
      contentHash: key.contentHash,
      at,
    })
  }

  const isRejected = (key: MemoryRejectionKey): boolean =>
    q.hasRejection.get({
      scope: key.scope,
      sessionId: key.sessionId ?? null,
      projectId: key.projectId ?? null,
      contentHash: key.contentHash,
    }) !== undefined

  /** SQLite LIKE 的字面量转义。 */
  const escapeLike = (value: string): string =>
    value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')

  /**
   * 记忆检索（M10-03）：trigram FTS 覆盖 ≥3 字符的词（中文与英文子串都可用）；更短的词退回 LIKE。
   * 任一词项命中即可进入候选，再按命中词项数与出现次数排序；范围隔离与 `list` 相同。
   */
  const searchMemories = (searchOptions: SearchMemoryOptions): MemoryEntryRecord[] => {
    const clauses = memoryQueryClauses(searchOptions.query)
    if (clauses.length === 0) return []
    const flatTerms = [...new Set(clauses.flat())]
    if (searchOptions.scopes !== undefined && searchOptions.scopes.length === 0) return []
    const limit = Math.min(50, Math.max(0, searchOptions.limit ?? 5))
    if (limit === 0) return []

    const baseFilters = [
      "m.status = 'active'",
      'm.superseded_by IS NULL',
      `(m.scope = 'global'
        OR (m.scope = 'project' AND m.project_id = @projectId)
        OR (m.scope = 'session' AND m.session_id = @sessionId))`,
    ]
    const params: Record<string, unknown> = {
      sessionId: searchOptions.sessionId ?? null,
      projectId: searchOptions.projectId ?? null,
      candidateLimit: 50,
    }
    const scopeFilters = [...baseFilters]
    if (searchOptions.scopes !== undefined) {
      scopeFilters.push(
        `m.scope IN (${searchOptions.scopes.map((_, index) => `@scope${index}`).join(', ')})`,
      )
      searchOptions.scopes.forEach((scope, index) => {
        params[`scope${index}`] = scope
      })
    }

    const ftsEligible =
      flatTerms.length > 0 &&
      flatTerms.every((term) => term.length >= 3 && /[\p{L}\p{N}]/u.test(term))
    const ftsTerms = ftsEligible ? flatTerms : []
    const bm25Order = `bm25(memory_search_fts), m.pinned DESC, m.importance DESC, m.use_count DESC,
      m.last_used_at DESC, m.updated_at DESC`
    let rows: MemoryEntryRow[]
    if (ftsEligible) {
      params['match'] = ftsTerms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ')
      rows = db
        .prepare<Record<string, unknown>, MemoryEntryRow>(
          `SELECT m.* FROM memory_entries m
           JOIN memory_search_fts ON memory_search_fts.rowid = m.rowid
           WHERE memory_search_fts MATCH @match AND ${scopeFilters.join(' AND ')}
           ORDER BY ${bm25Order}
           LIMIT @candidateLimit`,
        )
        .all(params)
    } else {
      const likeClauses = flatTerms.map(
        (_term, index) => `m.content LIKE @like${index} ESCAPE '\\'`,
      )
      flatTerms.forEach((term, index) => {
        params[`like${index}`] = `%${escapeLike(term)}%`
      })
      const order = `m.pinned DESC, m.importance DESC, m.use_count DESC,
        m.last_used_at DESC, m.updated_at DESC`
      rows = db
        .prepare<Record<string, unknown>, MemoryEntryRow>(
          `SELECT m.* FROM memory_entries m
           WHERE (${likeClauses.join(' OR ')}) AND ${scopeFilters.join(' AND ')}
           ORDER BY ${order}
           LIMIT @candidateLimit`,
        )
        .all(params)
    }

    return rankMemorySearchResults(rows.map(toMemoryEntry), clauses, limit)
  }

  const touchMemoryUsage = db.transaction((memoryIds: readonly string[], at: number) => {
    for (const memoryId of memoryIds) q.setMemoryUsage.run(at, memoryId)
  })

  return {
    memories: {
      propose: (input) => proposeMemory(input),
      create: (input) => createMemory(input),
      get(memoryId) {
        const row = q.memoryById.get(memoryId)
        return row && toMemoryEntry(row)
      },
      list: (listOptions = {}) =>
        q.memories
          .all({
            projectId: listOptions.projectId ?? null,
            sessionId: listOptions.sessionId ?? null,
            status: listOptions.status ?? null,
          })
          .map(toMemoryEntry),
      search: (searchOptions) => searchMemories(searchOptions),
      touchUsage: (memoryIds, at) => touchMemoryUsage(memoryIds, at),
      listAll: (allOptions = {}) =>
        q.allMemories
          .all({
            scope: allOptions.scope ?? null,
            status: allOptions.status ?? null,
          })
          .map(toMemoryEntry),
      confirm(memoryId) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        if (row.status === 'active') return toMemoryEntry(row)
        q.setMemoryStatus.run('active', now(), memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      update(memoryId, content) {
        if (!q.memoryById.get(memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        }
        checkMemoryContent(content)
        q.setMemoryContent.run(content, now(), memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      pin(memoryId, pinned) {
        if (!q.memoryById.get(memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        }
        q.setMemoryPinned.run(pinned ? 1 : 0, memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      setImportance(memoryId, importance) {
        if (!q.memoryById.get(memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        }
        checkMemoryImportance(importance)
        q.setMemoryImportance.run(importance, memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      supersede(memoryId, supersededBy) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        if (!q.memoryById.get(supersededBy)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId: supersededBy })
        }
        if (row.superseded_by !== null) return toMemoryEntry(row)
        q.setMemorySuperseded.run(supersededBy, memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      clearSupersessionBy(supersededByMemoryId) {
        q.clearSupersessionBy.run(supersededByMemoryId)
      },
      recordRejection(key, at) {
        recordRejection(key, at)
      },
      isRejected(key) {
        return isRejected(key)
      },
      delete(memoryId) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        q.deleteMemory.run(memoryId)
        return toMemoryEntry(row)
      },
      getVector(memoryId): MemoryVectorRecord | undefined {
        const row = q.getVector.get(memoryId)
        if (!row) return undefined
        try {
          const parsed = JSON.parse(row.vector) as unknown
          if (!Array.isArray(parsed) || parsed.some((v) => typeof v !== 'number')) return undefined
          return {
            memoryId: row.memory_id,
            model: row.model,
            dims: row.dims,
            vector: parsed,
            updatedAt: row.updated_at,
          }
        } catch {
          return undefined
        }
      },
      upsertVector(record) {
        if (!q.memoryById.get(record.memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId: record.memoryId })
        }
        const updatedAt = now()
        q.upsertVector.run({
          memoryId: record.memoryId,
          model: record.model,
          dims: record.dims,
          vector: JSON.stringify(record.vector),
          updatedAt,
        })
        return { ...record, updatedAt }
      },
      deleteVector(memoryId) {
        q.deleteVector.run(memoryId)
      },
      countVectors(model) {
        const total = q.countActive.get()?.total ?? 0
        const indexed = q.countIndexed.get(model)?.indexed ?? 0
        return { indexed, total }
      },
      listUnindexedMemoryIds(model, limit = 20) {
        const capped = Math.max(1, Math.min(200, limit))
        return q.listUnindexed.all(model, capped).map((row) => row.memory_id)
      },
    },
  }
}
