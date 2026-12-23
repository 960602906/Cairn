/** 运行引擎的公共类型、错误与重试助手（M11-06 从 run-engine.ts 拆出）。 */
import type {
  EventPayload,
  ModelRef,
  RunLimits,
  RunMode,
  RunState,
  RunAgentRef,
  CanonicalMessage,
  UnsequencedEvent,
} from '@cairn/protocol'
import {} from './brief.js'
import { type CompactionSummarizer } from './compaction.js'
import type { ToolOutcome, ToolPipeline } from './tool-pipeline.js'
import type { ToolCheckpoints } from './tools.js'
import type {
  AbortSignalLike,
  AgentRuntime,
  ResolvedModel,
  RuntimeEvent,
  RuntimeToolCall,
  RuntimeToolResult,
  RuntimeToolSpec,
} from './runtime.js'
import { EventTypes } from '@cairn/protocol'
export const RunEngineErrorCode = {
  /** 当前状态不能接受输入（运行中或已释放）。 */
  Busy: 'run.busy',
  Disposed: EventTypes.RUN_DISPOSED,
  /** 达到限额，`params.limit` 为限额名。 */
  LimitReached: 'run.limit_reached',
  ToolNotAvailable: 'tool.not_available',
  ToolFailed: EventTypes.TOOL_FAILED,
  ToolDenied: 'tool.denied',
  /** 运行时报告失败但未给出错误。 */
  ModelUnknown: 'model.unknown_error',
  /** 运行时或钩子抛出异常、或未发出 loop.ended。 */
  Internal: 'run.internal_error',
} as const

export class RunEngineError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code)
    this.name = 'RunEngineError'
  }
}

/** 模型请求的重试策略（M1-14a）。 */
export interface RetryPolicy {
  /** 一轮中最多重试的次数（每次失败的请求各算一次）；0 表示不重试。 */
  readonly maxRetries: number
  /** 第一次重试前的等待毫秒数，之后每次翻倍。 */
  readonly baseDelayMs: number
  readonly maxDelayMs: number
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
}

/** 上下文溢出的错误码；运行时不把它标为可重试，但运行引擎压缩后可以再试一次。 */
export const CONTEXT_OVERFLOW_CODE = 'model.context_overflow'

/**
 * 第 `attempt` 次（从 1 起）重试前的等待。
 *
 * 提供方用 `Retry-After` 给出等待时间时优先采用（仍受 `maxDelayMs` 限制）；否则按
 * `min(base × 2^(attempt-1), max)` 指数退避。
 */
export function retryDelay(policy: RetryPolicy, attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    return Math.min(retryAfterMs, policy.maxDelayMs)
  }
  return Math.min(policy.baseDelayMs * 2 ** (attempt - 1), policy.maxDelayMs)
}

export type TimerHandle = { readonly __timer: unique symbol }
/** core 不引入 DOM / Node 类型；计时器每次从 globalThis 读取，测试中的假计时器也能生效。 */
export const timers = globalThis as unknown as {
  setTimeout(callback: () => void, ms: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
}

export type ToolExecutor = (
  call: RuntimeToolCall,
  signal: AbortSignalLike,
) => Promise<RuntimeToolResult>

/** M0 默认没有任何可用工具。 */
export const noTools: ToolExecutor = async (call) => ({
  status: 'error',
  content: [{ type: 'text', text: `Tool "${call.name}" is not available.` }],
})

/** `executeTool` 的结果转换为流水线结果（M0 的错误码不变）。 */
export function toOutcome(result: RuntimeToolResult, hasExecutor: boolean): ToolOutcome {
  if (result.status === 'ok') {
    return {
      status: 'ok',
      content: result.content,
      truncated: false,
      ...(result.stopLoop ? { stopLoop: true } : {}),
      ...(result.effects && result.effects.length > 0 ? { effects: result.effects } : {}),
    }
  }
  if (result.status === 'cancelled') return { status: 'cancelled', content: result.content }
  const message = result.content.map((p) => (p.type === 'text' ? p.text : '')).join('')
  const code =
    result.status === 'denied'
      ? RunEngineErrorCode.ToolDenied
      : hasExecutor
        ? RunEngineErrorCode.ToolFailed
        : RunEngineErrorCode.ToolNotAvailable
  return { status: result.status, content: result.content, error: { code, params: { message } } }
}

/** 一轮开始前准备好的系统提示词和 `turn.started` 上下文（M3-02）。 */
export interface TurnPreparation {
  readonly systemPrompt?: string
  readonly context?: EventPayload<'turn.started'>['context']
  /** 这一轮交给模型的工具（M3-05）。省略时保持上一轮的工具。 */
  readonly tools?: readonly RuntimeToolSpec[]
}

/** 一次模型调用前的实际上下文（M4-04）：宿主据此生成检查器快照。 */
export interface ModelCallSnapshot {
  readonly runId: string
  readonly parentRunId?: string
  readonly turnId?: string
  readonly stepId?: string
  readonly agent: RunAgentRef
  readonly model: ResolvedModel
  readonly systemPrompt: string
  readonly messages: readonly CanonicalMessage[]
  readonly tools: readonly RuntimeToolSpec[]
  readonly compaction?: EventPayload<'context.compacted'>
}

export interface RunEngineOptions {
  readonly sessionId: string
  readonly runId: string
  readonly parentRunId?: string
  readonly agent: RunAgentRef
  readonly mode: RunMode
  readonly limits: RunLimits
  readonly runtime: AgentRuntime
  readonly model: ResolvedModel
  readonly systemPrompt?: string
  /**
   * 每轮开始、调用模型之前（M3-02）：可以换掉系统提示词，并给出要写进 `turn.started` 的上下文
   * （例如读到的 `AGENTS.md`）。失败时由调用方自己吞掉；这里抛出会让这一轮无法开始。
   */
  readonly prepareTurn?: () => Promise<TurnPreparation | undefined>
  /**
   * 用户生命周期 Hooks（M13-04 + M14 H-04）：在轮次开始前 / 结束前门禁 / 终态事件之后执行；
   * 失败交给 `onHookError`，不中断轮次。
   * `beforeTurn` 返回的附注作为不可信数据临时附加到本轮系统提示词。
   */
  readonly beforeTurn?: (turnId: string) => Promise<string | undefined>
  readonly beforeStop?: (turnId: string) => Promise<{
    readonly action: 'allow' | 'block'
    readonly reason?: string
    readonly maxBlocksPerTurn: number
  }>
  readonly afterTurn?: (turnId: string) => Promise<void>
  readonly onHookError?: (error: unknown) => void
  /**
   * 上下文压缩用的摘要（M3-03）。返回空或抛出时改为丢掉最早的工具输出。
   * 不给出时超限只会走失败降级。
   */
  readonly summarize?: CompactionSummarizer
  /**
   * 当前会话要点（M3-04）。返回的文字放在模型历史最前面，压缩时也不会被摘要换掉。
   * 空字符串表示没有要点。返回 undefined 表示这次不知道（例如主进程没有这个接口），历史保持原样。
   * 抛出时同样保持原样，不因此失败这一轮。
   */
  readonly sessionBrief?: () => Promise<string | undefined>
  /**
   * 每次调用模型前收到最终系统提示词与历史（M4-04）。抛出或 reject 只交给 `onModelCallError`，
   * 不影响这一轮。
   */
  readonly onModelCall?: (snapshot: ModelCallSnapshot) => void | Promise<void>
  readonly onModelCallError?: (error: unknown) => void
  readonly tools?: readonly RuntimeToolSpec[]
  /**
   * 工具执行后按需刷新当前轮次可见的工具规格（M15-02：`search_mcp_tools` 激活新 MCP 工具后
   * 立即在同轮下一步生效）。未发生变更时返回 `undefined` 以跳过刷新。
   */
  readonly refreshTools?: () => readonly RuntimeToolSpec[] | undefined
  readonly executeTool?: ToolExecutor
  /** 工具流水线（M1-05b）；给出时优先于 `executeTool`。 */
  readonly toolPipeline?: ToolPipeline
  /**
   * 检查点（M1-12b，架构 §11.2）：每轮开始、调用模型之前创建，发出 `checkpoint.created`。
   * 不可用或失败时本轮照常进行（失败交给 `onCheckpointError`）。
   */
  readonly checkpoints?: ToolCheckpoints
  readonly onCheckpointError?: (error: unknown) => void
  /** 模型请求的重试策略，默认 `DEFAULT_RETRY_POLICY`。 */
  readonly retry?: RetryPolicy
  /** 恢复时的历史与运行状态；新运行省略，并发出 `run.created`。 */
  readonly restore?: { readonly history: readonly CanonicalMessage[]; readonly state: RunState }
  /** 会话级中止信号（宿主关闭）。 */
  readonly signal: AbortSignalLike
  readonly emit: (event: UnsequencedEvent) => void
  readonly now?: () => number
  /** 生成轮次、步骤、消息 id；默认 `<runId>-<序号>`。 */
  readonly createId?: () => string
}

export interface StepContext {
  readonly stepId: string
  readonly startedAt: number
  readonly model: ModelRef
  /** 已收到的增量，本步没有完整消息时作为部分回复保存。 */
  text: string
  reasoning: string
  /** 本步已发出 `message.assistant.completed`。 */
  completed: boolean
}

export interface TurnContext {
  readonly turnId: string
  readonly startedAt: number
  steps: number
  step: StepContext | undefined
  /** 当前步骤的助手消息 id（增量与完成事件共用）。 */
  messageId: string | undefined
  /** 已判定为正文重复循环，不再保存部分回复，并以不可重试失败结束。 */
  repetitionLoop: boolean
  abortReason: 'user' | 'shutdown' | undefined
  /** 触发的限额。 */
  limitHit: keyof RunLimits | undefined
  /** 连续失败的工具调用数；成功的调用清零，被拒绝或取消的不计。 */
  toolErrors: number
  /** 本轮已用的 token（输入加输出）与估算费用。 */
  tokens: number
  cost: number
  /** 等待审批的累计毫秒数与正在等待的起点（不计入单轮时长）。 */
  approvalMs: number
  approvalSince: number | undefined
  /** 已发出轮次结束事件。 */
  ended: boolean
  /** 本轮已重试的次数。 */
  retries: number
  /** 上下文溢出后自动压缩重试的次数（每轮最多一次）。 */
  overflowRetries: number
  /** 下一个待重试来自上下文溢出，需要先强制压缩。 */
  overflowPending: boolean
  /** 运行时以可重试的失败结束了循环，等待重试。 */
  retryPending: Extract<RuntimeEvent, { type: 'loop.ended' }> | undefined
  /** 轮次准备完成，等待 `stop` Hook 门禁放行或触发续跑（M14 H-04）。 */
  stopPending?: Extract<RuntimeEvent, { type: 'loop.ended' }> | undefined
  /** 本轮已被 `stop` Hook 阻断并续跑的次数（受硬上限保护）。 */
  stopBlocks?: number | undefined
  /** 正在退避等待时，提前结束等待（停止）。 */
  wake: (() => void) | undefined
  /** 本轮以 `turn.completed` 正常结束（可在此后写 turn_end 检查点）。 */
  completedOk: boolean
}
