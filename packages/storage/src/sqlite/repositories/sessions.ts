/**
 * 会话仓储（M11-06）：会话 CRUD、排序、全文检索与删除级联。
 *
 * 从 `storage.ts` 原样搬出；语句在创建时准备，删除级联的顺序与错误语义不变。
 * 会话存在性检查（权限规则、记忆、快照、后台命令）仍留在门面里，等这些仓储拆分时
 * 统一改用 `SqliteContext.sessionExists()`。
 */
import {
  StorageError,
  StorageErrorCode,
  type ListSessionsOptions,
  type SessionRecord,
  type SessionSearchHit,
  type SessionSearchOptions,
  type Storage,
} from '../../types.js'
import { normalizeQuery, searchSnippet } from '../../search.js'
import type { SqliteContext } from './context.js'
import { toSession, type ProjectRow, type SearchRow, type SessionRow } from './row-mappers.js'
import type { SessionListHeadHooks } from './session-list-heads.js'

/** 会话（公开签名见 `Storage`）。 */
export function createSessionsStore(
  { db, now }: SqliteContext,
  heads: SessionListHeadHooks,
): Pick<Storage, 'sessions'> {
  const q = {
    projectById: db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE project_id = ?'),
    sessionById: db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE session_id = ?'),
    sessions: db.prepare<
      {
        projectId: string | null
        includeArchived: number
        includeTrial: number
        includeAutoFix: number
      },
      SessionRow
    >(
      `SELECT * FROM sessions
       WHERE (@includeArchived = 1 OR archived = 0)
         AND (@includeTrial = 1 OR kind <> 'trial')
         AND (@includeAutoFix = 1 OR kind <> 'auto-fix')
         AND (@projectId IS NULL OR project_id = @projectId)
       ORDER BY pinned DESC, updated_at DESC, session_id`,
    ),
    insertSession: db.prepare(
      `INSERT INTO sessions
         (session_id, project_id, project_path, workspace_path, title, archived,
          kind, trial_agent_id, trial_draft_hash, trial_team_id, trial_team_draft_hash,
          model_provider_id, model_id, forked_from_session_id, forked_from_seq, forked_from_turn_id,
          created_at, updated_at)
       VALUES (@sessionId, @projectId, @projectPath, @workspacePath, @title, 0,
          @kind, @trialAgentId, @trialDraftHash, @trialTeamId, @trialTeamDraftHash,
          @modelProviderId, @modelId, @forkedFromSessionId, @forkedFromSeq, @forkedFromTurnId,
          @at, @at)`,
    ),
    setSessionModel: db.prepare(
      `UPDATE sessions SET model_provider_id = @providerId, model_id = @modelId, updated_at = @at
       WHERE session_id = @sessionId`,
    ),
    setSessionThinkingLevel: db.prepare(
      `UPDATE sessions SET thinking_level = @thinkingLevel, updated_at = @at
       WHERE session_id = @sessionId`,
    ),
    setSessionKind: db.prepare(
      'UPDATE sessions SET kind = @kind, updated_at = @at WHERE session_id = @sessionId',
    ),
    updateSession: db.prepare(
      `UPDATE sessions SET
         title = coalesce(@title, title),
         archived = max(archived, @archived),
         updated_at = @at
       WHERE session_id = @sessionId`,
    ),
    // 取消归档要能把 archived 归零，updateSession 的 max(archived, @archived) 做不到
    unarchiveSession: db.prepare(
      'UPDATE sessions SET archived = 0, updated_at = @at WHERE session_id = @sessionId',
    ),
    // 置顶不碰 updated_at：列表先按置顶、再按最近使用排，置顶本身不算“刚用过”。
    setSessionPinned: db.prepare(
      'UPDATE sessions SET pinned = @pinned WHERE session_id = @sessionId',
    ),
    setSessionWorkspaceReclaimed: db.prepare(
      'UPDATE sessions SET workspace_reclaimed = @reclaimed WHERE session_id = @sessionId',
    ),
    setSessionAutoHandleInbox: db.prepare(
      'UPDATE sessions SET auto_handle_inbox = @enabled WHERE session_id = @sessionId',
    ),
    deleteSessionEvents: db.prepare('DELETE FROM events WHERE session_id = ?'),
    deleteSessionFileChanges: db.prepare('DELETE FROM file_changes WHERE session_id = ?'),
    // hunks.change_id 没有 ON DELETE CASCADE：必须先删 hunk，再删改动记录（M1-08b）。
    deleteSessionHunks: db.prepare(
      'DELETE FROM hunks WHERE change_id IN (SELECT change_id FROM file_changes WHERE session_id = ?)',
    ),
    deleteSessionPermissionRules: db.prepare('DELETE FROM permission_rules WHERE session_id = ?'),
    deleteSessionRuns: db.prepare('DELETE FROM agent_runs WHERE session_id = ?'),
    deleteSessionSnapshots: db.prepare('DELETE FROM run_snapshots WHERE session_id = ?'),
    deleteSessionViewSnapshots: db.prepare(
      'DELETE FROM session_view_snapshots WHERE session_id = ?',
    ),
    deleteSessionChangeSets: db.prepare('DELETE FROM change_sets WHERE session_id = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE session_id = ?'),
    deleteSearchText: db.prepare('DELETE FROM session_search_text WHERE session_id = ?'),
    searchTextFts: db.prepare<{ query: string; includeArchived: number; limit: number }, SearchRow>(
      `SELECT search.session_id AS session_id, search.text AS text
       FROM session_search_fts
       JOIN session_search_text AS search ON search.rowid = session_search_fts.rowid
       JOIN sessions AS s ON s.session_id = search.session_id
       WHERE session_search_fts MATCH @query
         AND (@includeArchived = 1 OR s.archived = 0)
         AND s.kind = 'normal'
       ORDER BY s.pinned DESC, s.updated_at DESC
       LIMIT @limit`,
    ),
  }

  const updateSession = (
    sessionId: string,
    title: string | null,
    archived: 0 | 1,
  ): SessionRecord => {
    const { changes } = q.updateSession.run({ sessionId, title, archived, at: now() })
    if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
    return toSession(q.sessionById.get(sessionId)!)
  }

  return {
    sessions: {
      create(input) {
        return db.transaction(() => {
          const project = q.projectById.get(input.projectId)
          if (!project)
            throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
          if (q.sessionById.get(input.sessionId)) {
            throw new StorageError(StorageErrorCode.Conflict, { sessionId: input.sessionId })
          }
          const {
            model,
            kind,
            trialAgentId,
            trialDraftHash,
            trialTeamId,
            trialTeamDraftHash,
            forkedFromSessionId,
            forkedFromSeq,
            forkedFromTurnId,
            ...rest
          } = input
          q.insertSession.run({
            ...rest,
            projectPath: project.path,
            kind: kind ?? 'normal',
            trialAgentId: trialAgentId ?? null,
            trialDraftHash: trialDraftHash ?? null,
            trialTeamId: trialTeamId ?? null,
            trialTeamDraftHash: trialTeamDraftHash ?? null,
            modelProviderId: model?.providerId ?? null,
            modelId: model?.modelId ?? null,
            forkedFromSessionId: forkedFromSessionId ?? null,
            forkedFromSeq: forkedFromSeq ?? null,
            forkedFromTurnId: forkedFromTurnId ?? null,
            at: now(),
          })
          // 新会话没有事件：列表头是干净的空状态（M12-07）。
          heads.insertClean(input.sessionId)
          return toSession(q.sessionById.get(input.sessionId)!)
        })()
      },
      get(sessionId) {
        const row = q.sessionById.get(sessionId)
        return row && toSession(row)
      },
      list(listOptions: ListSessionsOptions = {}) {
        return q.sessions
          .all({
            projectId: listOptions.projectId ?? null,
            includeArchived: listOptions.includeArchived ? 1 : 0,
            includeTrial: listOptions.includeTrial ? 1 : 0,
            includeAutoFix: listOptions.includeAutoFix ? 1 : 0,
          })
          .map(toSession)
      },
      searchText(query: string, searchOptions: SessionSearchOptions = {}) {
        const normalized = normalizeQuery(query)
        if (normalized === undefined) return []
        const limit = Math.max(0, searchOptions.limit ?? 100)
        if (limit === 0) return []
        const includeArchived = searchOptions.includeArchived ? 1 : 0
        const terms = normalized.toLowerCase().split(' ')
        let rows: SearchRow[]
        // trigram 分词只支持 ≥3 个字符的子串；更短的词（常见的中文两字词）退回 LIKE。
        if (terms.every((term) => term.length >= 3)) {
          const match = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' AND ')
          rows = q.searchTextFts.all({ query: match, includeArchived, limit })
        } else {
          const conditions = terms.map(
            (_term, index) => `instr(lower(search.text), @term${index}) > 0`,
          )
          const statement = db.prepare(
            `SELECT search.session_id AS session_id, search.text AS text
             FROM session_search_text AS search
             JOIN sessions AS s ON s.session_id = search.session_id
             WHERE (@includeArchived = 1 OR s.archived = 0)
               AND s.kind = 'normal'
               AND ${conditions.join(' AND ')}
             ORDER BY s.pinned DESC, s.updated_at DESC
             LIMIT @limit`,
          )
          const params: Record<string, string | number> = { includeArchived, limit }
          terms.forEach((term, index) => {
            params[`term${index}`] = term
          })
          rows = statement.all(params) as SearchRow[]
        }
        return rows.map((row): SessionSearchHit => ({
          sessionId: row.session_id,
          snippet: searchSnippet(row.text, normalized),
        }))
      },
      remove(sessionId) {
        if (!q.sessionById.get(sessionId)) {
          throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        }
        db.transaction(() => {
          q.deleteSearchText.run(sessionId)
          q.deleteSessionEvents.run(sessionId)
          q.deleteSessionHunks.run(sessionId)
          q.deleteSessionFileChanges.run(sessionId)
          q.deleteSessionPermissionRules.run(sessionId)
          q.deleteSessionRuns.run(sessionId)
          q.deleteSessionSnapshots.run(sessionId)
          q.deleteSessionViewSnapshots.run(sessionId)
          q.deleteSessionChangeSets.run(sessionId)
          heads.remove(sessionId)
          q.deleteSession.run(sessionId)
        })()
      },
      rename: (sessionId, title) => updateSession(sessionId, title, 0),
      setPinned(sessionId, pinned) {
        const { changes } = q.setSessionPinned.run({ sessionId, pinned: pinned ? 1 : 0 })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setWorkspaceReclaimed(sessionId, reclaimed) {
        const { changes } = q.setSessionWorkspaceReclaimed.run({
          sessionId,
          reclaimed: reclaimed ? 1 : 0,
        })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setAutoHandleInbox(sessionId, enabled) {
        const { changes } = q.setSessionAutoHandleInbox.run({
          sessionId,
          enabled: enabled ? 1 : 0,
        })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      archive: (sessionId) => updateSession(sessionId, null, 1),
      unarchive(sessionId) {
        const { changes } = q.unarchiveSession.run({ sessionId, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setModel(sessionId, model) {
        const { changes } = q.setSessionModel.run({ sessionId, ...model, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setThinkingLevel(sessionId, thinkingLevel) {
        const { changes } = q.setSessionThinkingLevel.run({ sessionId, thinkingLevel, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setKind(sessionId, kind) {
        const { changes } = q.setSessionKind.run({ sessionId, kind, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      touch: (sessionId) => updateSession(sessionId, null, 0),
    },
  }
}
