/**
 * SQLite 仓储共享上下文（M11-06）：连接、时钟与跨表只读检查。
 *
 * 仓储模块只通过这里访问连接，避免彼此 import 形成环。检查语句与会话/项目仓储的
 * 「是否存在」语义一致（只读单行查询）。
 */
import type Database from 'better-sqlite3'

export interface SqliteContext {
  readonly db: Database.Database
  readonly now: () => number
  /** 会话是否存在（跨仓储的只读检查）。 */
  sessionExists(sessionId: string): boolean
  /** 项目是否存在（跨仓储的只读检查；软删除的项目仍算存在，与原有查询一致）。 */
  projectExists(projectId: string): boolean
  /** 读回的事件没通过 schema 校验时的诊断回调（P2-11）。 */
  readonly onInvalidEvent?: ((sessionId: string, seq: number, problem: string) => void) | undefined
}

export function createSqliteContext(
  db: Database.Database,
  now: () => number,
  onInvalidEvent?: (sessionId: string, seq: number, problem: string) => void,
): SqliteContext {
  const session = db.prepare<[string], { one: number }>(
    'SELECT 1 AS one FROM sessions WHERE session_id = ?',
  )
  const project = db.prepare<[string], { one: number }>(
    'SELECT 1 AS one FROM projects WHERE project_id = ?',
  )
  return {
    db,
    now,
    sessionExists: (sessionId) => session.get(sessionId) !== undefined,
    projectExists: (projectId) => project.get(projectId) !== undefined,
    onInvalidEvent,
  }
}
