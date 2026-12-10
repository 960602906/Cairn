/**
 * SQLite 存储实现（ADR-0006，引擎 better-sqlite3，S4）。与内存实现通过同一套契约测试。
 *
 * 打开时先执行迁移（`migrateDatabase`），再以 WAL 模式打开连接。只有主进程使用。
 */
import { MEMORY_IMPORTANCE_DEFAULT } from '@cairn/protocol'
import Database from 'better-sqlite3'
import {
  StorageError,
  StorageErrorCode,
  type MemoryEntryRecord,
  type CreateMemoryInput,
  type ProposeMemoryInput,
  type SearchMemoryOptions,
  type Storage,
  type StorageOptions,
} from '../types.js'
import {
  checkMemoryContent,
  checkMemoryImportance,
  checkMemoryOwner,
  memoryQueryTerms,
  rankMemorySearchResults,
} from '../memory-entries.js'
import { migrateDatabase, type MigrateResult, type Migration } from './migrate.js'
import { MIGRATIONS } from './migrations/index.js'
import { createAgentsStores } from './repositories/agents.js'
import { createChangesStores } from './repositories/changes.js'
import { createSqliteContext } from './repositories/context.js'
import { createEventsStore } from './repositories/events.js'
import { createOperationsStores } from './repositories/operations.js'
import { createPermissionRulesStore } from './repositories/permission-rules.js'
import { createProjectsStore } from './repositories/projects.js'
import { createRunSnapshotsStore } from './repositories/run-snapshots.js'
import { createSessionsStore } from './repositories/sessions.js'
import { createSettingsStores } from './repositories/settings.js'
import {
  toMemoryEntry,
  type MemoryEntryRow,
  type ProjectRow,
  type SessionRow,
} from './repositories/row-mappers.js'

export interface SqliteStorageOptions extends StorageOptions {
  /** 数据库文件路径（架构 §14.1）。 */
  readonly file: string
  /** 默认为应用的全部迁移；测试可替换。 */
  readonly migrations?: readonly Migration[]
  /**
   * 读回的事件没通过 schema 校验时调用（P2-11）：旧 schema、半写入或迁移遗漏的坏行
   * 会被跳过并在这里记录诊断，而不是以「类型正确」的样子进入投影。
   */
  readonly onInvalidEvent?: (sessionId: string, seq: number, problem: string) => void
}

export interface SqliteStorage extends Storage {
  /** 打开时执行迁移的结果。 */
  readonly migration: MigrateResult
}

export function openSqliteStorage(options: SqliteStorageOptions): SqliteStorage {
  const now = options.now ?? Date.now
  const migration = migrateDatabase({
    file: options.file,
    migrations: options.migrations ?? MIGRATIONS,
    now,
  })

  const db = new Database(options.file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  const q = {
    projectById: db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE project_id = ?'),
    sessionById: db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE session_id = ?'),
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
          source_run_id, source_agent_id, created_at, updated_at)
       VALUES (@memoryId, @scope, @sessionId, @projectId, @content, @status, @source, @importance,
          @sourceRunId, @sourceAgentId, @at, @at)`,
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
  }

  const context = createSqliteContext(db, now, options.onInvalidEvent)
  const settings = createSettingsStores(context)
  const agentStores = createAgentsStores(context)
  const changeStores = createChangesStores(context)
  const eventStore = createEventsStore(context)
  eventStore.backfillSearch()
  const sessionStore = createSessionsStore(context)
  const operationStores = createOperationsStores(context)
  const projectStore = createProjectsStore(context)
  const permissionRuleStore = createPermissionRulesStore(context)
  const runSnapshotStore = createRunSnapshotsStore(context)

  const proposeMemory = db.transaction((input: ProposeMemoryInput): MemoryEntryRecord => {
    checkMemoryOwner(input)
    if (input.sessionId !== undefined && !q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (input.projectId !== undefined && !q.projectById.get(input.projectId)) {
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
      at: now(),
    })
    return toMemoryEntry(q.memoryById.get(input.memoryId)!)
  })

  const createMemory = db.transaction((input: CreateMemoryInput): MemoryEntryRecord => {
    checkMemoryOwner(input)
    if (input.sessionId !== undefined && !q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (input.projectId !== undefined && !q.projectById.get(input.projectId)) {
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
      at: now(),
    })
    return toMemoryEntry(q.memoryById.get(input.memoryId)!)
  })

  /** SQLite LIKE 的字面量转义。 */
  const escapeLike = (value: string): string =>
    value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')

  /**
   * 记忆检索（M10-03）：trigram FTS 覆盖 ≥3 字符的词（中文与英文子串都可用）；更短的词退回 LIKE。
   * 任一词项命中即可进入候选，再按命中词项数与出现次数排序；范围隔离与 `list` 相同。
   */
  const searchMemories = (searchOptions: SearchMemoryOptions): MemoryEntryRecord[] => {
    const terms = memoryQueryTerms(searchOptions.query)
    if (terms.length === 0) return []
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

    const ftsEligible = terms.every((term) => term.length >= 3 && /[\p{L}\p{N}]/u.test(term))
    const bm25Order = `bm25(memory_search_fts), m.pinned DESC, m.importance DESC, m.use_count DESC,
      m.last_used_at DESC, m.updated_at DESC`
    let rows: MemoryEntryRow[]
    if (ftsEligible) {
      params['match'] = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ')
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
      const likeClauses = terms.map((_term, index) => `m.content LIKE @like${index} ESCAPE '\\'`)
      terms.forEach((term, index) => {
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

    return rankMemorySearchResults(rows.map(toMemoryEntry), terms, limit)
  }

  const touchMemoryUsage = db.transaction((memoryIds: readonly string[], at: number) => {
    for (const memoryId of memoryIds) q.setMemoryUsage.run(at, memoryId)
  })

  return {
    migration,

    projects: projectStore.projects,

    sessions: sessionStore.sessions,

    providers: settings.providers,

    events: eventStore.events,

    changes: changeStores.changes,

    skillPrefs: settings.skillPrefs,

    mcpServers: settings.mcpServers,

    mcpToolPrefs: settings.mcpToolPrefs,

    agents: agentStores.agents,

    teams: agentStores.teams,

    permissionRules: permissionRuleStore.permissionRules,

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
      delete(memoryId) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        q.deleteMemory.run(memoryId)
        return toMemoryEntry(row)
      },
    },

    runSnapshots: runSnapshotStore.runSnapshots,

    changeSets: changeStores.changeSets,

    commands: operationStores.commands,

    scheduledTasks: operationStores.scheduledTasks,

    transaction: <T>(fn: () => T): T => db.transaction(fn)(),

    backup(file) {
      // VACUUM INTO 只接受字面量文件名；转义单引号，避免路径里的引号改变 SQL。
      db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
    },

    close() {
      db.close()
    },
  }
}
