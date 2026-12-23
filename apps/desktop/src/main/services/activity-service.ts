/**
 * 活动中心聚合（M4-06，管理界面 §9，ADR-0032）。
 *
 * - 审批来自审批服务的全局索引；运行与最近完成从事件日志按需投影，不维护第二份事件日志。
 * - `activity.list` 返回当前快照；`activity.resolve` 按 approvalId 路由到审批服务。
 * - 订阅只用于“有变化”的推送与通知；快照始终在读取时重新计算，避免与事件日志漂移。
 */
import { projectRunTree, redact } from '@cairn/core'
import {
  isAgentDraftRef,
  RpcError,
  type ActivityApproval,
  type ActivityCompleted,
  type ActivityCompletedStatus,
  type ActivityDecision,
  type ActivityListResult,
  type ActivityRunning,
  type EventEnvelope,
  EventTypes,
  RunStates,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { ApprovalService } from './approval-service.js'
import type { SessionEventService } from './event-service.js'

export const ACTIVITY_COMPLETED_LIMIT = 20
/** 运行中状态变化很密集：合并推送，避免界面与 `activity.list` 被事件风暴拖死。 */
export const ACTIVITY_RUN_COALESCE_MS = 750
const SUMMARY_MAX_CHARS = 120

export interface ActivityChange {
  readonly reason: 'approvals' | 'completed' | 'runs'
  readonly sessionId?: string
  /** 本次新出现的审批；清空或取消时为空。 */
  readonly approvals: readonly ActivityApproval[]
  /** 本次新完成的轮次；只有完成事件会带上。 */
  readonly completed: readonly ActivityCompleted[]
}

export interface ActivityServiceOptions {
  readonly storage: Pick<Storage, 'sessions'>
  readonly events: Pick<SessionEventService, 'readAfter' | 'subscribe'>
  /** 会话当前的最大事件序号；提供时按序号缓存单会话投影，避免每次 list 全量重放。 */
  readonly lastSeq?: (sessionId: string) => number
  readonly approvals: Pick<ApprovalService, 'list' | 'resolve' | 'subscribe'>
  readonly now?: () => number
  readonly homeDirs?: readonly string[]
  readonly secrets?: () => readonly string[]
  readonly onError?: (error: unknown) => void
}

export interface ResolveActivityParams {
  readonly approvalId: string
  readonly decision: ActivityDecision
  readonly feedback?: string | undefined
}

export interface ActivityService {
  list(): ActivityListResult
  resolve(params: ResolveActivityParams): Record<string, never>
  subscribe(listener: (change: ActivityChange) => void): () => void
  close(): void
}

interface RunInfo {
  readonly agent: ActivityCompleted['agent']
  readonly parentRunId?: string
}

function cleanText(
  value: string,
  options: ActivityServiceOptions,
  max = SUMMARY_MAX_CHARS,
): string {
  const redacted = redact(value, {
    homeDirs: options.homeDirs ?? [],
    secrets: options.secrets?.() ?? [],
  })
  return redacted.replace(/\s+/g, ' ').trim().slice(0, max)
}

function eventText(event: EventEnvelope<'message.user'>): string {
  return event.payload.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join(' ')
}

function approvalOf(
  entry: ReturnType<ApprovalService['list']>[number],
  title: string,
  options: ActivityServiceOptions,
): ActivityApproval | undefined {
  const request = entry.request
  if (isAgentDraftRef(request.agent)) return undefined
  const summary =
    request.preview?.summary ??
    request.targets.command ??
    request.targets.paths?.join(', ') ??
    request.tool.name
  return {
    approvalId: request.approvalId,
    sessionId: entry.sessionId,
    sessionTitle: title,
    runId: request.runId,
    ...(request.parentRunId ? { parentRunId: request.parentRunId } : {}),
    agent: request.agent,
    toolName: request.tool.name,
    toolCategory: request.tool.category,
    toolTrust: request.tool.trust,
    kind: request.kind,
    summary: cleanText(summary, options, 160),
    reasonCode: request.reasonCode,
    matchedRuleIds: [...request.matchedRuleIds],
    requestedAt: entry.requestedAt,
  }
}

export function createActivityService(options: ActivityServiceOptions): ActivityService {
  const listeners = new Set<(change: ActivityChange) => void>()
  const emit = (change: ActivityChange): void => {
    for (const listener of [...listeners]) {
      try {
        listener(change)
      } catch (error) {
        options.onError?.(error)
      }
    }
  }

  const sessions = () => options.storage.sessions.list()
  const sessionMap = () =>
    new Map(
      options.storage.sessions
        .list({ includeTrial: true })
        .map((session) => [session.sessionId, session]),
    )

  const currentApprovals = (): ActivityApproval[] => {
    const sessionById = sessionMap()
    return options.approvals.list().flatMap((entry) => {
      if (sessionById.get(entry.sessionId)?.kind === 'trial') return []
      const approval = approvalOf(entry, sessionById.get(entry.sessionId)?.title ?? '', options)
      return approval ? [approval] : []
    })
  }

  let knownApprovals = new Set(currentApprovals().map((item) => item.approvalId))
  const unsubscribeApprovals = options.approvals.subscribe(() => {
    const current = currentApprovals()
    const known = knownApprovals
    const added = current.filter((item) => !known.has(item.approvalId))
    knownApprovals = new Set(current.map((item) => item.approvalId))
    emit({
      reason: 'approvals',
      approvals: added,
      completed: [],
      ...(added.length > 0 ? { sessionId: added[0]!.sessionId } : {}),
    })
  })

  /** 单会话的事件投影结果（不含审批，审批另取）。 */
  type SessionScan = { running?: ActivityRunning; completed: ActivityCompleted[] }
  const scanCache = new Map<string, { seq: number; title: string; result: SessionScan }>()

  const scanSessionUncached = (sessionId: string, title: string): SessionScan => {
    const events = options.events.readAfter(sessionId, 0)
    if (events.length === 0) return { completed: [] }
    if (events.some((event) => event.type === EventTypes.SESSION_ARCHIVED)) return { completed: [] }
    const crashed = events.some((event) => event.type === EventTypes.SESSION_CRASHED)

    const runInfo = new Map<string, RunInfo>()
    const turnLimit = new Set<string>()
    const turnText = new Map<string, string>()
    /** 父运行每一轮最近一个子运行产生的改动集：`runId:turnId` → changeSetId。 */
    const turnChangeSets = new Map<string, string>()
    /** 父运行最近一个子运行的改动集；没有 turnId 时回退到它。 */
    const runChangeSets = new Map<string, string>()
    const terminal = new Map<string, ActivityCompleted>()
    let lastText = ''

    for (const event of events) {
      switch (event.type) {
        case EventTypes.RUN_CREATED:
          if (!isAgentDraftRef(event.payload.agent)) {
            runInfo.set(event.runId, {
              agent: event.payload.agent,
              ...(event.parentRunId ? { parentRunId: event.parentRunId } : {}),
            })
          }
          break
        case EventTypes.MESSAGE_USER: {
          lastText = cleanText(eventText(event), options)
          if (event.turnId) turnText.set(event.turnId, lastText)
          break
        }
        case EventTypes.TURN_LIMIT_REACHED:
          if (event.turnId) turnLimit.add(event.turnId)
          break
        case EventTypes.RUN_CHILD_COMPLETED:
          if (event.payload.changeSetId !== undefined) {
            turnChangeSets.set(`${event.runId}:${event.turnId ?? ''}`, event.payload.changeSetId)
            runChangeSets.set(event.runId, event.payload.changeSetId)
          }
          break
        case EventTypes.TURN_COMPLETED:
        case EventTypes.TURN_ABORTED:
        case EventTypes.TURN_FAILED: {
          const info = runInfo.get(event.runId)
          if (!info || info.parentRunId !== undefined) break
          const status: ActivityCompletedStatus =
            event.type === EventTypes.TURN_COMPLETED
              ? 'completed'
              : event.type === EventTypes.TURN_ABORTED
                ? 'aborted'
                : event.turnId && turnLimit.has(event.turnId)
                  ? 'limit_reached'
                  : 'failed'
          const key = `${event.runId}:${event.turnId ?? ''}`
          const changeSetId =
            turnChangeSets.get(key) ??
            (event.turnId === undefined ? runChangeSets.get(event.runId) : undefined)
          terminal.set(key, {
            sessionId,
            sessionTitle: title,
            runId: event.runId,
            ...(event.turnId ? { turnId: event.turnId } : {}),
            agent: info.agent,
            status,
            summary: (event.turnId ? turnText.get(event.turnId) : undefined) ?? lastText,
            completedAt: event.ts,
            ...(changeSetId === undefined ? {} : { changeSetId }),
          })
          break
        }
        default:
          break
      }
    }

    const tree = projectRunTree({ sessionId, events, generatedAt: options.now?.() ?? Date.now() })
    const root = tree.runs.findLast((run) => run.parentRunId === undefined)
    let running: ActivityRunning | undefined
    if (
      !crashed &&
      root &&
      !isAgentDraftRef(root.agent) &&
      (root.state === 'thinking' ||
        root.state === 'tooling' ||
        root.state === RunStates.AWAITING_CHILDREN ||
        root.state === 'aborting')
    ) {
      const turn = root.turns.at(-1)
      const step = turn?.steps.at(-1)
      const tool = step?.toolCalls.findLast(
        (call) => call.status === 'requested' || call.status === 'running',
      )
      running = {
        sessionId,
        sessionTitle: title,
        runId: root.runId,
        agent: root.agent,
        mode: root.mode,
        state: root.state,
        summary: lastText,
        ...(tool ? { step: tool.name } : step ? { step: step.stepId } : {}),
        startedAt: root.createdAt,
        updatedAt: root.updatedAt,
      }
    }

    return { ...(running ? { running } : {}), completed: [...terminal.values()] }
  }

  /**
   * 按 `lastSeq` 缓存单会话投影：没有新事件时直接复用，避免首屏与每次 `activity.changed`
   * 都把全部会话的事件日志重放一遍。序号在扫描前读取，只会多扫一次，不会返回过期结果。
   */
  const scanSession = (sessionId: string, title: string): SessionScan => {
    const lastSeq = options.lastSeq
    if (lastSeq === undefined) return scanSessionUncached(sessionId, title)
    const seq = lastSeq(sessionId)
    const cached = scanCache.get(sessionId)
    if (cached !== undefined && cached.seq === seq && cached.title === title) return cached.result
    const result = scanSessionUncached(sessionId, title)
    scanCache.set(sessionId, { seq, title, result })
    return result
  }

  const snapshot = (): ActivityListResult => {
    const approvals = currentApprovals()
    const running: ActivityRunning[] = []
    const completed: ActivityCompleted[] = []
    const live = new Set<string>()
    for (const session of sessions()) {
      live.add(session.sessionId)
      try {
        const result = scanSession(session.sessionId, session.title)
        if (result.running) running.push(result.running)
        completed.push(...result.completed)
      } catch (error) {
        options.onError?.(error)
      }
    }
    // 归档/删除的会话不再保留缓存。
    for (const sessionId of scanCache.keys()) {
      if (!live.has(sessionId)) scanCache.delete(sessionId)
    }
    running.sort((a, b) => b.updatedAt - a.updatedAt)
    completed.sort((a, b) => b.completedAt - a.completedAt)
    const recent = completed.slice(0, ACTIVITY_COMPLETED_LIMIT)
    return {
      approvals,
      running,
      completed: recent,
      counts: { approvals: approvals.length, running: running.length },
    }
  }

  const runAffecting: ReadonlySet<string> = new Set([
    EventTypes.RUN_STATE_CHANGED,
    EventTypes.SESSION_ARCHIVED,
    EventTypes.SESSION_CRASHED,
    EventTypes.SESSION_RENAMED,
    EventTypes.MESSAGE_USER,
    // 计划待批准 / 已批准 / 已取消会影响会话列表的「待执行」标记。
    EventTypes.PLAN_PROPOSED,
    EventTypes.PLAN_APPROVED,
    EventTypes.PLAN_REJECTED,
  ])
  const terminalEvents: ReadonlySet<string> = new Set([
    EventTypes.TURN_COMPLETED,
    EventTypes.TURN_ABORTED,
    EventTypes.TURN_FAILED,
  ])
  const runCoalesceMs = ACTIVITY_RUN_COALESCE_MS
  let runCoalesceTimer: ReturnType<typeof setTimeout> | undefined

  const cancelPendingRunChange = (): void => {
    clearTimeout(runCoalesceTimer)
    runCoalesceTimer = undefined
  }

  const scheduleRunChange = (sessionId: string): void => {
    clearTimeout(runCoalesceTimer)
    runCoalesceTimer = setTimeout(() => {
      runCoalesceTimer = undefined
      emit({
        reason: 'runs',
        sessionId,
        approvals: [],
        completed: [],
      })
    }, runCoalesceMs)
  }

  const unsubscribeEvents = options.events.subscribe((sessionId, batch) => {
    const completed: ActivityCompleted[] = []
    let runs = false
    let terminal = false
    let crashed = false
    for (const event of batch) {
      if (runAffecting.has(event.type)) runs = true
      if (event.type === EventTypes.SESSION_CRASHED) crashed = true
      if (terminalEvents.has(event.type)) terminal = true
    }
    if (terminal) {
      cancelPendingRunChange()
      const session = options.storage.sessions.get(sessionId)
      if (session) {
        try {
          completed.push(...scanSession(sessionId, session.title).completed)
        } catch (error) {
          options.onError?.(error)
        }
      }
    }
    if (completed.length > 0) {
      emit({
        reason: 'completed',
        sessionId,
        approvals: [],
        completed,
      })
      return
    }
    if (crashed) {
      cancelPendingRunChange()
      emit({
        reason: 'runs',
        sessionId,
        approvals: [],
        completed: [],
      })
      return
    }
    if (runs) scheduleRunChange(sessionId)
  })

  return {
    list: snapshot,

    resolve({ approvalId, decision, feedback }) {
      const entry = options.approvals.list().find((item) => item.request.approvalId === approvalId)
      if (!entry) throw new RpcError('approval.not_found', { approvalId })
      options.approvals.resolve({
        sessionId: entry.sessionId,
        approvalId,
        decision,
        ...(feedback ? { feedback } : {}),
      })
      return {}
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    close() {
      cancelPendingRunChange()
      unsubscribeApprovals()
      unsubscribeEvents()
      listeners.clear()
    },
  }
}
