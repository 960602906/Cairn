/**
 * 事件仓储（M11-06）：事件读写、实时增量拒绝、按类型读取与全文索引维护。
 *
 * 从 `storage.ts` 原样搬出；`append` 的事务与按会话合并 FTS 正文的写法（M11-01）不变。
 */
import type Database from 'better-sqlite3'
import { isLiveEventType, type ContentPart, type PersistedEvent } from '@cairn/protocol'
import { StorageError, StorageErrorCode, type Storage } from '../../types.js'
import { contentText, searchableText } from '../../search.js'
import type { SqliteContext } from './context.js'
import { toEvent, type EventRow } from './row-mappers.js'

export interface EventsStoreResult {
  readonly events: Storage['events']
  /** 旧数据库首次打开时回填搜索正文；之后由 `append` 增量维护。返回门面之前调用一次。 */
  readonly backfillSearch: () => void
}

/** 事件读写（公开签名见 `Storage`）。 */
export function createEventsStore({
  db,
  sessionExists,
  onInvalidEvent,
}: SqliteContext): EventsStoreResult {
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
      readTurn: (sessionId, completedSeq) =>
        toPersistedEvents(q.readTurn.all(sessionId, completedSeq, sessionId, completedSeq)),
      maxSeq,
      count: () => q.countEvents.get()?.count ?? 0,
    },
  }
}
