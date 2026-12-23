/**
 * 会话列表头的轻量投影（P1-4）：不重建完整 `SessionView` 就读取崩溃、团队绑定与根运行状态。
 */
import { canTransition } from '@cairn/core'
import type { PersistedEvent, RunState, SessionTeamBinding } from '@cairn/protocol'
import type { SessionListHeadEvent } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'
import { EventTypes } from '@cairn/protocol'

export interface SessionListHead {
  readonly archived: boolean
  readonly crash: boolean
  readonly rootState: RunState | undefined
  readonly team: SessionTeamBinding | undefined
  /** 最近提出的计划仍未被批准或拒绝。 */
  readonly planPending: boolean
}

export const SESSION_LIST_HEAD_EVENT_TYPES = [
  EventTypes.SESSION_CRASHED,
  EventTypes.SESSION_TEAM_CHANGED,
  EventTypes.TURN_STARTED,
  EventTypes.RUN_CREATED,
  EventTypes.RUN_STATE_CHANGED,
  EventTypes.RUN_DISPOSED,
  EventTypes.PLAN_PROPOSED,
  EventTypes.PLAN_APPROVED,
  EventTypes.PLAN_REJECTED,
] as const

const RUN_STATE_EVENT_TYPES = [
  EventTypes.RUN_CREATED,
  EventTypes.RUN_STATE_CHANGED,
  EventTypes.RUN_DISPOSED,
] as const

/** 从一组事件中提取各运行的状态（供列表头与启动恢复共用）。 */
export function extractRunStates(
  list: readonly Pick<PersistedEvent, 'type' | 'runId' | 'parentRunId' | 'payload'>[],
): { readonly parentRunId?: string; readonly state: RunState }[] {
  const runs = new Map<string, { readonly parentRunId?: string; state: RunState }>()
  const order: string[] = []
  for (const event of list) {
    switch (event.type) {
      case EventTypes.RUN_CREATED:
        runs.set(event.runId, {
          ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
          state: 'idle',
        })
        order.push(event.runId)
        break
      case EventTypes.RUN_STATE_CHANGED: {
        const run = runs.get(event.runId)
        const to = (event.payload as { to: RunState }).to
        if (run && canTransition(run.state, to)) run.state = to
        break
      }
      case EventTypes.RUN_DISPOSED:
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

const emptySessionListHead = (archived: boolean): SessionListHead => ({
  archived,
  crash: false,
  rootState: undefined,
  team: undefined,
  planPending: false,
})

/** 按 `session_id, seq` 顺序增量归约列表头，避免为 500 会话物化上万条头事件（M12-07）。 */
class SessionHeadAccumulator {
  private crash = false
  private team: SessionTeamBinding | undefined
  /** 最近提出且尚未批准或拒绝的计划；没有待批准计划时为 undefined。 */
  private pendingPlanId: string | undefined
  private readonly runs = new Map<string, { readonly parentRunId?: string; state: RunState }>()
  private readonly runOrder: string[] = []

  applyType(
    type: string,
    runId: string,
    options: {
      readonly parentRunId?: string
      readonly team?: SessionTeamBinding
      readonly to?: RunState
      readonly planId?: string
    },
  ): void {
    switch (type) {
      case EventTypes.SESSION_CRASHED:
        this.crash = true
        break
      case EventTypes.TURN_STARTED:
        this.crash = false
        break
      case EventTypes.SESSION_TEAM_CHANGED:
        this.team = options.team
        break
      case EventTypes.RUN_CREATED:
        this.runs.set(runId, {
          ...(options.parentRunId === undefined ? {} : { parentRunId: options.parentRunId }),
          state: 'idle',
        })
        this.runOrder.push(runId)
        break
      case EventTypes.RUN_STATE_CHANGED: {
        if (options.to === undefined) break
        const run = this.runs.get(runId)
        if (run !== undefined && canTransition(run.state, options.to)) run.state = options.to
        break
      }
      case EventTypes.RUN_DISPOSED: {
        const run = this.runs.get(runId)
        if (run !== undefined && run.state !== 'disposed') run.state = 'disposed'
        break
      }
      case EventTypes.PLAN_PROPOSED:
        this.pendingPlanId = options.planId ?? ''
        break
      case EventTypes.PLAN_APPROVED:
      case EventTypes.PLAN_REJECTED:
        if (options.planId === undefined || options.planId === this.pendingPlanId) {
          this.pendingPlanId = undefined
        }
        break
    }
  }

  applyPersisted(event: HeadEvent): void {
    switch (event.type) {
      case EventTypes.SESSION_CRASHED:
      case EventTypes.TURN_STARTED:
        this.applyType(event.type, event.runId, {})
        break
      case EventTypes.SESSION_TEAM_CHANGED: {
        const team = (event.payload as { team?: SessionTeamBinding }).team
        this.applyType(event.type, event.runId, team === undefined ? {} : { team })
        break
      }
      case EventTypes.RUN_CREATED:
        this.applyType(event.type, event.runId, {
          ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
        })
        break
      case EventTypes.RUN_STATE_CHANGED:
        this.applyType(event.type, event.runId, {
          to: (event.payload as { to: RunState }).to,
        })
        break
      case EventTypes.RUN_DISPOSED:
        this.applyType(event.type, event.runId, {})
        break
      case EventTypes.PLAN_PROPOSED:
      case EventTypes.PLAN_APPROVED:
      case EventTypes.PLAN_REJECTED: {
        const planId = (event.payload as { planId?: string }).planId
        this.applyType(event.type, event.runId, planId === undefined ? {} : { planId })
        break
      }
    }
  }

  applyBatchRow(row: SessionListHeadEvent): void {
    if (row.type === EventTypes.SESSION_TEAM_CHANGED) {
      this.team = row.team
      return
    }
    this.applyType(row.type, row.runId, {
      ...(row.parentRunId === undefined ? {} : { parentRunId: row.parentRunId }),
      ...(row.to === undefined ? {} : { to: row.to }),
      ...(row.planId === undefined ? {} : { planId: row.planId }),
    })
  }

  finish(archived: boolean): SessionListHead {
    const rootState = [...this.runOrder]
      .reverse()
      .map((id) => this.runs.get(id)!)
      .find((run) => run.parentRunId === undefined)?.state
    return {
      archived,
      crash: this.crash,
      rootState,
      team: this.team,
      planPending: this.pendingPlanId !== undefined,
    }
  }
}

function sessionListHeadFromEvents(
  headEvents: readonly HeadEvent[],
  archived: boolean,
): SessionListHead {
  if (headEvents.length === 0) return emptySessionListHead(archived)
  const acc = new SessionHeadAccumulator()
  for (const event of headEvents) acc.applyPersisted(event)
  return acc.finish(archived)
}

function sessionListHeadsFromBatchRows(
  rows: readonly SessionListHeadEvent[],
  sessions: readonly { readonly sessionId: string; readonly archived: boolean }[],
): ReadonlyMap<string, SessionListHead> {
  const archivedById = new Map(sessions.map((session) => [session.sessionId, session.archived]))
  const heads = new Map<string, SessionListHead>()
  let current: SessionHeadAccumulator | undefined
  let currentId: string | undefined

  const flush = (sessionId: string) => {
    const archived = archivedById.get(sessionId) ?? false
    heads.set(sessionId, current?.finish(archived) ?? emptySessionListHead(archived))
    current = undefined
    currentId = undefined
  }

  for (const row of rows) {
    if (currentId !== undefined && row.sessionId !== currentId) flush(currentId)
    if (currentId !== row.sessionId) {
      current = new SessionHeadAccumulator()
      currentId = row.sessionId
    }
    current!.applyBatchRow(row)
  }
  if (currentId !== undefined) flush(currentId)

  return new Map(
    sessions.map((session) => [
      session.sessionId,
      heads.get(session.sessionId) ?? emptySessionListHead(session.archived),
    ]),
  )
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
  if (events.readSessionListHeads !== undefined) {
    try {
      return sessionListHeadsFromBatchRows(events.readSessionListHeads(sessionIds, types), sessions)
    } catch {
      // 批量查询失败（例如旧库意外损坏）时退回逐会话读取，不能让整个列表打不开。
      bySession.clear()
    }
  }
  if (events.readTypesForSessions !== undefined) {
    for (const event of events.readTypesForSessions(sessionIds, types)) {
      add(event.sessionId, event)
    }
  } else {
    for (const session of sessions) {
      bySession.set(session.sessionId, events.readTypes(session.sessionId, types))
    }
  }
  return new Map(
    sessions.map((session) => [
      session.sessionId,
      sessionListHeadFromEvents(bySession.get(session.sessionId) ?? [], session.archived),
    ]),
  )
}
