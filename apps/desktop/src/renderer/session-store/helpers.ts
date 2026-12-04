import { createSessionView, reduceSession, sessionStatus, type SessionView } from '@cairn/core'
import {
  RpcError,
  type AskUserResolution,
  type ErrorInfo,
  type EventEnvelope,
  type SessionSummary,
} from '@cairn/protocol'
import type { SessionState } from './types.js'

/** 把界面上的回答（或取消）转换成 `question.resolve` 的参数。 */
export function questionResolution(resolution: AskUserResolution) {
  return 'cancelled' in resolution
    ? { cancelled: true as const }
    : { answers: [...resolution.answers] }
}

export const toError = (error: unknown): ErrorInfo =>
  error instanceof RpcError ? error.toInfo() : { code: 'unknown' }

/** 最近使用的 Agent（M3-12）：只存 id，界面按列表过滤；本地存储不可用时只在本次会话里保留。 */
export const RECENT_AGENTS_KEY = 'cairn.recentAgents'
export const RECENT_AGENTS_MAX = 8

export const inspectionKey = (sessionId: string, runId?: string) =>
  `${sessionId}:${runId ?? 'root'}`

export function readRecentAgents(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): string[] {
  try {
    const raw = storage?.getItem(RECENT_AGENTS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string').slice(0, RECENT_AGENTS_MAX)
      : []
  } catch {
    return []
  }
}

export function writeRecentAgents(ids: readonly string[]): void {
  try {
    globalThis.localStorage?.setItem(RECENT_AGENTS_KEY, JSON.stringify(ids))
  } catch {
    // 隐私模式或测试环境里 localStorage 不可用
  }
}

/** 这些事件说明等待的那一轮已经开始或不会再开始。 */
const TURN_SETTLED = new Set([
  'turn.started',
  'turn.completed',
  'turn.failed',
  'turn.aborted',
  'session.crashed',
])

export const withoutKey = <T>(record: Readonly<Record<string, T>>, key: string) => {
  if (!(key in record)) return record
  const { [key]: _removed, ...rest } = record
  return rest
}

/** 一次去掉多个键（P2-2）：删除会话时连同它的改动集详情缓存一起清掉。 */
export const omitKeys = <T>(record: Readonly<Record<string, T>>, keys: readonly string[]) => {
  if (keys.length === 0) return record
  const next = { ...record }
  for (const key of keys) delete next[key]
  return next
}

/** 界面显示的会话状态：等待开始时视为运行中。 */
export const displayStatus = (state: Pick<SessionState, 'awaitingTurn'>, view: SessionView) =>
  state.awaitingTurn[view.sessionId] ? 'running' : sessionStatus(view)

/** 只更新列表中一个会话的状态。 */
export const withStatus = (
  sessions: readonly SessionSummary[],
  sessionId: string,
  status: SessionSummary['status'],
) => sessions.map((s) => (s.sessionId === sessionId && s.status !== status ? { ...s, status } : s))

/** 把事件归约进会话投影，并同步等待标记与列表中的状态。 */
export function reduceInto(
  state: SessionState,
  sessionId: string,
  events: readonly EventEnvelope[],
): Pick<SessionState, 'views' | 'sessions' | 'awaitingTurn'> {
  let view = state.views[sessionId] ?? createSessionView(sessionId)
  for (const event of events) view = reduceSession(view, event)
  const awaitingTurn = events.some((e) => TURN_SETTLED.has(e.type))
    ? withoutKey(state.awaitingTurn, sessionId)
    : state.awaitingTurn
  return {
    views: { ...state.views, [sessionId]: view },
    awaitingTurn,
    sessions: state.sessions.map((session) => {
      if (session.sessionId !== sessionId) return session
      const status = displayStatus({ awaitingTurn }, view)
      const title = view.info ? view.info.title : session.title
      const team = view.info?.team
      if (
        session.status === status &&
        session.title === title &&
        session.team?.teamId === team?.teamId &&
        session.team?.version === team?.version
      )
        return session
      const { team: _team, ...rest } = session
      return { ...rest, status, title, ...(team ? { team } : {}) }
    }),
  }
}

export function createInitialSessionState(): SessionState {
  return {
    sessions: [],
    showArchivedSessions: false,
    views: {},
    activeSessionId: undefined,
    awaitingTurn: {},
    approvals: {},
    questions: {},
    changes: {},
    changeSets: {},
    changeSetsLoading: {},
    changeSetDetails: {},
    changeSetLoading: {},
    changeSetErrors: {},
    projects: [],
    settings: undefined,
    providerPlugins: undefined,
    themePlugins: undefined,
    agentPlugins: undefined,
    teamPlugins: undefined,
    appInfo: undefined,
    updateStatus: undefined,
    error: undefined,
    agents: [],
    // 还没读回来；`undefined` 与“确实没有模板”区分开，新对话页据此决定是否清掉记住的选择。
    teams: undefined,
    recentAgents: readRecentAgents(),
    inspections: {},
    activity: undefined,
    autofix: undefined,
    schedule: [],
    scheduleLoaded: false,
    activityLoading: false,
    activityError: undefined,
    commands: [],
    commandsLoading: false,
    commandOutputs: {},
  }
}
