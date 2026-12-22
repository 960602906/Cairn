/**
 * 会话分支（Session Fork）原子编排服务（M15-05）。
 *
 * 在单个 SQLite 事务中截取原会话 `seq <= upToSeq` 的持久化事件并净化瞬时运行态事件，
 * 复制该分叉点之前的 `scope: 'session'` 记忆快照，可选基于最近检查点提交派生独立 Worktree，
 * 写入 `session.forked` 审计事件并预热 `session_view_snapshots` 缓存。
 */
import { randomUUID } from 'node:crypto'
import { createSessionView, reduceSessionEvents, SESSION_VIEW_VERSION } from '@cairn/core'
import {
  EVENT_SCHEMA_VERSION,
  EventTypes,
  RpcError,
  type PersistedEvent,
  type SessionForkLineage,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'

/** 不应迁移到新分叉会话的瞬时运行态事件（确保新会话起始状态严格为 idle）。 */
const TRANSIENT_FORK_EVENT_TYPES = new Set<string>([
  EventTypes.APPROVAL_REQUESTED,
  EventTypes.APPROVAL_RESOLVED,
  EventTypes.RUN_STATE_CHANGED,
  EventTypes.TURN_ABORTED,
  EventTypes.SESSION_ARCHIVED,
  EventTypes.SESSION_UNARCHIVED,
  EventTypes.SESSION_CRASHED,
])

export interface SessionForkServiceOptions {
  readonly storage: Pick<Storage, 'sessions' | 'events' | 'memories' | 'transaction'> &
    Partial<Pick<Storage, 'sessionViewSnapshots'>>
  readonly createIsolatedWorkspace?: (input: {
    readonly sessionId: string
    readonly projectId: string
    readonly projectPath: string
    readonly baseCommit?: string | undefined
  }) => Promise<{ readonly workspacePath: string }>
  readonly newId?: () => string
  readonly now?: () => number
}

export interface ForkSessionInput {
  readonly sessionId: string
  readonly upToSeq: number
  readonly createWorktree?: boolean | undefined
  readonly title?: string | undefined
}

export interface ForkSessionResult {
  readonly sessionId: string
  readonly title: string
  readonly worktree: boolean
  readonly forkedFrom: SessionForkLineage
}

export interface SessionForkService {
  fork(input: ForkSessionInput): Promise<ForkSessionResult>
}

/** 净化并重写前缀事件：剔除瞬时运行态事件，重写 sessionId 与连续 seq。 */
export function sanitizeForkEvents(
  sourceEvents: readonly PersistedEvent[],
  newSessionId: string,
  newWorkspacePath: string,
  newTitle: string,
): {
  readonly events: PersistedEvent[]
  readonly lastTurnId?: string
  readonly baseCommit?: string
  readonly cutoffTs: number
} {
  const result: PersistedEvent[] = []
  let lastTurnId: string | undefined
  let baseCommit: string | undefined
  let cutoffTs = 0
  let seq = 0

  for (const event of sourceEvents) {
    cutoffTs = Math.max(cutoffTs, event.ts)
    if (event.turnId !== undefined) lastTurnId = event.turnId
    if (event.type === EventTypes.CHECKPOINT_CREATED) {
      const payload = event.payload as { commit?: unknown; checkpointId?: unknown }
      const commit =
        typeof payload.commit === 'string' && payload.commit.length > 0
          ? payload.commit
          : typeof payload.checkpointId === 'string' && payload.checkpointId.length > 0
            ? payload.checkpointId
            : undefined
      if (commit !== undefined) baseCommit = commit
    }
    if (TRANSIENT_FORK_EVENT_TYPES.has(event.type)) continue
    seq += 1
    if (event.type === EventTypes.SESSION_CREATED) {
      const payload = event.payload as {
        projectId: string
        projectPath: string
        workspacePath: string
        title: string
        model?: unknown
      }
      result.push({
        ...event,
        sessionId: newSessionId,
        seq,
        payload: {
          ...payload,
          workspacePath: newWorkspacePath,
          title: newTitle,
        },
      } as PersistedEvent)
      continue
    }
    result.push({
      ...event,
      sessionId: newSessionId,
      seq,
    } as PersistedEvent)
  }

  return {
    events: result,
    ...(lastTurnId === undefined ? {} : { lastTurnId }),
    ...(baseCommit === undefined ? {} : { baseCommit }),
    cutoffTs,
  }
}

export function createSessionForkService(options: SessionForkServiceOptions): SessionForkService {
  const newId = options.newId ?? (() => randomUUID())
  const now = options.now ?? (() => Date.now())

  return {
    async fork(input) {
      const source = options.storage.sessions.get(input.sessionId)
      if (!source) {
        throw new RpcError('session.not_found', { sessionId: input.sessionId })
      }
      const allEvents = options.storage.events.readAfter(input.sessionId, 0)
      const prefix = allEvents.filter((event) => event.seq <= input.upToSeq)
      if (prefix.length === 0) {
        throw new RpcError('rpc.invalid_params', {
          reason: 'no_events_at_seq',
          upToSeq: input.upToSeq,
        })
      }

      const newSessionId = newId()
      const finalTitle = input.title?.trim() || `${source.title || 'Session'} (Fork)`

      // 先扫描一次前缀以确定 baseCommit（用于 Worktree 检出）
      const probe = sanitizeForkEvents(prefix, newSessionId, source.workspacePath, finalTitle)

      let workspacePath = source.projectPath
      let isWorktree = false
      if (input.createWorktree === true) {
        if (!options.createIsolatedWorkspace) {
          throw new RpcError('workspace.failed', { reason: 'worktree_unavailable' })
        }
        const created = await options.createIsolatedWorkspace({
          sessionId: newSessionId,
          projectId: source.projectId,
          projectPath: source.projectPath,
          ...(probe.baseCommit === undefined ? {} : { baseCommit: probe.baseCommit }),
        })
        workspacePath = created.workspacePath
        isWorktree = workspacePath !== source.projectPath
      }

      const sanitized = sanitizeForkEvents(prefix, newSessionId, workspacePath, finalTitle)
      const forkTs = now()
      const forkSeq = sanitized.events.length + 1
      const forkEvent: PersistedEvent = {
        v: EVENT_SCHEMA_VERSION,
        sessionId: newSessionId,
        runId: sanitized.events[0]?.runId ?? newSessionId,
        ts: forkTs,
        seq: forkSeq,
        type: EventTypes.SESSION_FORKED,
        payload: {
          sourceSessionId: source.sessionId,
          upToSeq: input.upToSeq,
          ...(sanitized.lastTurnId === undefined ? {} : { turnId: sanitized.lastTurnId }),
          worktree: isWorktree,
          ...(sanitized.baseCommit === undefined ? {} : { baseCommit: sanitized.baseCommit }),
        },
      }
      const eventsToWrite: PersistedEvent[] = [...sanitized.events, forkEvent]

      // 预计算会话投影视图（同时验证重放零错误）
      const projectedView = reduceSessionEvents(createSessionView(newSessionId), eventsToWrite)

      options.storage.transaction(() => {
        options.storage.sessions.create({
          sessionId: newSessionId,
          projectId: source.projectId,
          workspacePath,
          title: finalTitle,
          ...(source.model === undefined ? {} : { model: source.model }),
          forkedFromSessionId: source.sessionId,
          forkedFromSeq: input.upToSeq,
          ...(sanitized.lastTurnId === undefined ? {} : { forkedFromTurnId: sanitized.lastTurnId }),
        })

        options.storage.events.append(eventsToWrite)

        // 复制截至分叉点的 session 级记忆快照，两会话此后独立演化
        const sessionMemories = options.storage.memories
          .list({ sessionId: source.sessionId })
          .filter(
            (m) =>
              m.scope === 'session' &&
              m.sessionId === source.sessionId &&
              m.status === 'active' &&
              m.createdAt <= (sanitized.cutoffTs || forkTs),
          )
        for (const mem of sessionMemories) {
          const created = options.storage.memories.create({
            memoryId: newId(),
            scope: 'session',
            sessionId: newSessionId,
            content: mem.content,
            source: mem.source,
            importance: mem.importance,
          })
          if (mem.pinned) {
            options.storage.memories.pin(created.memoryId, true)
          }
        }

        options.storage.sessionViewSnapshots?.save({
          sessionId: newSessionId,
          seq: forkSeq,
          version: SESSION_VIEW_VERSION,
          payload: JSON.stringify(projectedView),
        })
      })

      return {
        sessionId: newSessionId,
        title: finalTitle,
        worktree: isWorktree,
        forkedFrom: {
          sessionId: source.sessionId,
          title: source.title,
          seq: input.upToSeq,
          ...(sanitized.lastTurnId === undefined ? {} : { turnId: sanitized.lastTurnId }),
        },
      }
    },
  }
}
