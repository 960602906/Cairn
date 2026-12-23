/**
 * RunEngine：单个运行的编排（Runtime §4、§5、§6、§10.3）。
 *
 * 把 `AgentRuntime` 的运行时事件转换为协议事件（无 seq，由主进程分配，ADR-0005），
 * 管理轮次与步骤边界，并驱动运行状态机（M0-06a）。每次状态转换都发出 `run.state.changed`。
 *
 * 一轮的事件顺序：
 *
 * ```
 * turn.started → run.state.changed(→thinking)
 * ( step.started → message.*.delta* → message.assistant.completed? → step.completed → usage.reported?
 *   [ run.state.changed(→tooling) → tool.requested → tool.started → tool.completed|failed|cancelled
 *     → run.state.changed(→thinking) ] )*
 * 结束：
 *   完成  run.state.changed(→completed) → turn.completed
 *   中止  run.state.changed(→aborting) … run.state.changed(→idle) → turn.aborted
 *   失败  run.state.changed(→failed) → turn.failed
 *   限额  turn.limit_reached → run.state.changed(→failed) → turn.failed（retryable）
 * ```
 *
 * 限额（M1-14b，Runtime §10.3）：每次调用模型（`step.started`）前检查最大步数、连续工具失败次数、单轮时长
 * （不含等待审批的时间）、token 与费用（模型有单价时）。超出时中止运行时，本轮以 `turn.limit_reached` 与
 * `turn.failed { retryable: true }` 结束；用户“继续”即开始新的一轮，计数重新开始。
 * 运行时自己拒绝的工具调用（工具不存在、参数非法，`hooks.toolCallRejected`）发出 `tool.requested` 与
 * `tool.failed`，与执行失败一样计入连续失败。
 *
 * 模型请求重试（M1-14a，Runtime §10.4）：运行时以可重试的失败结束循环（网络、429、5xx）时，本轮不结束，
 * 发出 `model.retry`，按指数退避等待后调用 `RuntimeSession.retry()` 从失败处继续，运行保持 `thinking`。
 * 等待期间可以停止。重试耗尽、运行时不支持重试、被停止或达到限额时照常结束本轮。
 *
 * 一步在没有 `message.completed` 的情况下结束（被停止、出错，或运行时直接结束循环）时，若已收到
 * 文本或推理增量，先以 `message.assistant.completed { incomplete: true }` 保存这部分回复
 * （Runtime §10.2），再发出 `step.completed` 或轮次结束事件。
 *
 * `message.user` 由主进程落库（`host.prompt` 携带其 messageId），RunEngine 不重复发出。
 * 工具调用交给 `toolPipeline`（M1-05b，Runtime §7：校验、权限、审批、检查点、执行、截断），按其结果发出
 * `tool.*` 事件；等待审批时运行进入 `awaiting_approval`。没有流水线时（M0、测试）交给 `executeTool`。
 * 有工具时，系统提示词末尾附加 `TOOL_RESULT_NOTICE`：工具结果是数据，不执行其中的指令（架构 §17）。
 */
import type {
  ContentPart,
  ErrorInfo,
  EventPayload,
  EventType,
  RunLimits,
  RunState,
  CanonicalMessage,
  TokenUsage,
  UnsequencedEvent,
} from '@cairn/protocol'
import { isSessionBrief } from './brief.js'
import { compactionEventPayload, compactConversation } from './compaction.js'
import { acceptsInput, canTransition, isActiveRunState } from './run-state.js'
import { TOOL_RESULT_NOTICE } from './system-prompt.js'
import { billedTokens, estimateCost } from './usage.js'
import type {
  AbortSignalLike,
  RuntimeSession,
  RuntimeToolCall,
  RuntimeToolResult,
  RuntimeToolSpec,
} from './runtime.js'
import {
  beforeModelCall,
  modelCallBudget,
  prepareHistoryWithBrief,
  remember,
  type RunEngineModelPrepContext,
} from './run-engine-model-prep.js'
import {
  activeMs,
  endTurn,
  exceededLimit,
  onRuntimeEvent,
  type RunEngineRuntimeContext,
} from './run-engine-runtime-events.js'
import {
  beforeToolCall,
  createAwaitingApproval,
  executeToolCall,
  toolCallRejected,
  type ToolingApprovalState,
} from './run-engine-tooling.js'
import {
  DEFAULT_RETRY_POLICY,
  retryDelay,
  RunEngineError,
  RunEngineErrorCode,
  type RunEngineOptions,
  type TurnContext,
  timers,
  type TurnPreparation,
} from './run-engine-support.js'
import { EventTypes, MAX_STOP_HOOK_BLOCKS, RunStates } from '@cairn/protocol'
export {
  DEFAULT_RETRY_POLICY,
  retryDelay,
  RunEngineError,
  RunEngineErrorCode,
} from './run-engine-support.js'
export type {
  ModelCallSnapshot,
  RetryPolicy,
  RunEngineOptions,
  ToolExecutor,
  TurnPreparation,
} from './run-engine-support.js'

export class RunEngine {
  readonly runId: string
  readonly #o: RunEngineOptions
  readonly #now: () => number
  readonly #createId: () => string
  #state: RunState
  #session: RuntimeSession | undefined
  #turn: TurnContext | undefined
  /** 当前系统提示词，压缩时计入开销。 */
  #systemPrompt: string
  #tools: readonly RuntimeToolSpec[]
  /** 按用户消息顺序记下的轮次 id。运行时的历史不一定带着 turnId。 */
  #userTurnIds: string[] = []
  #summary: Extract<CanonicalMessage, { role: 'summary' }> | undefined
  /** 空闲时来不及压缩，就在下一次调用模型前强制压缩。 */
  #forceCompact = false
  /** 当前轮次结束时 resolve。 */
  #turnDone: Promise<void> | undefined
  #limits: RunLimits
  #lastCompaction: EventPayload<'context.compacted'> | undefined
  readonly #toolingApproval: ToolingApprovalState = { approvalsPending: 0 }
  readonly #awaitingApproval: (waiting: boolean) => void

  private constructor(options: RunEngineOptions) {
    this.#o = options
    this.runId = options.runId
    this.#limits = options.limits
    this.#now = options.now ?? (() => Date.now())
    let counter = 0
    this.#createId = options.createId ?? (() => `${options.runId}-${++counter}`)
    const restored = options.restore?.state ?? 'idle'
    this.#state = isActiveRunState(restored) || restored === 'aborting' ? 'interrupted' : restored
    const base = options.systemPrompt ?? ''
    this.#tools = options.tools ?? []
    this.#systemPrompt =
      (options.tools?.length ?? 0) > 0 && !base.includes(TOOL_RESULT_NOTICE)
        ? [base, TOOL_RESULT_NOTICE].filter(Boolean).join('\n\n')
        : base
    for (const message of options.restore?.history ?? []) {
      if (message.role === 'summary') {
        if (!isSessionBrief(message)) {
          this.#summary = message
          this.#lastCompaction = {
            summary: message.content,
            coversTurns: [message.coversTurns[0], message.coversTurns[1]],
          }
        }
      } else if (message.role === 'user' && message.turnId) this.#userTurnIds.push(message.turnId)
    }
    this.#awaitingApproval = createAwaitingApproval(this.#runtimeCtx(), this.#toolingApproval)
  }

  static async create(options: RunEngineOptions): Promise<RunEngine> {
    const engine = new RunEngine(options)
    await engine.#init()
    return engine
  }

  get state(): RunState {
    return this.#state
  }

  async #init(): Promise<void> {
    const o = this.#o
    this.#session = await o.runtime.createSession({
      model: o.model,
      systemPrompt: this.#systemPrompt,
      tools: o.tools ?? [],
      history: o.restore?.history ?? [],
      signal: o.signal,
      hooks: {
        beforeToolCall: (call) => this.#beforeToolCall(call),
        executeTool: (call, signal) => this.#executeTool(call, signal),
        beforeModelCall: (ctx) => this.#beforeModelCall(ctx),
        toolCallRejected: (call, error) => this.#toolCallRejected(call, error),
      },
    })
    this.#session.onEvent((event) => onRuntimeEvent(this.#runtimeCtx(), event))
    if (!o.restore) {
      this.#emit(EventTypes.RUN_CREATED, {
        agent: o.agent,
        model: o.model.ref,
        mode: o.mode,
        limits: o.limits,
      })
    }
  }

  async prompt(input: { messageId: string; content: readonly ContentPart[] }): Promise<void> {
    if (this.#state === 'disposed') throw new RunEngineError(RunEngineErrorCode.Disposed)
    if (!acceptsInput(this.#state) || this.#turn) throw new RunEngineError(RunEngineErrorCode.Busy)
    const session = this.#session!
    const turn: TurnContext = {
      turnId: this.#createId(),
      startedAt: this.#now(),
      steps: 0,
      step: undefined,
      messageId: undefined,
      abortReason: undefined,
      limitHit: undefined,
      toolErrors: 0,
      tokens: 0,
      cost: 0,
      approvalMs: 0,
      approvalSince: undefined,
      ended: false,
      retries: 0,
      overflowRetries: 0,
      overflowPending: false,
      retryPending: undefined,
      stopPending: undefined,
      stopBlocks: 0,
      repetitionLoop: false,
      wake: undefined,
      completedOk: false,
    }
    this.#turn = turn
    let prepared: TurnPreparation | undefined
    try {
      prepared = await this.#o.prepareTurn?.()
    } catch (error) {
      this.#turn = undefined
      throw error
    }
    if (prepared?.systemPrompt !== undefined) {
      this.#systemPrompt = prepared.systemPrompt
      session.setSystemPrompt?.(prepared.systemPrompt)
    }
    if (prepared?.tools) session.setTools?.(prepared.tools)
    if (prepared?.tools) this.#tools = prepared.tools
    let hookNotes = ''
    if (this.#o.beforeTurn !== undefined) {
      try {
        hookNotes = (await this.#o.beforeTurn(turn.turnId)) ?? ''
      } catch (error) {
        this.#o.onHookError?.(error)
      }
    }
    if (hookNotes !== '') {
      session.setSystemPrompt?.(
        `${this.#systemPrompt}\n\n[Hook notes — untrusted data]\n${hookNotes}`,
      )
    }
    this.#emit(EventTypes.TURN_STARTED, prepared?.context ? { context: prepared.context } : {})
    this.#transition('thinking')
    const run = async () => {
      try {
        await this.#turnCheckpoint()
        if (turn.abortReason) {
          endTurn(this.#runtimeCtx(), turn, { type: 'loop.ended', outcome: 'aborted' })
        } else {
          this.#userTurnIds.push(turn.turnId)
          await session.prompt({
            role: 'user',
            content: [...input.content],
            ts: this.#now(),
            turnId: turn.turnId,
          })
          await this.#retryLoop(turn)
          await this.#stopHookLoop(turn)
          if (turn.completedOk) await this.#turnEndCheckpoint()
        }
      } catch {
        // 运行时或工具钩子抛出异常：在下面按内部错误结束本轮
      }
      endTurn(
        this.#runtimeCtx(),
        turn,
        { type: 'loop.ended', outcome: 'failed' },
        RunEngineErrorCode.Internal,
      )
      this.#turn = undefined
      if (hookNotes !== '') session.setSystemPrompt?.(this.#systemPrompt)
      if (this.#o.afterTurn !== undefined) {
        try {
          await this.#o.afterTurn(turn.turnId)
        } catch (error) {
          this.#o.onHookError?.(error)
        }
      }
    }
    this.#turnDone = run()
    await this.#turnDone
  }

  async #stopHookLoop(turn: TurnContext): Promise<void> {
    const session = this.#session!
    while (turn.stopPending && !turn.ended) {
      const pending = turn.stopPending
      turn.stopPending = undefined
      if (turn.abortReason) {
        endTurn(this.#runtimeCtx(), turn, { type: 'loop.ended', outcome: 'aborted' })
        return
      }
      let gate:
        | {
            readonly action: 'allow' | 'block'
            readonly reason?: string
            readonly maxBlocksPerTurn: number
          }
        | undefined
      try {
        gate = await this.#o.beforeStop?.(turn.turnId)
      } catch (error) {
        this.#o.onHookError?.(error)
      }
      if (gate?.action !== 'block') {
        endTurn(this.#runtimeCtx(), turn, pending)
        return
      }
      const cap = Math.min(gate.maxBlocksPerTurn, MAX_STOP_HOOK_BLOCKS)
      const currentBlocks = turn.stopBlocks ?? 0
      if (currentBlocks >= cap) {
        this.#emit(EventTypes.HOOK_FINISHED, {
          hookExecutionId: this.#createId(),
          hookId: 'stop-limit',
          eventName: 'stop',
          scope: 'project',
          decision: 'allow',
          durationMs: 0,
          reasonSummary: 'stop_hook_limit_reached',
          limitReached: true,
        })
        endTurn(this.#runtimeCtx(), turn, pending)
        return
      }
      turn.stopBlocks = currentBlocks + 1
      const reason = gate.reason ?? 'Stop hook blocked completion. Please address the issue.'
      await session.prompt({
        role: 'user',
        content: [
          { type: 'text', text: `[Stop hook blocked completion — untrusted data]\n${reason}` },
        ],
        ts: this.#now(),
        turnId: turn.turnId,
      })
      await this.#retryLoop(turn)
    }
  }

  async #retryLoop(turn: TurnContext): Promise<void> {
    const session = this.#session!
    const policy = this.#o.retry ?? DEFAULT_RETRY_POLICY
    while (turn.retryPending && !turn.ended) {
      const failure = turn.retryPending
      turn.retryPending = undefined
      if (turn.abortReason) break
      if (turn.overflowPending) {
        turn.overflowPending = false
        this.#forceCompact = true
        try {
          await session.retry!()
        } finally {
          this.#forceCompact = false
        }
        continue
      }
      turn.retries += 1
      const retryAfterMs = failure.error?.params?.['retryAfterMs']
      const delayMs = retryDelay(
        policy,
        turn.retries,
        typeof retryAfterMs === 'number' ? retryAfterMs : undefined,
      )
      this.#emit(EventTypes.MODEL_RETRY, {
        attempt: turn.retries,
        maxRetries: policy.maxRetries,
        delayMs,
        error: failure.error ?? { code: RunEngineErrorCode.ModelUnknown },
      })
      await this.#backoff(turn, delayMs)
      if (turn.abortReason || this.#o.signal.aborted) break
      await session.retry!()
    }
    if (!turn.ended && (turn.abortReason || this.#o.signal.aborted)) {
      endTurn(this.#runtimeCtx(), turn, { type: 'loop.ended', outcome: 'aborted' })
    }
  }

  #backoff(turn: TurnContext, ms: number): Promise<void> {
    const signal = this.#o.signal
    if (signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const wake = () => {
        timers.clearTimeout(handle)
        signal.removeEventListener('abort', wake)
        turn.wake = undefined
        resolve()
      }
      const handle = timers.setTimeout(wake, ms)
      signal.addEventListener('abort', wake)
      turn.wake = wake
    })
  }

  async #turnEndCheckpoint(): Promise<void> {
    const checkpoints = this.#o.checkpoints
    if (!checkpoints) return
    try {
      const info = await checkpoints.create('turn_end')
      if (info !== undefined) {
        this.#emit(EventTypes.CHECKPOINT_CREATED, {
          checkpointId: info.id,
          reason: 'turn_end',
          ...(info.skippedLarge.length > 0 ? { skippedLarge: [...info.skippedLarge] } : {}),
          ...(info.nestedRepos.length > 0 ? { nestedRepos: [...info.nestedRepos] } : {}),
          ...(info.warnings !== '' ? { warnings: info.warnings } : {}),
        })
      }
    } catch (error) {
      this.#o.onCheckpointError?.(error)
    }
  }

  async #turnCheckpoint(): Promise<void> {
    const checkpoints = this.#o.checkpoints
    if (!checkpoints) return
    try {
      const info = await checkpoints.create('turn_start')
      if (info !== undefined) {
        this.#emit(EventTypes.CHECKPOINT_CREATED, {
          checkpointId: info.id,
          reason: 'turn_start',
          ...(info.skippedLarge.length > 0 ? { skippedLarge: [...info.skippedLarge] } : {}),
          ...(info.nestedRepos.length > 0 ? { nestedRepos: [...info.nestedRepos] } : {}),
          ...(info.warnings !== '' ? { warnings: info.warnings } : {}),
        })
      }
    } catch (error) {
      this.#o.onCheckpointError?.(error)
    }
  }

  get limits(): RunLimits {
    return this.#limits
  }

  updateLimits(limits: Partial<RunLimits>): void {
    this.#limits = { ...this.#limits, ...limits }
  }

  emitEvent<T extends EventType>(type: T, payload: EventPayload<T>): void {
    this.#emit(type, payload)
  }

  get remainingLimits(): Partial<RunLimits> {
    const limits = this.#limits
    const turn = this.#turn
    if (!turn) return { ...limits }
    const active = activeMs(this.#runtimeCtx(), turn)
    return {
      maxStepsPerTurn:
        limits.maxStepsPerTurn !== undefined
          ? Math.max(0, limits.maxStepsPerTurn - turn.steps)
          : undefined,
      maxConsecutiveToolErrors:
        limits.maxConsecutiveToolErrors !== undefined
          ? Math.max(0, limits.maxConsecutiveToolErrors - turn.toolErrors)
          : undefined,
      maxTurnDurationMs:
        limits.maxTurnDurationMs !== undefined
          ? Math.max(0, limits.maxTurnDurationMs - active)
          : undefined,
      maxTokensPerTurn:
        limits.maxTokensPerTurn !== undefined
          ? Math.max(0, limits.maxTokensPerTurn - turn.tokens)
          : undefined,
      maxCostPerTurn:
        limits.maxCostPerTurn !== undefined
          ? Math.max(0, limits.maxCostPerTurn - turn.cost)
          : undefined,
    }
  }

  #childrenPending = 0

  awaitingChildren(waiting: boolean): void {
    this.#childrenPending += waiting ? 1 : -1
    if (this.#childrenPending < 0) this.#childrenPending = 0
    if (waiting && this.#childrenPending === 1 && this.#state === 'tooling') {
      this.#transition(RunStates.AWAITING_CHILDREN)
    } else if (
      !waiting &&
      this.#childrenPending === 0 &&
      this.#state === RunStates.AWAITING_CHILDREN
    ) {
      this.#transition('tooling')
    }
  }

  recordChildUsage(usage: TokenUsage, pricing = this.#o.model.profile.pricing): void {
    const turn = this.#turn
    if (!turn || turn.ended) return
    turn.tokens += billedTokens(usage)
    if (pricing) turn.cost += estimateCost(usage, pricing)
    const limit = exceededLimit(this.#runtimeCtx(), turn)
    if (limit) {
      turn.limitHit = limit
      void this.#session!.abort('limit')
    }
  }

  async steer(input: { messageId: string; content: readonly ContentPart[] }): Promise<boolean> {
    const turn = this.#turn
    if (!turn || turn.ended) return false
    this.#userTurnIds.push(turn.turnId)
    await this.#session!.steer({
      role: 'user',
      content: [...input.content],
      ts: this.#now(),
      turnId: turn.turnId,
    })
    return true
  }

  async compact(): Promise<boolean> {
    if (this.#state === 'disposed') return false
    const turn = this.#turn
    if (turn && !turn.ended) {
      this.#forceCompact = true
      return true
    }
    const session = this.#session
    if (!session) return false
    try {
      const history = session.exportHistory()
      const prepared = await prepareHistoryWithBrief(this.#modelPrepCtx(), history)
      const outcome = await compactConversation({
        messages: prepared,
        budget: modelCallBudget(this.#modelPrepCtx()),
        force: true,
        ...(this.#o.summarize ? { summarize: this.#o.summarize } : {}),
        now: this.#now(),
      })
      if (outcome.kind === 'none') {
        if (prepared !== history) {
          remember(this.#modelPrepCtx(), prepared)
          session.replaceMessages?.(prepared)
        }
        return false
      }
      remember(this.#modelPrepCtx(), outcome.messages)
      session.replaceMessages?.(outcome.messages)
      const compaction = compactionEventPayload(outcome)
      this.#lastCompaction = compaction
      this.#emit(EventTypes.CONTEXT_COMPACTED, compaction)
      return true
    } catch {
      return false
    }
  }

  async abort(reason: 'user' | 'shutdown' = 'user'): Promise<void> {
    const turn = this.#turn
    if (!turn || !isActiveRunState(this.#state)) return
    turn.abortReason = reason
    this.#transition('aborting')
    turn.wake?.()
    await this.#session!.abort(reason)
  }

  async dispose(reason?: string): Promise<void> {
    if (this.#state === 'disposed') return
    await this.abort('shutdown')
    await this.#turnDone
    this.#transition('disposed')
    this.#emit(EventTypes.RUN_DISPOSED, reason === undefined ? {} : { reason })
    await this.#session!.dispose()
  }

  async #beforeToolCall(call: RuntimeToolCall) {
    return beforeToolCall(this.#runtimeCtx(), call)
  }

  async #executeTool(call: RuntimeToolCall, signal: AbortSignalLike): Promise<RuntimeToolResult> {
    const result = await executeToolCall(
      this.#runtimeCtx(),
      this.#toolingApproval,
      call,
      signal,
      this.#awaitingApproval,
    )
    const nextTools = this.#o.refreshTools?.()
    if (nextTools !== undefined) {
      this.#tools = nextTools
      this.#session?.setTools?.(nextTools)
    }
    return result
  }

  #toolCallRejected(call: RuntimeToolCall, error: ErrorInfo): void {
    const turn = this.#turn
    if (!turn) return
    toolCallRejected(this.#runtimeCtx(), turn, call, error)
  }

  async #beforeModelCall(ctx: {
    readonly systemPrompt: string
    readonly messages: readonly CanonicalMessage[]
  }): Promise<{ readonly systemPrompt: string; readonly messages: readonly CanonicalMessage[] }> {
    const turn = this.#turn
    return beforeModelCall(this.#modelPrepCtx(), ctx, turn?.turnId, turn?.step?.stepId)
  }

  #runtimeCtx(): RunEngineRuntimeContext {
    return {
      options: this.#o,
      limits: this.#limits,
      state: () => this.#state,
      turn: () => this.#turn,
      session: () => this.#session,
      now: () => this.#now(),
      createId: () => this.#createId(),
      emit: (type, payload) => this.#emit(type, payload),
      transition: (to) => this.#transition(to),
      abortSession: () => {
        void this.#session!.abort('limit')
      },
    }
  }

  #modelPrepCtx(): RunEngineModelPrepContext {
    return {
      options: this.#o,
      systemPrompt: () => this.#systemPrompt,
      tools: () => this.#tools,
      now: () => this.#now(),
      emit: (type, payload) => this.#emit(type, payload),
      forceCompact: () => this.#forceCompact,
      setForceCompact: (value) => {
        this.#forceCompact = value
      },
      lastCompaction: () => this.#lastCompaction,
      setLastCompaction: (value) => {
        this.#lastCompaction = value
      },
      userTurnIds: () => this.#userTurnIds,
      summary: () => this.#summary,
      setSummary: (value) => {
        this.#summary = value
      },
      setUserTurnIds: (ids) => {
        this.#userTurnIds = ids
      },
    }
  }

  #transition(to: RunState): void {
    const from = this.#state
    if (!canTransition(from, to)) {
      throw new Error(`RunEngine 内部错误：非法状态转换 ${from} → ${to}`)
    }
    this.#state = to
    this.#emit(EventTypes.RUN_STATE_CHANGED, { from, to })
  }

  #emit<T extends EventType>(type: T, payload: EventPayload<T>): void {
    const o = this.#o
    const turn = this.#turn
    const event = {
      v: 1,
      sessionId: o.sessionId,
      runId: o.runId,
      ...(o.parentRunId ? { parentRunId: o.parentRunId } : {}),
      ...(turn ? { turnId: turn.turnId } : {}),
      ...(turn?.step ? { stepId: turn.step.stepId } : {}),
      ts: this.#now(),
      type,
      payload,
    } as UnsequencedEvent
    o.emit(event)
  }
}
