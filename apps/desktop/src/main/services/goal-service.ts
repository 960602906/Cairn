/**
 * 目标服务（ADR-0047）：在主进程里驱动目标的自动续轮。
 *
 * - 监听持久事件，只在根运行的 `turn.completed` 后判定（子运行的完成不触发）；
 * - 判定是一次无工具的辅助补全，默认使用会话模型，设置 `goalJudgeModel` 后改用该模型；
 *   输入是 `buildGoalEvidence` 整理的有界证据包；
 * - 判定为 `not_met` 时由会话管理器自动发起下一轮；暂停与结束都写 `goal.*` 事件；
 * - 每个会话一把目标锁：目标命令、事件处理、启动扫描与判定结果落库共用；判定模型调用在锁外，
 *   因此用户暂停 / 清除 / 回退不会被最长 120 秒的判定挡住。
 *
 * 状态仍以事件投影为准：这里只保留判定槽、`evaluating` 标志与连续空转计数，重启后全部清空
 * （启动扫描会把仍在 `active` 的目标暂停）。
 */
import {
  buildGoalEvidence,
  buildGoalContinuation,
  buildGoalJudgeRetryPrompt,
  evaluateGoalOutput,
  GOAL_EVALUATOR_SYSTEM_PROMPT,
  GOAL_EVIDENCE_MAX_CHARS,
  GOAL_VERDICT_TOOL,
  type CredentialProvider,
  type GoalEvaluationOutcome,
  type GoalEvidenceResult,
  type GoalView,
  type ResolvedModel,
} from '@cairn/core'
import type {
  EventEnvelope,
  GoalEvidence,
  GoalPauseReason,
  HostModelConfig,
  ModelRef,
  PersistedEvent,
  Settings,
  TokenUsage,
  UnsequencedEvent,
} from '@cairn/protocol'
import type { CompleteMessage, CompleteResult } from '@cairn/runtime-pi'
import type { Storage } from '@cairn/storage'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import type { SessionEventService } from './event-service.js'
import type { SessionManager } from './session-manager.js'
import { EventTypes } from '@cairn/protocol'

export type { CompleteFn } from './auxiliary-model.js'

/** 每次判定补全的超时；无效输出重试一次，总预算 120 秒。 */
const JUDGE_ATTEMPT_TIMEOUT_MS = 60_000
const JUDGE_TOTAL_TIMEOUT_MS = 120_000
/** 判定输出很短；留出余量给思考型模型的推理。 */
const JUDGE_MAX_OUTPUT_TOKENS = 2_048
/** 连续多少个自动续轮没有可验证进展后暂停。 */
const STALLED_TURN_LIMIT = 3

export interface GoalSettings {
  get(): Settings
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export type GoalSessions = Pick<
  SessionManager,
  'promptGoal' | 'canAutoContinue' | 'goalView' | 'goalUsage' | 'withGoalLock'
>

export interface GoalServiceOptions {
  readonly events: Pick<SessionEventService, 'readAfter' | 'publish' | 'subscribe'>
  readonly storage: Pick<Storage, 'sessions'>
  readonly sessions: GoalSessions
  readonly settings: GoalSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  /** 测试用：替换判定补全（默认按需加载 `runtime-pi` 的 `complete`）。 */
  readonly complete?: CompleteFn
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
  readonly judgeAttemptTimeoutMs?: number
  readonly judgeTotalTimeoutMs?: number
}

export interface GoalService {
  /** 恢复中断的运行之后调用：订阅事件并暂停启动时仍 active 的目标。 */
  start(): Promise<void>
  /** 应用退出：停止监听、中止判定并清空待处理状态。 */
  stop(): void
  /** 会话被彻底删除：清空内存里的判定状态。 */
  forget(sessionId: string): void
}

interface PendingEvaluation {
  readonly turnId: string
  /** 触发判定的 `turn.completed` 的 seq。 */
  readonly seq: number
  /** 被判定轮次所属的根运行。 */
  readonly runId: string
}

interface SessionGoalState {
  evaluating: boolean
  pending: PendingEvaluation | undefined
  /** 连续自动续轮且没有可验证进展的次数；只存在内存里。 */
  stalledTurns: number
}

interface PreparedEvaluation {
  readonly goal: GoalView
  readonly goalId: string
  /** 判定开始时代际：目标的最后一条生命周期事件的 seq。 */
  readonly lifecycleSeq: number
  readonly turnId: string
  readonly seq: number
  readonly runId: string
  readonly model: ModelRef | undefined
  readonly evidence: GoalEvidenceResult
}

type JudgeOutcome =
  | {
      readonly kind: 'verdict'
      readonly verdict: 'met' | 'not_met' | 'impossible'
      readonly reason: string
      readonly evidence: readonly GoalEvidence[]
    }
  | { readonly kind: 'error'; readonly detail: string }

const lastLifecycleSeq = (goal: GoalView): number => goal.lifecycle.at(-1)?.seq ?? goal.seq

const elapsedMs = (goal: GoalView, at: number): number =>
  goal.activeMs +
  (goal.status === 'active' && goal.activeSince !== undefined
    ? Math.max(0, at - goal.activeSince)
    : 0)

function sessionModel(recorded: readonly PersistedEvent[]): ModelRef | undefined {
  for (let index = recorded.length - 1; index >= 0; index -= 1) {
    const event = recorded[index]
    if (event?.type === EventTypes.SESSION_MODEL_CHANGED) return event.payload.model
    if (event?.type === EventTypes.SESSION_CREATED && event.payload.model !== undefined) {
      return event.payload.model
    }
  }
  return undefined
}

export function createGoalService(options: GoalServiceOptions): GoalService {
  const { events, storage, sessions, settings, credentials } = options
  const now = options.now ?? Date.now
  const complete = options.complete ?? defaultComplete
  const attemptTimeoutMs = options.judgeAttemptTimeoutMs ?? JUDGE_ATTEMPT_TIMEOUT_MS
  const totalTimeoutMs = options.judgeTotalTimeoutMs ?? JUDGE_TOTAL_TIMEOUT_MS
  const states = new Map<string, SessionGoalState>()
  const abort = new AbortController()
  let stopped = false
  let unsubscribe: (() => void) | undefined

  const fail = (error: unknown) => {
    if (!stopped) options.onError?.(error)
  }

  const stateOf = (sessionId: string): SessionGoalState => {
    let state = states.get(sessionId)
    if (state === undefined) {
      state = { evaluating: false, pending: undefined, stalledTurns: 0 }
      states.set(sessionId, state)
    }
    return state
  }

  const header = (sessionId: string, ts = now()) => ({
    v: 1 as const,
    sessionId,
    runId: sessionId,
    ts,
  })

  const pauseIfActive = (sessionId: string, reason: GoalPauseReason, detail?: string): boolean => {
    const goal = sessions.goalView(sessionId)
    if (goal?.status !== 'active') {
      stateOf(sessionId).pending = undefined
      return false
    }
    events.publish([
      {
        ...header(sessionId),
        type: EventTypes.GOAL_PAUSED,
        payload: { goalId: goal.goalId, reason, ...(detail !== undefined ? { detail } : {}) },
      },
    ])
    return true
  }

  const endGoal = (
    sessionId: string,
    goal: GoalView,
    reason: 'met' | 'impossible',
    turnId: string,
  ): UnsequencedEvent => {
    const ts = now()
    return {
      ...header(sessionId, ts),
      turnId,
      type: EventTypes.GOAL_ENDED,
      payload: {
        goalId: goal.goalId,
        reason,
        turns: goal.turnIds.length,
        durationMs: elapsedMs(goal, ts),
        tokens: goalTokens(sessionId),
      },
    }
  }

  const goalTokens = (sessionId: string): number => {
    const usage = sessions.goalUsage(sessionId)
    return usage.inputTokens + usage.outputTokens
  }

  /**
   * 判定结果的代际校验：同一个目标、仍 active、生命周期未变、没有更新的根轮次、
   * 会话仍存在且未归档。任一不符就只保留用量，丢弃结果。
   */
  function stillCurrent(sessionId: string, prepared: PreparedEvaluation): boolean {
    if (stopped) return false
    const record = storage.sessions.get(sessionId)
    if (!record || record.archived) return false
    const goal = sessions.goalView(sessionId)
    if (goal === undefined || goal.goalId !== prepared.goalId) return false
    if (goal.status !== 'active' || lastLifecycleSeq(goal) !== prepared.lifecycleSeq) return false
    const later = events.readAfter(sessionId, prepared.seq)
    const newerTurn = later.some(
      (event) =>
        event.parentRunId === undefined &&
        (event.type === EventTypes.TURN_STARTED ||
          event.type === EventTypes.TURN_COMPLETED ||
          event.type === EventTypes.TURN_FAILED ||
          event.type === EventTypes.TURN_ABORTED ||
          event.type === EventTypes.TURN_LIMIT_REACHED),
    )
    return !newerTurn
  }

  function publishUsage(
    sessionId: string,
    prepared: PreparedEvaluation,
    model: ModelRef,
    usage: TokenUsage,
  ): void {
    if (stopped) return
    if (storage.sessions.get(sessionId) === undefined) return
    events.publish([
      {
        v: 1,
        sessionId,
        runId: prepared.runId,
        ts: now(),
        turnId: prepared.turnId,
        type: EventTypes.USAGE_REPORTED,
        payload: { model, usage, auxiliary: true },
      },
    ])
  }

  /** 一次补全：每次 60 秒超时，总预算 120 秒；`stop()` 会中止。 */
  async function attempt(
    resolved: ResolvedModel,
    messages: readonly CompleteMessage[],
    deadline: number,
  ): Promise<CompleteResult | 'timeout'> {
    const remaining = Math.min(attemptTimeoutMs, deadline - now())
    if (stopped || remaining <= 0) return 'timeout'
    const controller = new AbortController()
    const onStop = () => controller.abort()
    abort.signal.addEventListener('abort', onStop, { once: true })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, remaining)
    try {
      return await complete({
        model: resolved,
        systemPrompt: GOAL_EVALUATOR_SYSTEM_PROMPT,
        messages,
        tools: [GOAL_VERDICT_TOOL],
        toolChoice: 'auto',
        maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS,
        signal: controller.signal,
        retry: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
      })
    } catch (error) {
      if (timedOut || stopped) return 'timeout'
      throw error
    } finally {
      clearTimeout(timer)
      abort.signal.removeEventListener('abort', onStop)
    }
  }

  async function judge(
    sessionId: string,
    prepared: PreparedEvaluation,
    model: ModelRef,
  ): Promise<JudgeOutcome> {
    const resolved = await resolveAuxiliaryModel(settings, credentials, model)
    if (stopped) return { kind: 'error', detail: 'stopped' }
    if (resolved === undefined) {
      // 模型没有提供方配置（开发用 FakeRuntime）：安静暂停，不写界面错误。
      return { kind: 'error', detail: 'model_unavailable' }
    }
    const deadline = now() + totalTimeoutMs
    const messages: CompleteMessage[] = [{ role: 'user', content: prepared.evidence.text }]
    let lastFailure: Extract<GoalEvaluationOutcome, { ok: false }> | undefined
    let lastOutput = ''

    for (let round = 0; round < 2; round += 1) {
      const result = await attempt(resolved, messages, deadline)
      if (result === 'timeout') return { kind: 'error', detail: 'timeout' }
      if (!result.ok) return { kind: 'error', detail: result.error.code }
      publishUsage(sessionId, prepared, model, result.usage)

      const toolCallInput = result.toolCalls?.find(
        (call) => call.name === GOAL_VERDICT_TOOL.name,
      )?.input
      const evaluated = evaluateGoalOutput(
        { toolCallInput, text: result.text },
        prepared.evidence.refs,
      )
      if (evaluated.ok) {
        return {
          kind: 'verdict',
          verdict: evaluated.result.verdict,
          reason: evaluated.result.reason,
          evidence: evaluated.result.evidence,
        }
      }

      lastFailure = evaluated
      lastOutput = toolCallInput !== undefined ? JSON.stringify(toolCallInput) : result.text
      if (round === 0) {
        messages.push(
          { role: 'assistant', content: lastOutput.trim() || '(empty output)' },
          { role: 'user', content: buildGoalJudgeRetryPrompt(evaluated, prepared.evidence.refs) },
        )
      }
    }

    if (lastFailure?.error === 'met_without_evidence') {
      // 判定器认为已完成但缺少有效非 judge 证据：降级为 not_met 要求补跑可验证结果，不直接暂停。
      return {
        kind: 'verdict',
        verdict: 'not_met',
        reason: '目标判定缺少可验证的完成证据，请运行测试或命令并提供可验证结果。',
        evidence: [],
      }
    }

    if (lastFailure !== undefined) {
      const preview = lastOutput.replace(/\s+/g, ' ').slice(0, 300)
      fail(
        new Error(
          `Goal judge invalid_output (${lastFailure.error}): ${lastFailure.detail} [output=${preview}]`,
        ),
      )
    }
    return { kind: 'error', detail: 'invalid_output' }
  }

  async function prepare(
    sessionId: string,
    slot: PendingEvaluation,
  ): Promise<PreparedEvaluation | undefined> {
    if (stopped) return undefined
    const record = storage.sessions.get(sessionId)
    if (!record || record.archived) return undefined
    const goal = sessions.goalView(sessionId)
    if (goal === undefined || goal.status !== 'active') return undefined
    if (!goal.turnIds.includes(slot.turnId)) return undefined
    if (goal.evaluations.some((evaluation) => evaluation.turnId === slot.turnId)) return undefined
    const recorded = events.readAfter(sessionId, 0)
    // 判定可以单独选模型；没有设置时跟随会话模型。设置里的模型已由 SettingsService 校验。
    const model = settings.get().goalJudgeModel ?? sessionModel(recorded) ?? record.model
    const config = model !== undefined ? settings.hostModelConfig(model) : undefined
    // 2 字符/token 的保守估算：证据不超过上下文窗口的一半。
    const maxChars = Math.min(
      GOAL_EVIDENCE_MAX_CHARS,
      config?.profile.contextWindow ?? GOAL_EVIDENCE_MAX_CHARS,
    )
    const evidence = buildGoalEvidence({
      goal,
      events: events.readAfter(sessionId, goal.seq - 1),
      turnId: slot.turnId,
      now: now(),
      maxChars,
    })
    return {
      goal,
      goalId: goal.goalId,
      lifecycleSeq: lastLifecycleSeq(goal),
      turnId: slot.turnId,
      seq: slot.seq,
      runId: slot.runId,
      model,
      evidence,
    }
  }

  function apply(sessionId: string, prepared: PreparedEvaluation, outcome: JudgeOutcome): void {
    if (!stillCurrent(sessionId, prepared)) return
    const goal = sessions.goalView(sessionId)
    if (goal === undefined) return
    const state = stateOf(sessionId)

    if (outcome.kind === 'error') {
      events.publish([
        {
          ...header(sessionId),
          type: EventTypes.GOAL_PAUSED,
          payload: { goalId: goal.goalId, reason: 'judge_error', detail: outcome.detail },
        },
      ])
      return
    }

    const turnId = prepared.turnId
    const verdict = outcome.verdict
    const batch: UnsequencedEvent[] = [
      {
        ...header(sessionId),
        turnId,
        type: EventTypes.GOAL_EVALUATED,
        payload: {
          goalId: goal.goalId,
          verdict,
          reason: outcome.reason,
          ...(outcome.evidence.length > 0 ? { evidence: [...outcome.evidence] } : {}),
          model: prepared.model!,
        },
      },
    ]

    if (verdict === 'met' || verdict === 'impossible') {
      batch.push(endGoal(sessionId, goal, verdict, turnId))
      state.stalledTurns = 0
      events.publish(batch)
      return
    }

    // not_met：继续下一轮；连续没有可验证进展时暂停。
    if (prepared.evidence.continued && !prepared.evidence.progress) {
      state.stalledTurns += 1
    } else {
      state.stalledTurns = 0
    }
    if (state.stalledTurns >= STALLED_TURN_LIMIT) {
      batch.push({
        ...header(sessionId),
        type: EventTypes.GOAL_PAUSED,
        payload: { goalId: goal.goalId, reason: 'stalled', detail: 'no_verifiable_progress' },
      })
      state.stalledTurns = 0
      events.publish(batch)
      return
    }

    events.publish(batch)
    // 用户输入优先：会话忙、有排队输入或撤销 / 恢复锁定时不自动续轮，等下一個完成事件。
    if (!sessions.canAutoContinue(sessionId)) return
    sessions.promptGoal(sessionId, {
      goalId: goal.goalId,
      text: buildGoalContinuation({
        condition: goal.condition,
        reason: outcome.reason,
        turn: goal.turnIds.length + 1,
      }),
    })
  }

  async function evaluate(sessionId: string, slot: PendingEvaluation): Promise<void> {
    let prepared: PreparedEvaluation | undefined
    try {
      prepared = await sessions.withGoalLock(sessionId, () => prepare(sessionId, slot))
    } catch (error) {
      fail(error)
      return
    }
    if (prepared === undefined) return
    const current = prepared
    if (
      current.evidence.continued &&
      !current.evidence.progress &&
      stateOf(sessionId).stalledTurns + 1 >= STALLED_TURN_LIMIT
    ) {
      // 已连续多轮无进展，直接触发 stalled 暂停，不再浪费一次判定模型调用。
      await sessions.withGoalLock(sessionId, () => {
        if (!stillCurrent(sessionId, current)) return
        const goal = sessions.goalView(sessionId)
        if (goal === undefined) return
        stateOf(sessionId).stalledTurns = 0
        events.publish([
          {
            ...header(sessionId),
            type: EventTypes.GOAL_PAUSED,
            payload: { goalId: goal.goalId, reason: 'stalled', detail: 'no_verifiable_progress' },
          },
        ])
      })
      return
    }
    if (current.model === undefined) {
      await sessions.withGoalLock(sessionId, () => {
        if (!stillCurrent(sessionId, current)) return
        const goal = sessions.goalView(sessionId)
        if (goal === undefined) return
        events.publish([
          {
            ...header(sessionId),
            type: EventTypes.GOAL_PAUSED,
            payload: { goalId: goal.goalId, reason: 'judge_error', detail: 'model_unavailable' },
          },
        ])
      })
      return
    }
    let outcome: JudgeOutcome
    try {
      outcome = await judge(sessionId, current, current.model)
    } catch (error) {
      if (stopped) return
      fail(error)
      outcome = { kind: 'error', detail: 'judge_failed' }
    }
    if (stopped) return
    try {
      await sessions.withGoalLock(sessionId, () => {
        if (!stillCurrent(sessionId, current)) return
        apply(sessionId, current, outcome)
      })
    } catch (error) {
      fail(error)
    }
  }

  function maybeEvaluate(sessionId: string): void {
    if (stopped) return
    const state = stateOf(sessionId)
    if (state.evaluating) return
    const slot = state.pending
    if (slot === undefined) return
    state.pending = undefined
    state.evaluating = true
    void evaluate(sessionId, slot)
      .catch(fail)
      .finally(() => {
        state.evaluating = false
        if (!stopped && state.pending !== undefined) maybeEvaluate(sessionId)
      })
  }

  function handleBatch(
    sessionId: string,
    batch: readonly EventEnvelope[],
  ): (() => void) | undefined {
    const record = storage.sessions.get(sessionId)
    if (!record) {
      forget(sessionId)
      return undefined
    }
    const goal = sessions.goalView(sessionId)
    if (goal === undefined) {
      // 目标被回退移除或会话删除了。
      forget(sessionId)
      return undefined
    }
    const state = stateOf(sessionId)
    let trigger = false

    for (const event of batch) {
      switch (event.type) {
        case EventTypes.GOAL_CREATED:
          if (event.payload.goalId === goal.goalId) {
            state.stalledTurns = 0
            state.pending = undefined
          }
          break
        case EventTypes.GOAL_RESUMED:
          state.stalledTurns = 0
          break
        case EventTypes.GOAL_PAUSED:
        case EventTypes.GOAL_ENDED:
          state.pending = undefined
          state.stalledTurns = 0
          break
        case EventTypes.MESSAGE_USER:
          // 用户手动输入（含引导）会清零空转计数；自动续轮不清零。
          if (event.payload.origin !== 'goal') state.stalledTurns = 0
          break
        case EventTypes.TURN_COMPLETED: {
          if (event.parentRunId !== undefined || event.turnId === undefined) break
          if (goal.status !== 'active' || !goal.turnIds.includes(event.turnId)) break
          state.pending = {
            turnId: event.turnId,
            seq: event.seq,
            runId: event.runId,
          }
          trigger = true
          break
        }
        case EventTypes.TURN_ABORTED:
          // shutdown 交给重启扫描；superseded 的下一轮会接着跑。
          if (event.parentRunId === undefined && event.payload.reason === 'user') {
            pauseIfActive(sessionId, 'user')
          }
          break
        case EventTypes.TURN_FAILED:
          if (event.parentRunId === undefined) {
            pauseIfActive(sessionId, 'turn_failed', event.payload.error.code)
          }
          break
        case EventTypes.TURN_LIMIT_REACHED:
          if (event.parentRunId === undefined) {
            pauseIfActive(sessionId, 'limit_reached', event.payload.limit)
          }
          break
        case EventTypes.SESSION_CRASHED:
          pauseIfActive(sessionId, 'turn_failed', 'host_crashed')
          break
        case EventTypes.RUN_STATE_CHANGED:
          if (event.parentRunId === undefined && event.payload.to === 'interrupted') {
            pauseIfActive(sessionId, 'interrupted')
          }
          break
        case EventTypes.CONVERSATION_REWOUND:
          // runPrompt 的 rewind 分支已在同一同步段暂停；这里兜底其他来源的回退。
          pauseIfActive(sessionId, 'rewind', event.payload.reason)
          break
        case EventTypes.CHECKPOINT_RESTORED:
          pauseIfActive(sessionId, 'rewind', 'checkpoint')
          break
        case EventTypes.FILE_CHANGED:
          if (event.payload.revertOf !== undefined) {
            pauseIfActive(sessionId, 'rewind', 'file_revert')
          }
          break
        case EventTypes.SESSION_ARCHIVED:
          pauseIfActive(sessionId, 'archive')
          break
        default:
          break
      }
    }
    return trigger ? () => maybeEvaluate(sessionId) : undefined
  }

  async function pauseOnStartup(): Promise<void> {
    for (const session of storage.sessions.list({ includeArchived: true })) {
      if (session.kind === 'scheduled') continue
      try {
        const goal = sessions.goalView(session.sessionId)
        if (goal === undefined || goal.status !== 'active') continue
        const recorded = events.readAfter(session.sessionId, 0)
        // 用会话最后一条事件的时间结算，不把应用关闭期间算进活动时长。
        const ts = recorded.at(-1)?.ts ?? now()
        await sessions.withGoalLock(session.sessionId, () => {
          const current = sessions.goalView(session.sessionId)
          if (current === undefined || current.status !== 'active') return
          if (current.goalId !== goal.goalId) return
          events.publish([
            {
              ...header(session.sessionId, ts),
              type: EventTypes.GOAL_PAUSED,
              payload: {
                goalId: current.goalId,
                reason: session.archived ? 'archive' : 'restart',
              },
            },
          ])
        })
      } catch (error) {
        fail(error)
      }
    }
  }

  function forget(sessionId: string): void {
    states.delete(sessionId)
  }

  return {
    async start() {
      if (stopped || unsubscribe !== undefined) return
      unsubscribe = events.subscribe((sessionId, batch) => {
        if (stopped) return
        const relevant = batch.some(
          (event) =>
            event.type === EventTypes.GOAL_CREATED ||
            event.type === EventTypes.GOAL_RESUMED ||
            event.type === EventTypes.GOAL_PAUSED ||
            event.type === EventTypes.GOAL_ENDED ||
            event.type === EventTypes.MESSAGE_USER ||
            event.type === EventTypes.TURN_COMPLETED ||
            event.type === EventTypes.TURN_ABORTED ||
            event.type === EventTypes.TURN_FAILED ||
            event.type === EventTypes.TURN_LIMIT_REACHED ||
            event.type === EventTypes.SESSION_CRASHED ||
            event.type === EventTypes.RUN_STATE_CHANGED ||
            event.type === EventTypes.CONVERSATION_REWOUND ||
            event.type === EventTypes.CHECKPOINT_RESTORED ||
            event.type === EventTypes.FILE_CHANGED ||
            event.type === EventTypes.SESSION_ARCHIVED,
        )
        if (!relevant) return
        void sessions
          .withGoalLock(sessionId, () => handleBatch(sessionId, batch))
          .then((schedule) => schedule?.())
          .catch(fail)
      })
      await pauseOnStartup()
    },
    stop() {
      stopped = true
      abort.abort()
      unsubscribe?.()
      unsubscribe = undefined
      states.clear()
    },
    forget,
  }
}
