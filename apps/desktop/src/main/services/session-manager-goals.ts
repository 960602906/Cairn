/**
 * 会话目标（ADR-0047）：设置的校验、自动续轮入口与暂停 / 恢复 / 清除。
 *
 * 从这个模块拆出，避免会话管理器继续膨胀；共享状态由调用方通过 `SessionGoalContext` 注入。
 */
import {
  buildGoalContinuation,
  goalUsage as goalUsageOf,
  isActiveRunState,
  openGoal,
  proposedPlan,
  rootRun,
  type GoalView,
  type SessionView,
} from '@cairn/core'
import {
  RpcError,
  type ContentPart,
  type TokenUsage,
  type UnsequencedEvent,
  EventTypes,
} from '@cairn/protocol'
import type { SessionRecord, Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'
import type { SessionCommands } from './renderer-gateway-session-commands.js'
import { SessionErrorCode } from './session-manager-types.js'

type EventHeader = Omit<UnsequencedEvent, 'type' | 'payload'>

export interface SessionGoalContext {
  readonly storage: Pick<Storage, 'sessions'>
  readonly events: Pick<SessionEventService, 'publish'>
  readonly isLocked?: (sessionId: string) => boolean
  isClosed(): boolean
  now(): number
  createId(): string
  onError(error: unknown): void
  requireSession(sessionId: string): SessionRecord
  getView(sessionId: string): SessionView
  sessionBusy(sessionId: string): boolean
  header(sessionId: string, runId: string): EventHeader
  withGoalLock<T>(sessionId: string, fn: () => T | Promise<T>): Promise<T>
  runPrompt(
    params: { readonly sessionId: string; readonly content: readonly ContentPart[] },
    flags?: { readonly goalId?: string },
  ): { messageId: string } | undefined
}

export interface SessionGoals {
  requireGoalCapable(sessionId: string): SessionRecord
  pauseActiveGoal(sessionId: string, reason: 'user' | 'turn_failed', detail?: string): boolean
  promptGoal(
    sessionId: string,
    input: { readonly text: string; readonly goalId: string },
  ): { messageId: string } | undefined
  canAutoContinue(sessionId: string): boolean
  goalView(sessionId: string): GoalView | undefined
  goalTokenUsage(sessionId: string): TokenUsage
  setGoal(
    params: Parameters<SessionCommands['setGoal']>[0],
  ): Promise<{ goalId: string; messageId: string }>
  pauseGoal(params: { readonly sessionId: string }): Promise<Record<string, never>>
  resumeGoal(params: { readonly sessionId: string }): Promise<{ messageId?: string }>
  clearGoal(params: { readonly sessionId: string }): Promise<Record<string, never>>
  updateGoalCondition(params: {
    readonly sessionId: string
    readonly condition: string
  }): Promise<Record<string, never>>
  /** 每会话一条串行队列：目标命令、事件处理与判定结果落库共用。 */
  withGoalLock<T>(sessionId: string, fn: () => T | Promise<T>): Promise<T>
}

export function createSessionGoals(ctx: SessionGoalContext): SessionGoals {
  const {
    storage,
    events,
    isLocked,
    isClosed,
    now,
    createId,
    onError,
    requireSession,
    getView,
    sessionBusy,
    header,
    withGoalLock,
    runPrompt,
  } = ctx

  /**
   * 目标只对普通会话开放（ADR-0047）：历史自动修复等非普通会话没有 `/goal` 入口；
   * 已归档的会话要先取消归档。
   */
  function requireGoalCapable(sessionId: string): SessionRecord {
    const record = requireSession(sessionId)
    if (record.kind !== 'normal' || record.archived) {
      throw new RpcError(SessionErrorCode.GoalUnavailable, { sessionId })
    }
    return record
  }

  const elapsedMs = (goal: GoalView): number =>
    goal.activeMs +
    (goal.status === 'active' && goal.activeSince !== undefined
      ? Math.max(0, now() - goal.activeSince)
      : 0)

  const goalTokens = (view: SessionView, goal: GoalView): number => {
    const usage = goalUsageOf(view, goal)
    return usage.inputTokens + usage.outputTokens
  }

  /** 暂停仍活动的目标；已暂停 / 已结束的不重复写（幂等）。 */
  function pauseActiveGoal(
    sessionId: string,
    reason: 'user' | 'turn_failed',
    detail?: string,
  ): boolean {
    const goal = openGoal(getView(sessionId))
    if (goal?.status !== 'active') return false
    events.publish([
      {
        ...header(sessionId, sessionId),
        type: EventTypes.GOAL_PAUSED,
        payload: { goalId: goal.goalId, reason, ...(detail !== undefined ? { detail } : {}) },
      },
    ])
    return true
  }

  /**
   * 自动续轮的内部入口（ADR-0047）。会话忙、目标已不是 active 时返回 undefined；
   * 绝不 steer：只在空闲时排队一轮。调用方负责在自己那一段同步代码里先确认条件。
   */
  function promptGoal(
    sessionId: string,
    input: { readonly text: string; readonly goalId: string },
  ): { messageId: string } | undefined {
    if (isClosed()) return undefined
    const record = storage.sessions.get(sessionId)
    if (!record || record.archived) return undefined
    if (isLocked?.(sessionId) || sessionBusy(sessionId)) return undefined
    const goal = openGoal(getView(sessionId))
    if (!goal || goal.status !== 'active' || goal.goalId !== input.goalId) return undefined
    try {
      return runPrompt(
        { sessionId, content: [{ type: 'text', text: input.text }] },
        { goalId: input.goalId },
      )
    } catch (error) {
      onError(error)
      return undefined
    }
  }

  function canAutoContinue(sessionId: string): boolean {
    if (isClosed()) return false
    const record = storage.sessions.get(sessionId)
    if (!record || record.archived) return false
    if (isLocked?.(sessionId) || sessionBusy(sessionId)) return false
    const view = getView(sessionId)
    const goal = openGoal(view)
    if (!goal || goal.status !== 'active') return false
    const root = rootRun(view)
    return root === undefined || !isActiveRunState(root.state)
  }

  function goalView(sessionId: string): GoalView | undefined {
    const view = getView(sessionId)
    return view.latestGoalId === undefined ? undefined : view.goals[view.latestGoalId]
  }

  function goalTokenUsage(sessionId: string): TokenUsage {
    const view = getView(sessionId)
    const goal = view.latestGoalId === undefined ? undefined : view.goals[view.latestGoalId]
    return goal === undefined ? { inputTokens: 0, outputTokens: 0 } : goalUsageOf(view, goal)
  }

  async function setGoal(
    params: Parameters<SessionCommands['setGoal']>[0],
  ): Promise<{ goalId: string; messageId: string }> {
    const { sessionId, condition } = params
    // 第一轮消息优先用用户原文（目标模式入口）；省略时退回条件（兼容旧调用）。
    // `content` 可以带附件；没给时退化成纯文本。
    const prompt = (params.prompt ?? condition).trim()
    const content = params.content ?? [{ type: 'text' as const, text: prompt }]
    return withGoalLock(sessionId, () => {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireGoalCapable(sessionId)
      if (sessionBusy(sessionId) || isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      const view = getView(sessionId)
      if (openGoal(view) !== undefined) {
        throw new RpcError(SessionErrorCode.GoalExists, { sessionId })
      }
      if (proposedPlan(view) !== undefined) {
        throw new RpcError(SessionErrorCode.GoalPlanPending, { sessionId })
      }
      const goalId = createId()
      // 检查与开始第一轮之间不放 await：goal.created 一定先于 turn.started 落库。
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_CREATED,
          payload: { goalId, condition },
        },
      ])
      try {
        const started = runPrompt({
          sessionId,
          content,
        })
        if (started === undefined) throw new RpcError(SessionErrorCode.Busy, { sessionId })
        return { goalId, messageId: started.messageId }
      } catch (error) {
        pauseActiveGoal(sessionId, 'turn_failed', 'start_failed')
        throw error
      }
    })
  }

  async function pauseGoal(params: { readonly sessionId: string }): Promise<Record<string, never>> {
    const { sessionId } = params
    return withGoalLock(sessionId, () => {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireGoalCapable(sessionId)
      const goal = openGoal(getView(sessionId))
      if (goal === undefined) throw new RpcError(SessionErrorCode.GoalNotFound, { sessionId })
      // 已经暂停时无操作；暂停不中止正在跑的一轮。
      if (goal.status === 'active') pauseActiveGoal(sessionId, 'user')
      return {}
    })
  }

  async function resumeGoal(params: {
    readonly sessionId: string
  }): Promise<{ messageId?: string }> {
    const { sessionId } = params
    const outcome = await withGoalLock(sessionId, () => {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireGoalCapable(sessionId)
      const view = getView(sessionId)
      const goal = openGoal(view)
      if (goal === undefined) throw new RpcError(SessionErrorCode.GoalNotFound, { sessionId })
      if (goal.status === 'active') return { kind: 'noop' as const }
      if (proposedPlan(view) !== undefined) {
        throw new RpcError(SessionErrorCode.GoalPlanPending, { sessionId })
      }
      if (sessionBusy(sessionId) || isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_RESUMED,
          payload: { goalId: goal.goalId },
        },
      ])
      const started = promptGoal(sessionId, {
        goalId: goal.goalId,
        text: buildGoalContinuation({
          condition: goal.condition,
          turn: goal.turnIds.length + 1,
          resumed: true,
        }),
      })
      if (started === undefined) {
        pauseActiveGoal(sessionId, 'turn_failed', 'start_failed')
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      return { kind: 'started' as const, messageId: started.messageId }
    })
    return outcome.kind === 'started' ? { messageId: outcome.messageId } : {}
  }

  async function clearGoal(params: { readonly sessionId: string }): Promise<Record<string, never>> {
    const { sessionId } = params
    return withGoalLock(sessionId, () => {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireGoalCapable(sessionId)
      const view = getView(sessionId)
      const goal = openGoal(view)
      if (goal === undefined) {
        // 会话从未有过目标才报 not_found；对已结束的目标幂等成功。
        if (view.latestGoalId === undefined) {
          throw new RpcError(SessionErrorCode.GoalNotFound, { sessionId })
        }
        return {}
      }
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_ENDED,
          payload: {
            goalId: goal.goalId,
            reason: 'user',
            turns: goal.turnIds.length,
            durationMs: elapsedMs(goal),
            tokens: goalTokens(view, goal),
          },
        },
      ])
      return {}
    })
  }

  async function updateGoalCondition(params: {
    readonly sessionId: string
    readonly condition: string
  }): Promise<Record<string, never>> {
    const { sessionId, condition } = params
    return withGoalLock(sessionId, () => {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      requireGoalCapable(sessionId)
      const goal = openGoal(getView(sessionId))
      if (goal === undefined) throw new RpcError(SessionErrorCode.GoalNotFound, { sessionId })
      if (goal.condition === condition) return {}
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_CONDITION_UPDATED,
          payload: { goalId: goal.goalId, condition },
        },
      ])
      return {}
    })
  }

  return {
    requireGoalCapable,
    pauseActiveGoal,
    promptGoal,
    canAutoContinue,
    goalView,
    goalTokenUsage,
    setGoal,
    pauseGoal,
    resumeGoal,
    clearGoal,
    updateGoalCondition,
    withGoalLock,
  }
}
