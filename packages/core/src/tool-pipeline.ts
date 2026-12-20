/**
 * 工具执行流水线（M1-05b；Runtime §7）。每个工具调用依次经过十个阶段：
 *
 * | 阶段 | 内容 | 失败时（结果交回模型） |
 * |---|---|---|
 * | 1. 解析 | 找到工具定义 | `tool.not_found` |
 * | 2. 参数校验 | 按 `inputSchema` 校验 | `tool.invalid_input`，附问题说明 |
 * | 3. 可用性 | 是否在当前 Agent 的允许列表内 | `tool.not_available` |
 * | 4. 规范化 | 工具的 `normalize`：解析路径、命令，得到权限判定用的目标 | 工具给出的错误（如路径越界） |
 * | 5. 权限 | `PermissionGate` 返回 allow / ask / deny | deny → `tool.denied` |
 * | 6. 审批 | ask 时先生成预览，再请求审批（运行进入 `awaiting_approval`） | 拒绝 → `tool.denied`，附用户说明 |
 * | 7. 前置检查点 | 写入与执行类工具在执行前创建检查点 | 失败时请用户确认是否继续，不继续 → `tool.denied` |
 * | 8. 执行 | 带取消信号执行，流式输出；同时执行的调用数受 `maxParallel` 限制 | 工具错误 → 对应错误码；其他异常 → `tool.execution_failed` |
 * | 9. 后处理 | 输出预算：超过上限时保留开头和结尾，中间截断并注明 | — |
 * | 10. 返回 | 结果交回 agent 循环 | — |
 *
 * 任何阶段收到取消信号都返回 `cancelled`。权限（M1-10）、审批（M1-11）、检查点（M1-12）、路径校验
 * （M1-06）通过接口注入。流水线只给出结果，`tool.*` 事件由 RunEngine 按结果发出；审批事件由流水线
 * 经 `emit` 发出。
 */
import type {
  AskUserQuestion,
  AskUserResponse,
  ContentPart,
  ErrorInfo,
  EventPayload,
  SandboxExecution,
  ToolDisplay,
} from '@cairn/protocol'
import { TOOL_OUTPUT_MAX_TOKENS, truncateMiddle } from './context-budget.js'
import { decodeHookBytes } from './hooks.js'
import type { Logger } from './logger.js'
import type { ApprovalDecision } from './run-supervisor.js'
import type { AbortSignalLike, RuntimeToolCall, RuntimeToolEffect } from './runtime.js'
import {
  ToolError,
  ToolErrorCode,
  type ApprovalPreview,
  type PathResolution,
  type ToolCategory,
  type ToolCheckpoints,
  type ToolContext,
  type ToolDefinition,
  type ToolFileChange,
  type ToolOutput,
  type ToolRegistry,
  type ToolTargets,
} from './tools.js'
import { EventTypes } from '@cairn/protocol'

export const ToolPipelineErrorCode = {
  NotFound: ToolErrorCode.NotFound,
  InvalidInput: ToolErrorCode.InvalidInput,
  ExecutionFailed: ToolErrorCode.ExecutionFailed,
  /** 不在当前 Agent 的允许列表内。 */
  NotAvailable: 'tool.not_available',
  /** 被权限规则拒绝，或用户拒绝审批。 */
  Denied: 'tool.denied',
} as const

/** 权限判定（M1-10 的 PermissionEngine 实现）。 */
export interface PermissionRequest {
  readonly toolCallId: string
  readonly definition: ToolDefinition
  readonly input: unknown
  readonly targets: ToolTargets
}

export type PermissionDecision =
  | { readonly decision: 'allow' }
  | {
      readonly decision: 'ask' | 'deny'
      /** 判定理由的代码，用于审批界面与拒绝说明。 */
      readonly reasonCode: string
      readonly matchedRuleIds?: readonly string[]
      /** deny 时交给模型的说明（英文）。 */
      readonly reason?: string
      /** 为 false 时不能用“始终允许”规则取消这次询问（M5-05）。 */
      readonly overridable?: boolean
    }

export interface PermissionGate {
  decide(request: PermissionRequest): Promise<PermissionDecision>
}

/**
 * 两个判定的交集（M4-03）：子运行的权限不能超过父运行。`deny` 优先，其次 `ask`；同为 `ask` 时保留
 * 两边的理由与规则 id，界面可以显示“父运行 / 子 Agent 各自为什么要求审批”。
 */
export function combinePermissionDecisions(
  parent: PermissionDecision,
  child: PermissionDecision,
): PermissionDecision {
  if (parent.decision === 'deny') return parent
  if (child.decision === 'deny') return child
  if (parent.decision === 'allow' && child.decision === 'allow') return { decision: 'allow' }
  const askOf = (decision: PermissionDecision) =>
    decision.decision === 'ask' ? decision : undefined
  const parentAsk = askOf(parent)
  const childAsk = askOf(child)
  if (!parentAsk) return child
  if (!childAsk) return parent
  return {
    decision: 'ask',
    reasonCode: parentAsk.reasonCode,
    matchedRuleIds: [
      ...new Set([...(parentAsk.matchedRuleIds ?? []), ...(childAsk.matchedRuleIds ?? [])]),
    ],
    ...(parentAsk.overridable === false || childAsk.overridable === false
      ? { overridable: false }
      : {}),
  }
}

/**
 * 把两个权限门组合成更严格的一个（M4-03）：嵌套委派时用当前运行的生效权限门作为下一层的上限。
 */
export function combinePermissionGates(
  parent: PermissionGate,
  child: PermissionGate,
): PermissionGate {
  return {
    async decide(request) {
      const [parentDecision, childDecision] = await Promise.all([
        parent.decide(request),
        child.decide(request),
      ])
      return combinePermissionDecisions(parentDecision, childDecision)
    },
  }
}

export interface ApprovalRequest {
  readonly approvalId: string
  readonly toolCallId: string
  readonly definition: ToolDefinition
  readonly input: unknown
  readonly targets: ToolTargets
  /** `tool`：权限判定为 ask；`no_checkpoint`：检查点创建失败，确认是否不带检查点继续。 */
  readonly kind: 'tool' | 'no_checkpoint'
  readonly preview?: ApprovalPreview
  readonly reasonCode: string
  /** 与判定结果相同的规则 id（M1-11a，审批界面显示）。 */
  readonly matchedRuleIds: readonly string[]
  /** 为 false 时审批界面不能提供“始终允许”（M5-05）。 */
  readonly overridable?: boolean
  readonly signal: AbortSignalLike
}

export interface ApprovalResponse {
  readonly decision: ApprovalDecision
  /** 用户附加的说明，拒绝时交给模型。 */
  readonly feedback?: string
}

/** 审批（M1-11 实现）：等待用户决定；取消信号触发时应尽快返回。 */
export interface ApprovalGate {
  request(request: ApprovalRequest): Promise<ApprovalResponse>
}

/** 一次向用户提问（`ask_user`）。 */
export interface AskUserGateRequest {
  readonly questionId: string
  readonly toolCallId: string
  readonly questions: readonly AskUserQuestion[]
  readonly signal: AbortSignalLike
}

/** 用户提问（`ask_user` 实现）：等待回答；取消信号触发时应尽快返回。 */
export interface AskUserGate {
  ask(request: AskUserGateRequest): Promise<AskUserResponse>
}

/** 流水线对单次调用的回调（RunEngine 提供）。 */
export interface ToolCallObserver {
  /** 进入执行阶段，对应 `tool.started`。 */
  started(sandbox?: SandboxExecution): void
  /** 工具的流式输出，对应 `tool.output.delta`。 */
  output(text: string, stream: 'stdout' | 'stderr'): void
  /** 开始与结束等待审批（运行状态在 `tooling` 与 `awaiting_approval` 之间切换）。 */
  awaitingApproval(waiting: boolean): void
  /** 当前轮次，写入改动记录。 */
  readonly turnId?: string
  emit<
    T extends
      | 'approval.requested'
      | 'approval.resolved'
      | 'file.changed'
      | 'checkpoint.created'
      | 'artifact.written',
  >(
    type: T,
    payload: EventPayload<T>,
  ): void
}

/** 流水线给出的结果：交给模型的内容，以及事件所需的信息。 */
export type ToolOutcome =
  | {
      readonly status: 'ok'
      readonly content: readonly ContentPart[]
      readonly truncated: boolean
      readonly display?: ToolDisplay
      /** 记下结果后结束本轮（M3-05）。 */
      readonly stopLoop?: boolean
      readonly effects?: readonly RuntimeToolEffect[]
      /** 写入 `tool.completed.skill`（M3-07）。 */
      readonly loadedSkill?: { readonly name: string; readonly sha256: string }
    }
  | {
      readonly status: 'error' | 'denied'
      readonly content: readonly ContentPart[]
      readonly error: ErrorInfo
    }
  | { readonly status: 'cancelled'; readonly content: readonly ContentPart[] }

/** 改动记录（M1-08b）：宿主经主进程写入 blob 存储与 `file_changes`。 */
export interface ToolChangeRecorder {
  record(
    change: ToolFileChange & { readonly toolCallId: string; readonly turnId?: string },
  ): Promise<{ changeId: string }>
}

/** 用户在工具调用前后挂载的 Hook；权限引擎的 deny/ask 优先，Hook 只能进一步拒绝。 */
export interface ToolPipelineHookInput {
  readonly toolName: string
  readonly input: unknown
  readonly targets: { readonly paths?: readonly string[] }
  readonly workspaceRoot: string
  readonly signal: AbortSignalLike
}

export interface ToolPipelineHookResult {
  /** 作为不可信系统附注追加到工具结果。 */
  readonly notes?: readonly string[]
  /** 写后 Hook 造成的新改动，作为独立 file_changes 追加（ADR-0005）。 */
  readonly changes?: readonly ToolFileChange[]
}

export interface ToolPipelineHooks {
  beforeToolCall(
    input: ToolPipelineHookInput,
  ): Promise<{ action: 'allow' | 'deny'; reason?: string; notes?: readonly string[] }>
  afterToolCall(input: ToolPipelineHookInput): Promise<ToolPipelineHookResult>
}

export interface ToolPipelineOptions {
  readonly registry: ToolRegistry
  /** 当前 Agent 是否可以使用该工具（`tools.allow`），默认都可以。 */
  readonly isAvailable?: (definition: ToolDefinition) => boolean
  readonly permissions: PermissionGate
  /**
   * 额外的权限上限（M4-03）：子运行的每一次工具调用还要通过父运行的判定，两者取更严格的结果。
   * 省略时只用自己的 `permissions`。
   */
  readonly restriction?: PermissionGate
  readonly approvals: ApprovalGate
  /** 用户提问（`ask_user`）；省略时工具报不可用（例如委派子运行不直接向用户提问）。 */
  readonly askUser?: AskUserGate
  readonly notifyFileChanged?: (path: string, content: string) => Promise<string | undefined>
  readonly checkpoints: ToolCheckpoints
  /** 用户生命周期 Hooks（M13-04）；仅在权限与审批之后执行。 */
  readonly hooks?: ToolPipelineHooks | undefined
  /** 改动记录；省略时写类工具的改动不留记录。 */
  readonly changes?: ToolChangeRecorder
  readonly workspaceRoot: string
  readonly resolvePath: (input: string) => Promise<PathResolution>
  readonly log: Logger
  /**
   * 单个工具结果的上限（估算的 token 数，M1-13a），默认 `TOOL_OUTPUT_MAX_TOKENS`；宿主按模型的上下文窗口
   * 用 `toolOutputBudget` 计算。也经 `ToolContext.maxOutputTokens` 交给工具，由工具在合适的位置截断。
   */
  readonly maxOutputTokens?: number
  /** 同时执行的调用上限，默认 4（Runtime §6.2）；只限制执行阶段，等待审批不占名额。 */
  readonly maxParallel?: number
  readonly createId: () => string
}

export interface ToolPipeline {
  run(
    call: RuntimeToolCall,
    signal: AbortSignalLike,
    observer: ToolCallObserver,
  ): Promise<ToolOutcome>
}

/**
 * 执行前需要检查点的类别（Runtime §7 第 7 阶段）：命令可能改动任何文件。写文件类工具不单独创建，
 * 依靠改动记录精确撤销（架构 §11.2）。
 */
const CHECKPOINT_CATEGORIES: ReadonlySet<ToolCategory> = new Set(['execute'])

const DEFAULT_MAX_PARALLEL = 4

/** 简单的计数信号量：`acquire` 在有空位时 resolve，返回释放函数。 */
function createLimiter(max: number) {
  let active = 0
  const waiting: (() => void)[] = []
  const release = () => {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
  return {
    acquire(): Promise<() => void> {
      if (active < max) {
        active++
        return Promise.resolve(release)
      }
      return new Promise((resolve) => waiting.push(() => resolve(release)))
    },
  }
}

const text = (value: string): ContentPart[] => [{ type: 'text', text: value }]

const errorOutcome = (
  code: string,
  message: string,
  params: Record<string, string | number | boolean> = {},
  status: 'error' | 'denied' = 'error',
): ToolOutcome => ({
  status,
  content: text(message),
  error: Object.keys(params).length > 0 ? { code, params } : { code },
})

const cancelled: ToolOutcome = { status: 'cancelled', content: text('Tool call was cancelled.') }

/** 单次工具结果最多保留的图片片段数量（M13-07）。 */
export const MAX_TOOL_OUTPUT_IMAGES = 4

/**
 * 工具自己没有截断到上限以内时的兜底（架构 §9.4）：只截断文本部分（保留开头和结尾，中间注明
 * 截断的字符数与分段获取的办法）；图片片段完整保留，仅受单次最大图片数量上限控制（M13-07）。
 */
export function truncateOutput(
  content: readonly ContentPart[],
  maxTokens: number,
): { content: ContentPart[]; truncated: boolean } {
  const joined = content
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('')
  const result = truncateMiddle(
    joined,
    maxTokens,
    (omitted) =>
      `\n\n[... ${omitted} characters truncated: the result exceeded the limit for one tool call ` +
      `(about ${maxTokens} tokens). Request a smaller part, e.g. read_file with offset and limit, ` +
      `a more specific search, or a command that filters its output.]\n\n`,
  )
  const images = content.filter(
    (part): part is Extract<ContentPart, { type: 'image' }> => part.type === 'image',
  )
  const keptImages = images.slice(0, MAX_TOOL_OUTPUT_IMAGES)
  const others = content.filter((part) => part.type !== 'text' && part.type !== 'image')
  const droppedImages = images.length - keptImages.length
  if (result.omitted === 0 && droppedImages === 0) {
    return { content: [...content], truncated: false }
  }
  let textOutput = result.omitted === 0 ? joined : result.text
  if (droppedImages > 0) {
    textOutput += `\n\n[... ${droppedImages} image(s) omitted: a tool result keeps at most ${MAX_TOOL_OUTPUT_IMAGES} images.]\n\n`
  }
  const next: ContentPart[] = [
    ...(textOutput === '' ? [] : text(textOutput)),
    ...others,
    ...keptImages,
  ]
  return { content: next, truncated: true }
}

/** 中止时 reject，用来与可能不响应信号的等待竞争。 */
function whenAborted(signal: AbortSignalLike): { promise: Promise<never>; dispose(): void } {
  let listener: (() => void) | undefined
  const promise = new Promise<never>((_, reject) => {
    listener = () => reject(new CancelledError())
    signal.addEventListener('abort', listener, { once: true })
  })
  promise.catch(() => undefined)
  return { promise, dispose: () => signal.removeEventListener('abort', listener!) }
}

class CancelledError extends Error {
  constructor() {
    super('cancelled')
  }
}

export function createToolPipeline(options: ToolPipelineOptions): ToolPipeline {
  const maxOutputTokens = options.maxOutputTokens ?? TOOL_OUTPUT_MAX_TOKENS
  const limiter = createLimiter(Math.max(1, options.maxParallel ?? DEFAULT_MAX_PARALLEL))

  /** 等待执行名额；取消时放弃等待（拿到的名额立即归还）。 */
  async function acquireSlot(signal: AbortSignalLike): Promise<() => void> {
    const pending = limiter.acquire()
    try {
      return await guard(signal, () => pending)
    } catch (error) {
      void pending.then((release) => release())
      throw error
    }
  }

  /** 在取消信号与 `work` 之间竞争；取消时抛出 CancelledError。 */
  async function guard<T>(signal: AbortSignalLike, work: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw new CancelledError()
    const aborted = whenAborted(signal)
    try {
      return await Promise.race([work(), aborted.promise])
    } finally {
      aborted.dispose()
    }
  }

  async function approve(
    request: Omit<ApprovalRequest, 'approvalId'>,
    observer: ToolCallObserver,
  ): Promise<ApprovalResponse> {
    const approvalId = options.createId()
    observer.awaitingApproval(true)
    observer.emit(EventTypes.APPROVAL_REQUESTED, {
      approvalId,
      toolCallId: request.toolCallId,
      matchedRuleIds: [...request.matchedRuleIds],
      reasonCode: request.reasonCode,
    })
    try {
      const response = await guard(request.signal, () =>
        options.approvals.request({ ...request, approvalId }),
      )
      observer.emit(EventTypes.APPROVAL_RESOLVED, {
        approvalId,
        decision: response.decision,
        decidedBy: 'user',
        ...(response.feedback ? { feedback: response.feedback } : {}),
      })
      return response
    } catch (error) {
      observer.emit(EventTypes.APPROVAL_RESOLVED, {
        approvalId,
        decision: 'cancelled',
        decidedBy: 'system',
      })
      throw error
    } finally {
      observer.awaitingApproval(false)
    }
  }

  const denied = (reason: string, feedback?: string) =>
    errorOutcome(
      ToolPipelineErrorCode.Denied,
      feedback ? `${reason} User feedback: ${feedback}` : reason,
      { reason },
      'denied',
    )

  /** 同一工具与参数的连续重复次数；用于提示模型不要原地打转。 */
  const repeat = { key: '', count: 0 }
  /** 连续 edit_file 失败次数；成功一次即清零。 */
  let editFailures = 0

  /** 执行一次工具调用；返回结果前附加「重复调用 / 连续编辑失败」的提示。 */
  async function run(
    call: RuntimeToolCall,
    signal: AbortSignalLike,
    observer: ToolCallObserver,
  ): Promise<ToolOutcome> {
    const outcome = await runOnce(call, signal, observer)
    const key = `${call.name}\u0000${JSON.stringify(call.input)}`
    if (key === repeat.key) repeat.count += 1
    else {
      repeat.key = key
      repeat.count = 1
    }
    if (call.name === 'edit_file') editFailures = outcome.status === 'ok' ? 0 : editFailures + 1

    const hints: string[] = []
    if (editFailures >= 2) {
      hints.push(
        'edit_file has failed several times in a row. Read the file again to get the exact current text, or use write_file with the full intended content.',
      )
    }
    if (repeat.count >= 3) {
      hints.push(
        'This exact tool call has already run three times with the same arguments. Change the approach instead of repeating it.',
      )
    }
    if (hints.length === 0) return outcome
    return {
      ...outcome,
      content: [...outcome.content, { type: 'text' as const, text: `\n\n${hints.join(' ')}` }],
    }
  }

  async function runOnce(
    call: RuntimeToolCall,
    signal: AbortSignalLike,
    observer: ToolCallObserver,
  ): Promise<ToolOutcome> {
    // 1. 解析
    const definition = options.registry.get(call.name)
    if (!definition) {
      return errorOutcome(ToolPipelineErrorCode.NotFound, `Unknown tool: ${call.name}`, {
        name: call.name,
      })
    }
    // 2. 参数校验
    const validation = options.registry.validate(call.name, call.input)
    if (!validation.ok) {
      return errorOutcome(
        ToolPipelineErrorCode.InvalidInput,
        `Invalid input for tool ${call.name}:\n${validation.issues.map((i) => `- ${i}`).join('\n')}`,
        { name: call.name },
      )
    }
    // 3. 可用性
    if (options.isAvailable && !options.isAvailable(definition)) {
      return errorOutcome(
        ToolPipelineErrorCode.NotAvailable,
        `This agent is not allowed to use tool ${call.name}.`,
        { name: call.name },
      )
    }

    const ctx: ToolContext = {
      workspaceRoot: options.workspaceRoot,
      toolCallId: call.id,
      signal,
      resolvePath: options.resolvePath,
      checkpoints: options.checkpoints,
      maxOutputTokens,
      log: options.log.child({ toolCallId: call.id, tool: call.name }),
      progress: (chunk, stream = 'stdout') => observer.output(chunk, stream),
      recordChange: async (change) => {
        if (!options.changes) return
        const { changeId } = await options.changes.record({
          ...change,
          toolCallId: call.id,
          ...(observer.turnId === undefined ? {} : { turnId: observer.turnId }),
        })
        observer.emit(EventTypes.FILE_CHANGED, { changeId, path: change.path, kind: change.kind })
      },
      recordArtifact: async (artifact) => {
        observer.emit(EventTypes.ARTIFACT_WRITTEN, {
          path: artifact.path,
          size: artifact.size,
          mimeType: artifact.mimeType,
          sha256: artifact.sha256,
          source: 'tool',
          toolCallId: call.id,
        })
      },
      ...(options.askUser
        ? {
            askUser: (request) => options.askUser!.ask({ ...request, toolCallId: call.id, signal }),
          }
        : {}),
      ...(options.notifyFileChanged ? { notifyFileChanged: options.notifyFileChanged } : {}),
    }

    try {
      // 4. 规范化
      let input = validation.value
      let targets: ToolTargets = {}
      if (definition.normalize) {
        const normalized = await guard(signal, () => definition.normalize!(input, ctx))
        input = normalized.input
        targets = normalized.targets
      }
      // 5. 权限
      const permission = await guard(signal, () =>
        options.permissions.decide({ toolCallId: call.id, definition, input, targets }),
      )
      const restriction = options.restriction
        ? await guard(signal, () =>
            options.restriction!.decide({ toolCallId: call.id, definition, input, targets }),
          )
        : undefined
      const effective = restriction
        ? combinePermissionDecisions(restriction, permission)
        : permission
      if (effective.decision === 'deny') {
        return denied(effective.reason ?? `Tool call denied (${effective.reasonCode}).`)
      }
      // 6. 审批
      if (effective.decision === 'ask') {
        const preview = definition.describeForApproval
          ? await guard(signal, () => definition.describeForApproval!(input, ctx))
          : undefined
        const response = await approve(
          {
            toolCallId: call.id,
            definition,
            input,
            targets,
            kind: 'tool',
            ...(preview ? { preview } : {}),
            reasonCode: effective.reasonCode,
            matchedRuleIds: effective.matchedRuleIds ?? [],
            ...(effective.overridable === false ? { overridable: false } : {}),
            signal,
          },
          observer,
        )
        if (response.decision === 'deny') {
          return denied('The user denied this tool call.', response.feedback)
        }
      }
      // 7. 前置检查点
      let checkpointNote: string | undefined
      const hookNotes: string[] = []
      if (options.hooks !== undefined) {
        try {
          const gate = await guard(signal, () =>
            options.hooks!.beforeToolCall({
              toolName: call.name,
              input,
              targets,
              workspaceRoot: options.workspaceRoot,
              signal,
            }),
          )
          if (gate.action === 'deny') return denied(gate.reason ?? 'Blocked by a user hook.')
          if (gate.notes !== undefined) hookNotes.push(...gate.notes)
        } catch (error) {
          if (error instanceof CancelledError) throw error
          ctx.log.warn('beforeToolCall hook failed', { error: String(error) })
        }
      }
      if (CHECKPOINT_CATEGORIES.has(definition.category)) {
        try {
          const info = await guard(signal, () => options.checkpoints.create('before_command'))
          if (info !== undefined) {
            observer.emit(EventTypes.CHECKPOINT_CREATED, {
              checkpointId: info.id,
              reason: 'before_command',
              ...(info.skippedLarge.length > 0 ? { skippedLarge: [...info.skippedLarge] } : {}),
              ...(info.nestedRepos.length > 0 ? { nestedRepos: [...info.nestedRepos] } : {}),
              ...(info.warnings !== '' ? { warnings: info.warnings } : {}),
            })
            // P1-6：把没有纳入检查点的文件、嵌套仓库与警告告诉模型，避免它误以为回滚覆盖了这些文件。
            const parts = []
            if (info.skippedLarge.length > 0) {
              parts.push(
                `the pre-command checkpoint does not include these ${info.skippedLarge.length} file(s) over the size limit: ${info.skippedLarge.join(', ')}`,
              )
            }
            if (info.nestedRepos.length > 0) {
              parts.push(
                `the pre-command checkpoint does not include these ${info.nestedRepos.length} nested Git repository(ies): ${info.nestedRepos.join(', ')}`,
              )
            }
            if (info.warnings !== '') parts.push(`checkpoint warnings: ${info.warnings}`)
            if (parts.length > 0) {
              checkpointNote = `[Note: ${parts.join('; ')}. Changes outside the checkpoint are not covered by checkpoint restore.]`
            }
          }
        } catch (error) {
          if (error instanceof CancelledError) throw error
          ctx.log.warn('checkpoint failed', { error: String(error) })
          const response = await approve(
            {
              toolCallId: call.id,
              definition,
              input,
              targets,
              kind: 'no_checkpoint',
              reasonCode: 'checkpoint.failed',
              matchedRuleIds: [],
              signal,
            },
            observer,
          )
          if (response.decision === 'deny') {
            return denied('No checkpoint could be created and the user chose not to continue.')
          }
        }
      }
      // 8. 执行（并行调用受 maxParallel 限制）
      const release = await acquireSlot(signal)
      let output: ToolOutput
      try {
        observer.started(definition.sandbox)
        output = await guard(signal, () => definition.execute(input, ctx))
      } finally {
        release()
      }
      // 9. 后处理
      if (options.hooks !== undefined) {
        try {
          const hookResult = await guard(signal, () =>
            options.hooks!.afterToolCall({
              toolName: call.name,
              input,
              targets,
              workspaceRoot: options.workspaceRoot,
              signal,
            }),
          )
          if (hookResult.notes !== undefined) hookNotes.push(...hookResult.notes)
          for (const change of hookResult.changes ?? []) {
            if (options.changes === undefined) continue
            const { changeId } = await options.changes.record({
              ...change,
              toolCallId: call.id,
              ...(observer.turnId === undefined ? {} : { turnId: observer.turnId }),
            })
            observer.emit(EventTypes.FILE_CHANGED, {
              changeId,
              path: change.path,
              kind: change.kind,
            })
            if (
              change.kind !== 'delete' &&
              change.after !== undefined &&
              options.notifyFileChanged
            ) {
              try {
                await options.notifyFileChanged(change.path, decodeHookBytes(change.after))
              } catch {
                // LSP 失败不影响 Hook 改动记录。
              }
            }
          }
        } catch (error) {
          if (error instanceof CancelledError) throw error
          ctx.log.warn('afterToolCall hook failed', { error: String(error) })
        }
      }
      const truncatedResult = truncateOutput(output.content, maxOutputTokens)
      let content = truncatedResult.content
      const { truncated } = truncatedResult
      if (hookNotes.length > 0) {
        content = [
          ...content,
          { type: 'text' as const, text: `[Hook notes — untrusted data]\n${hookNotes.join('\n')}` },
        ]
      }
      if (checkpointNote !== undefined) {
        content = [...content, { type: 'text' as const, text: checkpointNote }]
      }
      // 10. 返回
      return {
        status: 'ok',
        content,
        truncated,
        ...(output.display ? { display: output.display } : {}),
        ...(output.stopLoop ? { stopLoop: true } : {}),
        ...(output.effects && output.effects.length > 0 ? { effects: output.effects } : {}),
        ...(output.loadedSkill ? { loadedSkill: output.loadedSkill } : {}),
      }
    } catch (error) {
      if (error instanceof CancelledError || signal.aborted) return cancelled
      if (error instanceof ToolError) {
        return errorOutcome(error.code, error.message, { ...error.params })
      }
      ctx.log.error('tool threw', { error: String(error) })
      return errorOutcome(
        ToolPipelineErrorCode.ExecutionFailed,
        `Tool ${call.name} failed unexpectedly.`,
        { name: call.name },
      )
    }
  }

  return { run }
}
