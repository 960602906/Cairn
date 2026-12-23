/**
 * 事件仓储（M11-06）：事件读写、实时增量拒绝、按类型读取与全文索引维护。
 *
 * 从 `storage.ts` 原样搬出；`append` 的事务与按会话合并 FTS 正文的写法（M11-01）不变。
 */
import type Database from 'better-sqlite3'
import {
  isLiveEventType,
  type ContentPart,
  type PersistedEvent,
  type RunState,
  type SessionTeamBinding,
} from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type SessionListHeadEvent,
  type Storage,
} from '../../types.js'
import { contentText, searchableText } from '../../search.js'
import type { SqliteContext } from './context.js'
import { toEvent, type EventRow } from './row-mappers.js'
import type { SessionListHeadHooks } from './session-list-heads.js'

export interface EventsStoreResult {
  readonly events: Storage['events']
  /** 旧数据库首次打开时回填搜索正文；之后由 `append` 增量维护。返回门面之前调用一次。 */
  readonly backfillSearch: () => void
}

interface HeadRow {
  session_id: string
  seq: number
  type: string
  run_id: string
  parent_run_id: string | null
  team: string | null
  to_state: string | null
  plan_id: string | null
}

function parseHeadTeam(value: string): SessionTeamBinding | undefined {
  const parsed: unknown = JSON.parse(value)
  return typeof parsed === 'object' && parsed !== null ? (parsed as SessionTeamBinding) : undefined
}

/** SQLite 默认绑定变量上限；会话 id 与类型占位符需同捆在一条语句里。 */
const SQLITE_MAX_VARIABLE_NUMBER = 999

function sessionIdChunkSize(typeCount: number): number {
  return Math.max(1, SQLITE_MAX_VARIABLE_NUMBER - typeCount)
}

/** 事件读写（公开签名见 `Storage`）。 */
export function createEventsStore(
  { db, sessionExists, onInvalidEvent }: SqliteContext,
  heads: SessionListHeadHooks,
): EventsStoreResult {
  const q = {
    maxSeq: db.prepare<[string], { seq: number | null }>(
      'SELECT max(seq) AS seq FROM events WHERE session_id = ?',
    ),
    countEvents: db.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM events'),
    insertEvent: db.prepare(
      `INSERT INTO events (session_id, seq, run_id, parent_run_id, turn_id, step_id, type, v, ts, payload)
       VALUES (@sessionId, @seq, @runId, @parentRunId, @turnId, @stepId, @type, @v, @ts, @payload)`,
    ),
    readAfter: db.prepare<[string, number, number], EventRow>(
      'SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    ),
    readTurn: db.prepare<[string, number, string, number], EventRow>(
      `SELECT * FROM events
       WHERE session_id = ? AND seq <= ?
         AND seq > COALESCE((
           SELECT MAX(seq) FROM events
           WHERE session_id = ? AND seq < ?
             AND parent_run_id IS NULL
             AND type IN ('turn.completed', 'turn.failed', 'turn.aborted')
         ), 0)
       ORDER BY seq`,
    ),
    insertSearchText: db.prepare(
      'INSERT INTO session_search_text (session_id, text) VALUES (@sessionId, @text)',
    ),
    upsertSearchText: db.prepare(
      `INSERT INTO session_search_text (session_id, text) VALUES (@sessionId, @text)
       ON CONFLICT (session_id) DO UPDATE SET
         text = session_search_text.text || char(10) || excluded.text`,
    ),
    countSearchText: db.prepare<[], { count: number }>(
      'SELECT COUNT(*) AS count FROM session_search_text',
    ),
    searchableEvents: db.prepare<[], { session_id: string; payload: string }>(
      `SELECT session_id, payload FROM events
       WHERE type IN ('message.user', 'message.assistant.completed')
       ORDER BY session_id, seq`,
    ),
  }

  const maxSeq = (sessionId: string): number => q.maxSeq.get(sessionId)?.seq ?? 0

  /** 旧数据库首次打开时回填搜索正文；之后由 `append` 增量维护。 */
  const backfillSearch = (): void => {
    if ((q.countSearchText.get()?.count ?? 0) > 0) return
    const rows = q.searchableEvents.all()
    if (rows.length === 0) return
    const bySession = new Map<string, string[]>()
    for (const row of rows) {
      let content: unknown
      try {
        content = (JSON.parse(row.payload) as { content?: unknown }).content
      } catch {
        continue
      }
      if (!Array.isArray(content)) continue
      const text = contentText(content as readonly ContentPart[])
      if (text === undefined) continue
      const list = bySession.get(row.session_id) ?? []
      list.push(text)
      bySession.set(row.session_id, list)
    }
    if (bySession.size === 0) return
    db.transaction(() => {
      for (const [sessionId, texts] of bySession) {
        q.insertSearchText.run({ sessionId, text: texts.join('\n') })
      }
    })()
  }

  const append = db.transaction((events: readonly PersistedEvent[]) => {
    const lastSeq = new Map<string, number>()
    // 全文索引按会话合并到本次 append 结束再写一次（M11-01）。逐条 upsert 会让 FTS 触发器
    // 每次都重新索引整个会话的正文，长会话回填 / 夹具导入退化成 O(n²)。
    const pendingSearch = new Map<string, string[]>()
    for (const event of events) {
      if (isLiveEventType(event.type)) {
        throw new StorageError(StorageErrorCode.InvalidEvent, { type: event.type, seq: event.seq })
      }
      let last = lastSeq.get(event.sessionId)
      if (last === undefined) {
        if (!sessionExists(event.sessionId)) {
          throw new StorageError(StorageErrorCode.InvalidEvent, { sessionId: event.sessionId })
        }
        last = maxSeq(event.sessionId)
      }
      // 严格递增，允许空缺（增量事件占用的 seq 不落库）
      if (event.seq <= last) {
        throw new StorageError(StorageErrorCode.SeqConflict, {
          sessionId: event.sessionId,
          after: last,
          actual: event.seq,
        })
      }
      q.insertEvent.run({
        sessionId: event.sessionId,
        seq: event.seq,
        runId: event.runId,
        parentRunId: event.parentRunId ?? null,
        turnId: event.turnId ?? null,
        stepId: event.stepId ?? null,
        type: event.type,
        v: event.v,
        ts: event.ts,
        payload: JSON.stringify(event.payload),
      })
      const text = searchableText(event)
      if (text !== undefined) {
        const texts = pendingSearch.get(event.sessionId)
        if (texts === undefined) pendingSearch.set(event.sessionId, [text])
        else texts.push(text)
      }
      lastSeq.set(event.sessionId, event.seq)
    }
    for (const [sessionId, texts] of pendingSearch) {
      q.upsertSearchText.run({ sessionId, text: texts.join('\n') })
    }
    // M12-07：任意持久化事件都可能改变列表头；统一标脏，列表读取时再重建。
    heads.markDirty([...lastSeq.keys()])
  })

  const readTypesStatements = new Map<
    number,
    Database.Statement<[string, ...(string | number)[]], EventRow>
  >()

  const readTypesStatement = (count: number) => {
    let stmt = readTypesStatements.get(count)
    if (!stmt) {
      const placeholders = Array.from({ length: count }, () => '?').join(', ')
      stmt = db.prepare<[string, ...(string | number)[]], EventRow>(
        `SELECT * FROM events INDEXED BY events_by_session_type
         WHERE session_id = ? AND type IN (${placeholders}) ORDER BY seq LIMIT ?`,
      )
      readTypesStatements.set(count, stmt)
    }
    return stmt
  }

  const readTypesForSessionsStatements = new Map<
    string,
    Database.Statement<[...(string | number)[]], EventRow>
  >()

  const readTypesForSessionsStatement = (sessionCount: number, typeCount: number) => {
    const key = `${sessionCount}:${typeCount}`
    let stmt = readTypesForSessionsStatements.get(key)
    if (!stmt) {
      const placeholders = (count: number) => Array.from({ length: count }, () => '?').join(', ')
      stmt = db.prepare<[...(string | number)[]], EventRow>(
        `SELECT * FROM events INDEXED BY events_by_session_type
         WHERE session_id IN (${placeholders(sessionCount)})
           AND type IN (${placeholders(typeCount)})
         ORDER BY session_id, seq`,
      )
      readTypesForSessionsStatements.set(key, stmt)
    }
    return stmt
  }

  const readSessionListHeadsStatements = new Map<
    string,
    Database.Statement<[...(string | number)[]], HeadRow>
  >()

  const readSessionListHeadsStatement = (sessionCount: number, typeCount: number) => {
    const key = `${sessionCount}:${typeCount}`
    let stmt = readSessionListHeadsStatements.get(key)
    if (!stmt) {
      const placeholders = (count: number) => Array.from({ length: count }, () => '?').join(', ')
      // 旧库可能有半写入/迁移遗漏的坏 payload；旧逐会话路径会跳过该事件，
      // 这里用 json_valid 保持同样行为，避免一条坏记录让整个列表抛错。
      stmt = db.prepare<[...(string | number)[]], HeadRow>(
        `SELECT session_id, seq, type, run_id, parent_run_id,
                json_extract(payload, '$.team') AS team,
                json_extract(payload, '$.to') AS to_state,
                json_extract(payload, '$.planId') AS plan_id
         FROM events INDEXED BY events_by_session_type
         WHERE session_id IN (${placeholders(sessionCount)})
           AND type IN (${placeholders(typeCount)})
           AND json_valid(payload) = 1
         ORDER BY session_id, seq`,
      )
      readSessionListHeadsStatements.set(key, stmt)
    }
    return stmt
  }

  const toPersistedEvents = (rows: readonly EventRow[]): PersistedEvent[] =>
    rows.flatMap((row) => {
      const event = toEvent(row, (problem) => onInvalidEvent?.(row.session_id, row.seq, problem))
      return event ? [event] : []
    })

  return {
    backfillSearch,
    events: {
      append: (events) => append(events),
      readAfter(sessionId, afterSeq, limit) {
        const max = limit === undefined ? -1 : Math.max(0, limit)
        return toPersistedEvents(q.readAfter.all(sessionId, afterSeq, max))
      },
      readTypes(sessionId, types, limit) {
        if (types.length === 0 || (limit !== undefined && limit <= 0)) return []
        const max = limit === undefined ? -1 : limit
        return toPersistedEvents(readTypesStatement(types.length).all(sessionId, ...types, max))
      },
      readTypesForSessions(sessionIds, types) {
        if (sessionIds.length === 0 || types.length === 0) return []
        const result: PersistedEvent[] = []
        // SQLite 默认变量上限约 999；分批避免会话数增长后超限。
        const chunkSize = sessionIdChunkSize(types.length)
        for (let offset = 0; offset < sessionIds.length; offset += chunkSize) {
          const chunk = sessionIds.slice(offset, offset + chunkSize)
          const rows = readTypesForSessionsStatement(chunk.length, types.length).all(
            ...chunk,
            ...types,
          )
          result.push(...toPersistedEvents(rows))
        }
        return result
      },
      readSessionListHeads(sessionIds, types) {
        if (sessionIds.length === 0 || types.length === 0) return []
        const result: SessionListHeadEvent[] = []
        const chunkSize = sessionIdChunkSize(types.length)
        for (let offset = 0; offset < sessionIds.length; offset += chunkSize) {
          const chunk = sessionIds.slice(offset, offset + chunkSize)
          const rows = readSessionListHeadsStatement(chunk.length, types.length).all(
            ...chunk,
            ...types,
          )
          result.push(
            ...rows.map((row) => {
              const team = row.team === null ? undefined : parseHeadTeam(row.team)
              return {
                sessionId: row.session_id,
                seq: row.seq,
                type: row.type,
                runId: row.run_id,
                ...(row.parent_run_id === null ? {} : { parentRunId: row.parent_run_id }),
                ...(team === undefined ? {} : { team }),
                ...(row.to_state === null ? {} : { to: row.to_state as RunState }),
                ...(row.plan_id === null ? {} : { planId: row.plan_id }),
              }
            }),
          )
        }
        return result
      },
      readTurn: (sessionId, completedSeq) =>
        toPersistedEvents(q.readTurn.all(sessionId, completedSeq, sessionId, completedSeq)),
      maxSeq,
      count: () => q.countEvents.get()?.count ?? 0,
    },
  }
}
