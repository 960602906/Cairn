/**
 * 会话列表头投影仓储（M12-07）：`events.append` 标脏，`session.list` 读取干净投影，
 * 脏或缺失时由调用方用事件重建后写回。投影只是缓存，可随时清空重建。
 */
import type Database from 'better-sqlite3'
import { RUN_STATES, type RunState, type SessionTeamBinding } from '@cairn/protocol'
import type { SessionListHeadRecord, Storage } from '../../types.js'
import type { SqliteContext } from './context.js'

interface HeadRow {
  session_id: string
  dirty: number
  crash: number
  team: string | null
  root_run_state: string | null
}

/** 其他仓储写投影的钩子；调用方负责事务（events.append / sessions.create / remove 都在事务内）。 */
export interface SessionListHeadHooks {
  markDirty(sessionIds: readonly string[]): void
  insertClean(sessionId: string): void
  remove(sessionId: string): void
}

export interface SessionListHeadsRepository {
  readonly sessionListHeads: Storage['sessionListHeads']
  readonly hooks: SessionListHeadHooks
}

function parseTeam(value: string | null): SessionTeamBinding | undefined {
  if (value === null) return undefined
  const parsed: unknown = JSON.parse(value)
  if (typeof parsed !== 'object' || parsed === null) throw new Error('invalid team projection')
  return parsed as SessionTeamBinding
}

function parseRootState(value: string | null): RunState | undefined {
  if (value === null) return undefined
  if (!(RUN_STATES as readonly string[]).includes(value)) {
    throw new Error('invalid root run state projection')
  }
  return value as RunState
}

function toRecord(row: HeadRow): SessionListHeadRecord {
  try {
    const team = parseTeam(row.team)
    const rootState = parseRootState(row.root_run_state)
    return {
      sessionId: row.session_id,
      dirty: row.dirty !== 0,
      crash: row.crash !== 0,
      ...(team === undefined ? {} : { team }),
      ...(rootState === undefined ? {} : { rootState }),
    }
  } catch {
    // 投影行损坏：按脏处理，让调用方用事件重建。
    return { sessionId: row.session_id, dirty: true, crash: false }
  }
}

/** SQLite 默认绑定变量上限；会话 id 占位符需同捆在一条语句里。 */
const SQLITE_MAX_VARIABLE_NUMBER = 999

export function createSessionListHeadsStore({ db }: SqliteContext): SessionListHeadsRepository {
  const readStatements = new Map<number, Database.Statement<[...string[]], HeadRow>>()
  const readStatement = (count: number): Database.Statement<[...string[]], HeadRow> => {
    let stmt = readStatements.get(count)
    if (!stmt) {
      const placeholders = Array.from({ length: count }, () => '?').join(', ')
      stmt = db.prepare<[...string[]], HeadRow>(
        `SELECT session_id, dirty, crash, team, root_run_state
         FROM session_list_heads
         WHERE session_id IN (${placeholders})`,
      )
      readStatements.set(count, stmt)
    }
    return stmt
  }
  const upsertClean = db.prepare<{
    sessionId: string
    crash: number
    team: string | null
    rootState: string | null
  }>(
    `INSERT INTO session_list_heads (session_id, dirty, crash, team, root_run_state)
     VALUES (@sessionId, 0, @crash, @team, @rootState)
     ON CONFLICT (session_id) DO UPDATE SET
       dirty = 0,
       crash = excluded.crash,
       team = excluded.team,
       root_run_state = excluded.root_run_state`,
  )
  const markDirtyStmt = db.prepare<[string]>(
    `INSERT INTO session_list_heads (session_id, dirty) VALUES (?, 1)
     ON CONFLICT (session_id) DO UPDATE SET dirty = 1`,
  )
  const insertCleanStmt = db.prepare<[string]>(
    `INSERT INTO session_list_heads (session_id, dirty) VALUES (?, 0)
     ON CONFLICT (session_id) DO NOTHING`,
  )
  const removeStmt = db.prepare<[string]>('DELETE FROM session_list_heads WHERE session_id = ?')

  return {
    sessionListHeads: {
      read(sessionIds) {
        if (sessionIds.length === 0) return []
        const rows = new Map<string, HeadRow>()
        const unique = [...new Set(sessionIds)]
        for (let offset = 0; offset < unique.length; offset += SQLITE_MAX_VARIABLE_NUMBER) {
          const chunk = unique.slice(offset, offset + SQLITE_MAX_VARIABLE_NUMBER)
          for (const row of readStatement(chunk.length).all(...chunk)) {
            rows.set(row.session_id, row)
          }
        }
        return sessionIds.map((sessionId) => {
          const row = rows.get(sessionId)
          return row === undefined ? { sessionId, dirty: true, crash: false } : toRecord(row)
        })
      },
      writeClean(heads) {
        if (heads.length === 0) return
        db.transaction(() => {
          for (const head of heads) {
            upsertClean.run({
              sessionId: head.sessionId,
              crash: head.crash ? 1 : 0,
              team: head.team === undefined ? null : JSON.stringify(head.team),
              rootState: head.rootState ?? null,
            })
          }
        })()
      },
    },
    hooks: {
      markDirty(sessionIds) {
        for (const sessionId of new Set(sessionIds)) markDirtyStmt.run(sessionId)
      },
      insertClean(sessionId) {
        insertCleanStmt.run(sessionId)
      },
      remove(sessionId) {
        removeStmt.run(sessionId)
      },
    },
  }
}
