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
  list: readonly PersistedEvent[],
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
        if (run && canTransition(run.state, event.payload.to)) run.state = event.payload.to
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

export function readSessionListHead(
  events: Pick<SessionEventService, 'readTypes'>,
  sessionId: string,
  archived: boolean,
): SessionListHead {
  let crash = false
  let team: SessionTeamBinding | undefined
  const headEvents = events.readTypes(sessionId, [...SESSION_LIST_HEAD_EVENT_TYPES])
  for (const event of headEvents) {
    switch (event.type) {
      case 'session.crashed':
        crash = true
        break
      case 'turn.started':
        crash = false
        break
      case 'session.team.changed':
        team = event.payload.team
        break
    }
  }
  const rootState = extractRunStates(headEvents).findLast(
    (run) => run.parentRunId === undefined,
  )?.state
  return { archived, crash, rootState, team }
}
