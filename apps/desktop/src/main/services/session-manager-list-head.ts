/**
 * 会话列表头的轻量投影（P1-4）：不重建完整 `SessionView` 就读取崩溃、团队绑定与根运行状态。
 */
import { canTransition } from '@cairn/core'
import type { PersistedEvent, RunState, SessionTeamBinding } from '@cairn/protocol'
import type { SessionEventService } from './event-service.js'

export interface SessionListHead {
  readonly archived: boolean
  readonly crash: boolean
  readonly rootState: RunState | undefined
  readonly team: SessionTeamBinding | undefined
}

export const SESSION_LIST_HEAD_EVENT_TYPES = [
  'session.crashed',
  'session.team.changed',
  'turn.started',
  'run.created',
  'run.state.changed',
  'run.disposed',
] as const

const RUN_STATE_EVENT_TYPES = ['run.created', 'run.state.changed', 'run.disposed'] as const

/** 从一组事件中提取各运行的状态（供列表头与启动恢复共用）。 */
export function extractRunStates(
  list: readonly Pick<PersistedEvent, 'type' | 'runId' | 'parentRunId' | 'payload'>[],
): { readonly parentRunId?: string; readonly state: RunState }[] {
  const runs = new Map<string, { readonly parentRunId?: string; state: RunState }>()
  const order: string[] = []
  for (const event of list) {
    switch (event.type) {
      case 'run.created':
        runs.set(event.runId, {
          ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
          state: 'idle',
        })
        order.push(event.runId)
        break
      case 'run.state.changed': {
        const run = runs.get(event.runId)
        const to = (event.payload as { to: RunState }).to
        if (run && canTransition(run.state, to)) run.state = to
        break
      }
      case 'run.disposed':
        if (runs.has(event.runId) && runs.get(event.runId)!.state !== 'disposed') {
          runs.get(event.runId)!.state = 'disposed'
        }
        break
    }
  }
  return order.map((id) => runs.get(id)!)
}

export function readSessionRunStates(
  events: Pick<SessionEventService, 'readTypes'>,
  sessionId: string,
): { readonly parentRunId?: string; readonly state: RunState }[] {
  return extractRunStates(events.readTypes(sessionId, [...RUN_STATE_EVENT_TYPES]))
}

type HeadEvent = Pick<PersistedEvent, 'type' | 'runId' | 'parentRunId' | 'payload'>

function sessionListHeadFromEvents(
  headEvents: readonly HeadEvent[],
  archived: boolean,
): SessionListHead {
  let crash = false
  let team: SessionTeamBinding | undefined
  for (const event of headEvents) {
    switch (event.type) {
      case 'session.crashed':
        crash = true
        break
      case 'turn.started':
        crash = false
        break
      case 'session.team.changed':
        team = (event.payload as { team?: SessionTeamBinding }).team
        break
    }
  }
  const rootState = extractRunStates(headEvents).findLast(
    (run) => run.parentRunId === undefined,
  )?.state
  return { archived, crash, rootState, team }
}

export function readSessionListHead(
  events: Pick<SessionEventService, 'readTypes'>,
  sessionId: string,
  archived: boolean,
): SessionListHead {
  return sessionListHeadFromEvents(
    events.readTypes(sessionId, [...SESSION_LIST_HEAD_EVENT_TYPES]),
    archived,
  )
}

/** 批量读取列表头：一次查询所有会话的轻量事件，消除 500 会话的 N+1 查询（M11-09）。 */
export function readSessionListHeads(
  events: Pick<SessionEventService, 'readTypes' | 'readTypesForSessions' | 'readSessionListHeads'>,
  sessions: readonly { readonly sessionId: string; readonly archived: boolean }[],
): ReadonlyMap<string, SessionListHead> {
  const bySession = new Map<string, HeadEvent[]>()
  const types = [...SESSION_LIST_HEAD_EVENT_TYPES]
  const sessionIds = sessions.map((session) => session.sessionId)
  const add = (sessionId: string, event: HeadEvent) => {
    const list = bySession.get(sessionId)
    if (list === undefined) bySession.set(sessionId, [event])
    else list.push(event)
  }
  let batched = false
  if (events.readSessionListHeads !== undefined) {
    try {
      for (const row of events.readSessionListHeads(sessionIds, types)) {
        add(row.sessionId, {
          type: row.type,
          runId: row.runId,
          ...(row.parentRunId === undefined ? {} : { parentRunId: row.parentRunId }),
          payload: {
            ...(row.team === undefined ? {} : { team: row.team }),
            ...(row.to === undefined ? {} : { to: row.to }),
          },
        } as HeadEvent)
      }
      batched = true
    } catch {
      // 批量查询失败（例如旧库意外损坏）时退回逐会话读取，不能让整个列表打不开。
      bySession.clear()
    }
  }
  if (!batched) {
    if (events.readTypesForSessions !== undefined) {
      for (const event of events.readTypesForSessions(sessionIds, types)) {
        add(event.sessionId, event)
      }
    } else {
      for (const session of sessions) {
        bySession.set(session.sessionId, events.readTypes(session.sessionId, types))
      }
    }
  }
  return new Map(
    sessions.map((session) => [
      session.sessionId,
      sessionListHeadFromEvents(bySession.get(session.sessionId) ?? [], session.archived),
    ]),
  )
}
