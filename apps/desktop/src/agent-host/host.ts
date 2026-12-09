/**
 * agent 宿主（M0-14，ADR-0003、ADR-0004，架构 §8.4，Runtime §13）：主进程 `HostForMain` 接口的实现。
 *
 * - `host.init`：用注入的运行时创建 `RunSupervisor` 与运行；带 `resume` 时恢复已有运行（以历史
 *   重建运行时会话，不发出 `run.created`；记录的运行中状态按中断处理）。
 * - `host.prompt`：交给运行排队执行，立即返回；一轮的结果以事件回传。
 * - `host.abort`：中止当前轮次（发出 `turn.aborted`）。
 * - `host.shutdown`：中止进行中的轮次（`turn.aborted`，原因 `shutdown`），回复后退出进程。
 *   运行不释放：下次启动宿主时由主进程以 `resume` 继续同一个运行。
 * - `host.heartbeat`：回复当前时间。
 * 运行发出的事件以 `host.event` 原样转发，seq 由主进程分配。
 *
 * 工具（M1-11a）：`host.init` 时由 `registerTools` 注册内置工具，交给工具流水线执行（Runtime §7）：
 * - 权限：`permissions` 按 `host.init` 下发的规则（省略时为“询问”模式的预设）与强制拦截判定；
 *   `host.permissions.update` 替换规则，审批时“始终允许”生成的规则立即加入；
 * - 审批：经 `host.approval.request` 请主进程转给界面（`approval-gate.ts`）；
 * - 改动记录：经 `changes.record` 交给主进程（`change-recorder.ts`）；
 * - 检查点（M1-12b）：`host.init` 带 `checkpoints` 且注入了 `openCheckpoints` 时，每轮开始与执行命令前
 *   在项目的影子仓库中创建（`checkpoints.ts`）；否则不创建。
 *
 * 系统提示词（M1-13b，M3-02，M3-07）：`buildSystemPrompt` 组装基础提示词、`host.init` 的自定义说明与环境信息
 * （操作系统、`registerTools` 给出的 shell、工作区、当前日期）。每轮开始再向主进程要一次 `AGENTS.md` 和技能索引，
 * 换上这一轮的系统提示词。固定加载的技能正文一并注入，过长时截断。主进程没有这些接口时（测试）跳过，不记日志。
 *
 * 运行时与模型解析由入口注入，M1 换成 pi 适配器时这里不改。不依赖 Electron。
 */
import {
  createAgentPathGuard,
  createPermissionEngine,
  createRunSupervisor,
  createToolPipeline,
  createToolRegistry,
  combinePermissionGates,
  DEFAULT_PERMISSION_GUARDS,
  DELEGATE_RESULT_INSTRUCTION,
  DelegationErrorCode,
  DelegationSession,
  delegateToolSpec,
  normalizeMcpTool,
  PermissionReasonCode,
  resolveDelegationPolicy,
  resolveDelegationWorkspace,
  REVIEW_LOOP_DEFAULT_MAX_ROUNDS,
  REVIEW_VERDICT_SCHEMA,
  ReviewLoopInput,
  reviewLoopToolSpec,
  RunPipelineInput,
  encodeDelegateSummaryForUi,
  runDelegation,
  runPipelineToolSpec,
  runReviewLoop,
  runTeamPipeline,
  validatePipelineStages,
  presetRules,
  buildSystemPrompt,
  buildRunSnapshot,
  operatingSystemName,
  toolSelected,
  toolOutputBudget,
  isTaskListTool,
  PLAN_MODE_DENY_REASON,
  PlanModeReasonCode,
  planModeGuard,
  planToolVisible,
  registerAskUserTool,
  registerForgetTool,
  registerPlanTools,
  registerRecallTool,
  registerRememberTool,
  registerTaskListTools,
  registerUpdateMemoryTool,
  REMEMBER_TOOL,
  FORGET_TOOL,
  UPDATE_MEMORY_TOOL,
  RECALL_TOOL,
  PROPOSE_PLAN_TOOL,
  ASK_USER_TOOL,
  sandboxGuard,
  taskListToolVisible,
  type AgentRunHandle,
  type AgentRuntime,
  type DelegationChain,
  type DelegationTarget,
  type Logger,
  type ModelCallSnapshot,
  type PermissionGate,
  type PermissionGuard,
  type RetryPolicy,
  type ResolvedModel,
  type RunContext,
  type RunSupervisor,
  type ToolCheckpoints,
  ToolError,
  ToolErrorCode,
  type JsonSchema,
  type ToolRegistry,
} from '@cairn/core'
import {
  createEndpoint,
  HostForMain,
  MainForHost,
  RpcError,
  type ActiveGoal,
  type ActivePlan,
  type ActiveTaskList,
  type AgentDefinition,
  type DelegateChanges,
  DELEGATE_SUMMARY_MAX_CHARS,
  DELEGATE_TASK_MAX_CHARS,
  DelegateInput,
  type HostModelConfig,
  type McpToolExposure,
  type MemoryScope,
  type RunAgentRef,
  type ModelRef,
  type RunSnapshotMemory,
  type PermissionMode,
  type PermissionRule,
  type RpcChannel,
  type RpcEndpoint,
  type SandboxCapability,
  type SandboxExecution,
  type SandboxPolicy,
  type SandboxUnavailableBehavior,
  type ShellPreference,
  type SkillCatalogEntry,
  TASK_BRIEF_CONTEXT_MAX_CHARS,
  type TaskItem,
  type TaskItemUpdateStatus,
  sandboxExecution,
} from '@cairn/protocol'
import { SKILL_PIN_MAX_CHARS } from '@cairn/skills'
import {
  createAgentTools,
  createLoadSkillTool,
  createPathResolver,
  createStartCommandTool,
} from '@cairn/tools'
import { createHostApprovalGate } from './approval-gate.js'
import { createHostQuestionGate } from './question-gate.js'
import { createHostCheckpoints, type OpenShadowRepo } from './checkpoints.js'
import { createHostChangeRecorder } from './change-recorder.js'
import { registerScheduleToolsFromEndpoint } from './schedule-host.js'

export const AgentHostErrorCode = {
  /** 尚未收到 `host.init`，或重复初始化。 */
  NotInitialized: 'host.not_initialized',
  AlreadyInitialized: 'host.already_initialized',
} as const

/**
 * 同一会话的并发运行上限（M4-13）：一个根运行加委派的子运行。
 * 超出时新的根运行排队；子运行由委派策略约束，不排队（见 `RunSupervisorOptions.maxRuns`）。
 */
export const DEFAULT_MAX_RUNS = 8

/**
 * 宿主等待 MCP 工具调用的上限（MCP 客户端默认 60 秒）。必须大于客户端超时，
 * 否则宿主会在 30 秒的 RPC 默认超时处先失败，主进程的调用继续跑完却没人接收。
 */
const MCP_HOST_CALL_TIMEOUT_MS = 65_000

/** `host.init` 带来的凭据（M1-03b）。 */
export interface HostCredential {
  readonly apiKey: string
}

/** 一次初始化所用的运行时与模型。 */
export interface HostRuntime {
  readonly runtime: AgentRuntime
  readonly model: ResolvedModel
}

/** `host.delegate` 解析出的目标（M4-02）；凭据只在宿主内存中使用。 */
interface DelegatedTarget {
  readonly definition: AgentDefinition
  readonly model: ModelRef
  readonly credential?: { readonly apiKey: string } | undefined
  readonly modelConfig?: HostModelConfig | undefined
  readonly permissionRules: readonly PermissionRule[]
  readonly skills: readonly SkillCatalogEntry[]
  readonly mcpTools: readonly McpToolExposure[]
  readonly workspace: 'shared' | 'isolated'
}

/** 子运行使用的工作区（M4-08）：共享父工作区，或主进程创建的隔离副本。 */
interface DelegatedWorkspace {
  readonly path: string
  readonly checkpoints: ToolCheckpoints
  /** 嵌套委派的基线影子仓库；省略时主进程按会话解析。 */
  readonly gitDir?: string
}

export interface AgentHostOptions {
  readonly channel: RpcChannel
  /**
   * 按 `host.init` 的模型、凭据与模型配置创建运行时（`runtime-select.ts`）。凭据只在内存中使用。
   */
  readonly createRuntime: (
    model: ModelRef,
    credential: HostCredential | undefined,
    modelConfig: HostModelConfig | undefined,
  ) => HostRuntime | Promise<HostRuntime>
  /** 退出进程（`host.shutdown` 回复之后调用）。 */
  readonly exit: (code: number) => void
  /** 轮次、步骤、消息的 id；必须全局唯一（同一运行跨宿主重启也不能重复）。 */
  readonly createId: () => string
  readonly now?: () => number
  /** 权限规则中的路径与命令是否不区分大小写（Windows）。默认 false。 */
  readonly caseInsensitive?: boolean
  /**
   * 注册工作区可用的工具（M1-11a）；省略或没有注册工具时运行不带工具。可以返回工具的环境信息
   * （`run_command` 使用的 shell），写入系统提示词（M1-13b）。`shell` 是设置中的 shell 偏好（M2-09）。
   */
  readonly registerTools?: (
    registry: ToolRegistry,
    workspacePath: string,
    shell: ShellPreference,
    sandbox?: HostSandboxConfig,
    artifactsDir?: string,
  ) => void | ToolEnvironment | Promise<void | ToolEnvironment>
  /** 操作系统（`process.platform` 的值），写入系统提示词；默认当前进程的。 */
  readonly platform?: string
  /** 打开项目的影子仓库（M1-12b，`@cairn/checkpoint` 的 `openShadowRepo`）；省略时不创建检查点。 */
  readonly openCheckpoints?: OpenShadowRepo
  /** 工具流水线的日志，默认不记录。 */
  readonly log?: Logger
  /** 模型请求的重试策略（M1-14a），默认 `DEFAULT_RETRY_POLICY`。 */
  readonly retry?: RetryPolicy
  /** 同一会话的并发运行上限（M4-13），默认 `DEFAULT_MAX_RUNS`。 */
  readonly maxRuns?: number
  /** 名额已满时子运行可临时占用的溢出名额（M4-13），默认 8。 */
  readonly maxOverflowRuns?: number
  /** 记录异常（如排队的输入执行失败）。 */
  readonly onError?: (error: unknown) => void
}

/** 工具的环境信息（M1-13b）。 */
export interface ToolEnvironment {
  /** `run_command` 使用的 shell（`describeShell`）。 */
  readonly shell?: string
}

/** `host.init` 下发的命令沙箱配置（M5-04）：策略、能力与不可用时的行为。 */
export interface HostSandboxConfig {
  readonly policy: SandboxPolicy
  readonly capability: SandboxCapability
  readonly unavailable: SandboxUnavailableBehavior
  readonly appContainerName?: string | undefined
  /**
   * 沙箱里的子进程起不来时调用（M5-04）：把沙箱标记为不可用，让权限守卫按设置拒绝或要求
   * 审批后在沙箱外运行，而不是让每条命令都以 `0xC0000142` 失败。
   */
  readonly onUnusable?: (() => void) | undefined
}

/**
 * 只读 Agent 强制只读沙箱（M5-04）：根运行与委派子运行共用同一规则，
 * 不能靠权限预设或父运行的写入档位放宽。
 */
function sandboxFor(
  sandbox: HostSandboxConfig | undefined,
  definition: AgentDefinition | undefined,
): HostSandboxConfig | undefined {
  if (!sandbox || definition?.permissions !== 'read-only') return sandbox
  return { ...sandbox, policy: { ...sandbox.policy, profile: 'read-only' } }
}

/** 固定加载的正文过长时截断，其余仍可由 `load_skill` 读取。 */
function pinnedSkillBody(body: string): string {
  const chars = [...body]
  if (chars.length <= SKILL_PIN_MAX_CHARS) return body
  return `${chars.slice(0, SKILL_PIN_MAX_CHARS).join('')}\n\n[Truncated: this pinned skill is longer than 32 KB. Call load_skill to read the rest.]`
}

/** 本地日期 `YYYY-MM-DD`。 */
function localDate(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export interface AgentHost {
  readonly endpoint: RpcEndpoint<typeof HostForMain, typeof MainForHost>
  /** 工具调用的权限判定（M1-10c），使用 `host.init` 下发的规则。 */
  readonly permissions: PermissionGate
}

const noop = () => undefined
const silentLogger: Logger = {
  level: 'error',
  setLevel: noop,
  isEnabled: () => false,
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  child: () => silentLogger,
}

/** 没有配置检查点：不创建，流水线与运行照常进行。 */
const NO_CHECKPOINTS: ToolCheckpoints = { create: () => Promise.resolve(undefined) }

export function createAgentHost(options: AgentHostOptions): AgentHost {
  const now = options.now ?? Date.now
  const onError = (error: unknown) => options.onError?.(error)
  const endpoint = createEndpoint(options.channel, { local: HostForMain, remote: MainForHost })
  const shutdown = new AbortController()
  let supervisor: RunSupervisor | undefined
  let run: AgentRunHandle | undefined
  /** 工具调用 id → 工具名：`tool.started` 不带名字，自动进度据此判断是否是工作类工具。 */
  const requestedToolNames = new Map<string, string>()
  let initializing = false
  let permissionRules: readonly PermissionRule[] = presetRules('ask')
  /**
   * 当前的权限模式（ADR-0048）：`host.init` 与 `host.permissions.update` 下发。“完全访问”跳过强制
   * 拦截，但计划模式仍然只读。
   */
  let permissionMode: PermissionMode = 'ask'
  const fullAccess = () => permissionMode === 'full-access'
  /** 完全访问时跳过这道守卫；计划模式的守卫不经过这里。 */
  const unlessFullAccess =
    (guard: PermissionGuard): PermissionGuard =>
    (request) =>
      fullAccess() ? undefined : guard(request)
  const unlessFullAccessAll = (guards: readonly PermissionGuard[]): PermissionGuard[] =>
    guards.map(unlessFullAccess)
  /**
   * 完全访问下连保存的“询问”规则也不再生效（否则仍会弹审批）；“拒绝”规则仍然保留。
   */
  const rulesForDecision = (): readonly PermissionRule[] =>
    fullAccess() ? permissionRules.filter((rule) => rule.effect !== 'ask') : permissionRules
  /**
   * 当前正在执行的这一轮是不是计划模式（M3-05）。权限拦截读它，轮次结束后清掉。
   *
   * P1-10：引擎把 `host.prompt` 的输入按 FIFO 串行执行，这里维护同序的模式队列——
   * 队头是当前正在执行的轮。原来用宿主级单布尔，任何一轮的 `.finally` 都会无条件清掉标志：
   * 排队输入时，上一轮结算会把已排队的计划轮切成普通模式（写类工具因此可见），
   * 反过来后到的普通轮也会提前解除正在运行的计划轮的只读拦截。
   */
  let planTurn = false
  const planTurnQueue: boolean[] = []
  /** 一轮入队：队列为空（立即开始执行）时当场生效，否则等它排到队头。 */
  const pushPlanTurn = (isPlan: boolean): void => {
    planTurnQueue.push(isPlan)
    if (planTurnQueue.length === 1) planTurn = isPlan
  }
  /** 一轮结算（对应 send 的 promise 落定）：推进到下一轮；队列空时回到普通模式。 */
  const advancePlanTurn = (): void => {
    planTurnQueue.shift()
    planTurn = planTurnQueue[0] ?? false
  }
  /**
   * 每轮用户消息的文本（M10-03）：`prepareTurn` 在主进程读记忆时用它做按需召回。
   * 与 `planTurnQueue` 同序推进：FIFO 排队时每一轮能取到自己的输入。
   */
  const turnQueries: string[] = []
  /** 本 turn 实际注入的记忆（M10-04），随模型调用写进检查器快照。 */
  let turnMemory: RunSnapshotMemory | undefined
  const promptQuery = (
    content: readonly { readonly type: string; readonly text?: string }[],
  ): string =>
    content
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join(' ')
      .trim()
  const advanceTurnQuery = (): void => {
    turnQueries.shift()
  }
  /**
   * 正在执行的已批准计划。下一次 `host.prompt` 会换掉或清掉。
   */
  let activePlan: ActivePlan | undefined
  /** 当前目标（ADR-0047），只用于逐轮系统提示词；引导不改变它。 */
  let activeGoal: ActiveGoal | undefined
  /** 本会话未关闭的待办列表（ADR-0038）。下一次 `host.prompt` 用主进程的投影覆盖。 */
  let taskLists: ActiveTaskList[] = []
  /**
   * 共享写入锁（M4-08）：同一会话同一时刻只允许一个写入类子运行修改父工作区。宿主按会话创建，
   * 因此内存中的队列就够用；隔离工作区不受这个锁限制，可以并行。
   */
  let sharedWriteTail: Promise<void> = Promise.resolve()
  const acquireSharedWrite = (): Promise<() => void> => {
    let release!: () => void
    const mine = new Promise<void>((resolve) => (release = resolve))
    const previous = sharedWriteTail
    sharedWriteTail = previous.then(() => mine)
    return previous.then(() => () => release())
  }
  /** 根运行的 Agent 定义；路径守卫在 `host.init` 拿到定义后才生效。 */
  let agentDefinition: AgentDefinition | undefined
  let rootPathGuard: PermissionGuard = () => undefined
  /** 可委派目标的权限模式（M4-03）：委派给写入类 Agent 默认需要审批。 */
  const delegationTargetModes = new Map<string, PermissionMode>()
  const delegationApprovalGuard: PermissionGuard = (request) => {
    if (request.definition.name !== 'delegate') return undefined
    const input = request.input as { readonly agent?: unknown } | null
    const agent = input && typeof input.agent === 'string' ? input.agent : undefined
    const mode = agent === undefined ? undefined : delegationTargetModes.get(agent)
    if (mode === undefined || mode === 'read-only') return undefined
    return { effect: 'ask', reasonCode: PermissionReasonCode.DelegationTarget }
  }
  /**
   * 引擎的强制拦截（不含沙箱守卫）。沙箱守卫按运行单元加入（P2-6）：
   * 根运行的单元在 `host.init` 时并进 `rootPermissions`，子运行的单元并进它自己的引擎。
   */
  const mandatoryGuards: readonly PermissionGuard[] = [
    planModeGuard(() => planTurn),
    // 计划轮对 MCP 第三方工具的加固（P0-3）：类别来自用户可改的 MCP 配置，不作为安全属性。
    // 计划轮只允许声明为 read、且本次调用没有命令目标的 MCP 工具。
    (request) =>
      planTurn &&
      request.definition.source.kind === 'mcp' &&
      (request.definition.category !== 'read' || request.targets.command !== undefined)
        ? {
            effect: 'deny',
            reasonCode: PlanModeReasonCode,
            reason: PLAN_MODE_DENY_REASON,
          }
        : undefined,
    // 待办列表工具与兼容别名类别是 `read`，只靠 visibleSpecs 隐藏不够：计划轮直接拒绝执行。
    (request) =>
      planTurn && isTaskListTool(request.definition.name)
        ? {
            effect: 'deny',
            reasonCode: PlanModeReasonCode,
            reason: PLAN_MODE_DENY_REASON,
          }
        : undefined,
    // 完全访问跳过其余强制拦截：危险命令、敏感文件、沙箱、委派与 Agent 路径白名单。
    ...unlessFullAccessAll([
      ...DEFAULT_PERMISSION_GUARDS,
      delegationApprovalGuard,
      (request) => rootPathGuard(request),
    ]),
  ]
  const permissions = createPermissionEngine({
    rules: rulesForDecision,
    guards: mandatoryGuards,
    ...(options.caseInsensitive !== undefined ? { caseInsensitive: options.caseInsensitive } : {}),
  })

  /**
   * 根运行的权限门（P2-6）：初始化后 = 引擎 + 根运行的沙箱单元。`host.permissions` 与根流水线
   * 都走这个门；委派时传给子运行的 parentGate 是上面的纯引擎，根沙箱状态不会漏到子运行。
   */
  let activeRootGate: PermissionGate = permissions
  const rootGate: PermissionGate = {
    decide: (request) => activeRootGate.decide(request),
  }

  const requireRun = () => {
    if (!run) throw new RpcError(AgentHostErrorCode.NotInitialized)
    return run
  }

  /**
   * 工具成功后同步内存镜像（ADR-0038），使同一轮里的后续调用按最新列表校验。
   * 跨轮的正确性由主进程每次 `host.prompt` 发来的投影快照保证。
   */
  const createTaskList = (list: ActiveTaskList): void => {
    if (!taskLists.some((entry) => entry.listId === list.listId)) taskLists = [...taskLists, list]
  }
  const reviseTaskItems = (listId: string, items: readonly TaskItem[]): void => {
    taskLists = taskLists.map((list) => {
      if (list.listId !== listId) return list
      const previous = new Map(list.items.map((item) => [item.itemId, item]))
      return {
        ...list,
        items: items.map((item) => {
          const prior = previous.get(item.itemId)
          return {
            itemId: item.itemId,
            title: item.title,
            status: prior?.status ?? 'pending',
            ...(prior?.note ? { note: prior.note } : {}),
          }
        }),
      }
    })
  }
  const updateTaskItem = (
    listId: string,
    itemId: string,
    status: TaskItemUpdateStatus,
    note: string | undefined,
  ): void => {
    taskLists = taskLists.map((list) =>
      list.listId === listId
        ? {
            ...list,
            items: list.items.map((item) => {
              if (item.itemId === itemId) {
                return {
                  ...item,
                  status,
                  ...(note ? { note } : item.note ? { note: item.note } : {}),
                }
              }
              // 一张列表最多一项进行中：开始新项或完成另一项时，旧的进行中项退回未开始。
              if (
                (status === 'in_progress' || status === 'done' || status === 'skipped') &&
                item.status === 'in_progress'
              ) {
                return { ...item, status: 'pending' as const }
              }
              return item
            }),
          }
        : list,
    )
  }

  /** 不触发自动进度的工具：列表/计划维护、提问与记忆，不算工作开始。 */
  const NON_WORK_TOOLS: ReadonlySet<string> = new Set([
    ASK_USER_TOOL,
    REMEMBER_TOOL,
    FORGET_TOOL,
    UPDATE_MEMORY_TOOL,
    RECALL_TOOL,
    PROPOSE_PLAN_TOOL,
  ])

  const hasUnfinishedItems = (list: ActiveTaskList): boolean =>
    list.items.some((item) => item.status === 'pending' || item.status === 'in_progress')

  /** 与 `progressTaskList` 一致：执行中的计划列表优先，否则最近一份仍有未完成项的临时列表。 */
  const autoProgressList = (): ActiveTaskList | undefined => {
    const plan = activePlan
    if (plan) {
      const list = taskLists.find(
        (entry) => entry.source === 'plan' && entry.planId === plan.planId,
      )
      if (list && hasUnfinishedItems(list)) return list
    }
    for (let index = taskLists.length - 1; index >= 0; index -= 1) {
      const list = taskLists[index]!
      if (list.source === 'ad_hoc' && hasUnfinishedItems(list)) return list
    }
    return undefined
  }

  /**
   * 模型开始一个工作类工具时，把列表里的第一个未开始项标为进行中并发出真实事件（ADR-0038）。
   * 弱模型常把进度攒到最后才报 done；这里按「第一项未完成项就是当前项」推进，状态会持久化，
   * 不是只改界面。列表里已有进行中的项时不重复标记。
   */
  const autoStartTaskItem = (toolName: string): void => {
    const activeRun = run
    if (!activeRun || isTaskListTool(toolName) || NON_WORK_TOOLS.has(toolName)) return
    const list = autoProgressList()
    if (!list || list.items.some((item) => item.status === 'in_progress')) return
    const next = list.items.find((item) => item.status === 'pending')
    if (!next) return
    updateTaskItem(list.listId, next.itemId, 'in_progress', undefined)
    activeRun.emitEvent('tasklist.item.updated', {
      listId: list.listId,
      itemId: next.itemId,
      status: 'in_progress',
    })
  }

  endpoint.handle('host.init', async (init) => {
    if (initializing || run) throw new RpcError(AgentHostErrorCode.AlreadyInitialized)
    initializing = true
    if (init.permissionMode) permissionMode = init.permissionMode
    if (init.permissionRules) permissionRules = init.permissionRules
    /**
     * 计划模式与只读 Agent 强制只读沙箱（M5-04）：权限预设已经拒绝写入类调用，这里是第二层，
     * 不能靠用户把预设改成“自动”而放宽。
     */
    const effectiveSandbox = sandboxFor(init.sandbox, init.agentDefinition)
    /**
     * P2-6：沙箱可用性按运行记录。根运行与每个委派子运行各持一份「单元」——
     * 守卫与 `onUnusable` 回调共享同一份可用性，谁的沙箱起不来（子进程加载阶段就退出，
     * M5-04）只降级谁自己：权限守卫随即按设置拒绝或要求审批后在沙箱外运行，根运行与其他
     * 子运行不受影响。只改这一次运行内的状态，不改设置。
     */
    const sandboxUnit = (
      config: HostSandboxConfig,
    ): { readonly guard: PermissionGuard; readonly config: HostSandboxConfig } => {
      let available = config.capability.available
      const guard: PermissionGuard = unlessFullAccess(
        sandboxGuard(() => ({
          supported: config.capability.supported,
          available,
          unavailable: config.unavailable,
          profile: config.policy.profile,
        })),
      )
      return {
        guard,
        config: {
          ...config,
          onUnusable: () => {
            available = false
          },
        },
      }
    }
    const rootSandbox = effectiveSandbox ? sandboxUnit(effectiveSandbox) : undefined
    /** 根运行的权限门 = 引擎 + 根沙箱单元；`host.permissions` 与根流水线用它。 */
    const rootPermissions = rootSandbox
      ? createPermissionEngine({
          rules: rulesForDecision,
          guards: [...mandatoryGuards, rootSandbox.guard],
          ...(options.caseInsensitive !== undefined
            ? { caseInsensitive: options.caseInsensitive }
            : {}),
        })
      : permissions
    activeRootGate = rootPermissions
    const sandboxExecutionInfo: SandboxExecution | undefined = effectiveSandbox
      ? sandboxExecution(effectiveSandbox.policy, effectiveSandbox.capability)
      : undefined
    const checkpoints =
      init.checkpoints && options.openCheckpoints
        ? createHostCheckpoints({
            gitDir: init.checkpoints.gitDir,
            ref: init.checkpoints.ref,
            workTree: init.workspacePath,
            open: options.openCheckpoints,
            ...(init.git
              ? { gitBinary: init.git.binary, ...(init.git.env ? { gitEnv: init.git.env } : {}) }
              : {}),
            onError,
          })
        : NO_CHECKPOINTS
    const { runtime, model } = await options.createRuntime(
      init.model,
      init.credential,
      init.modelConfig,
    )
    const registry = createToolRegistry()
    const toolEnvironment =
      (init.artifactsDir !== undefined
        ? await options.registerTools?.(
            registry,
            init.workspacePath,
            init.shell ?? 'auto',
            effectiveSandbox ? rootSandbox?.config : undefined,
            init.artifactsDir,
          )
        : effectiveSandbox
          ? await options.registerTools?.(
              registry,
              init.workspacePath,
              init.shell ?? 'auto',
              rootSandbox?.config,
            )
          : await options.registerTools?.(registry, init.workspacePath, init.shell ?? 'auto')) ?? {}
    const hasBuiltinTools = registry.list().length > 0
    /** Agent 定义（M3-11）：决定这一份运行的指令、工具选择与上下文策略。 */
    agentDefinition = init.agentDefinition
    rootPathGuard = createAgentPathGuard(agentDefinition?.pathPolicy, {
      ...(options.caseInsensitive !== undefined
        ? { caseInsensitive: options.caseInsensitive }
        : {}),
    })
    /** 注册 MCP 工具代理（根运行与委派子运行共用）。 */
    const registerMcpToolsInto = (
      target: ToolRegistry,
      tools: readonly McpToolExposure[],
    ): void => {
      for (const tool of tools) {
        if (target.get(tool.name)) {
          onError(new Error(`MCP tool name conflicts with a builtin tool: ${tool.name}`))
          continue
        }
        target.register({
          name: tool.name,
          description: tool.description || `MCP tool ${tool.originalName}`,
          inputSchema: tool.inputSchema,
          category: tool.category,
          source: { kind: 'mcp', serverId: tool.serverId },
          trust: 'third-party',
          // MCP 工具没有内置的目标规范化：从参数中提取路径 / 命令目标，交给敏感文件、危险命令等
          // 守卫判定（P0-3）。提取是保守的，宁可多一次询问，不能漏掉真实目标。
          normalize: normalizeMcpTool(tool.inputSchema),
          async execute(input, ctx) {
            const result = await endpoint
              .request(
                'host.mcp.call',
                {
                  serverId: tool.serverId,
                  toolName: tool.originalName,
                  input: input as Record<string, unknown>,
                  maxOutputTokens: ctx.maxOutputTokens,
                },
                { timeoutMs: MCP_HOST_CALL_TIMEOUT_MS },
              )
              .catch((error: unknown) => {
                if (!(error instanceof RpcError)) throw error
                // 把主进程保留的具体原因（mcp.call_failed / mcp.timeout 等）交给模型与界面。
                const detail = error.params?.['detail']
                throw new ToolError(
                  error.code,
                  typeof detail === 'string' && detail !== '' ? detail : error.code,
                  error.params ?? {},
                )
              })
            if (result.isError) {
              throw new ToolError(ToolErrorCode.ExecutionFailed, result.text)
            }
            return { content: [{ type: 'text', text: result.text }] }
          },
        })
      }
    }
    const visibleSpecs = (mode: 'normal' | 'plan', executing: boolean) =>
      registry.specs(
        (definition) =>
          planToolVisible(definition.name, mode, executing) &&
          taskListToolVisible(definition.name, mode, executing) &&
          // 计划轮不写记忆：这一轮只读并提出计划。
          (definition.name !== REMEMBER_TOOL || mode === 'normal') &&
          toolSelected(agentDefinition?.tools, definition),
      )
    registerMcpToolsInto(registry, init.mcpTools ?? [])
    /** 本轮启用的技能。`prepareTurn` 每轮替换，`load_skill` 按名称读取。 */
    const skillCatalog: SkillCatalogEntry[] = []
    /** 技能目录只读。与 `skillCatalog` 一起每轮更新。 */
    const readOnlyRoots: string[] = []
    if (hasBuiltinTools) {
      registry.register(
        createStartCommandTool({
          start: (input) => {
            return endpoint.request('host.command.start', {
              ...input,
              runId: run?.runId ?? init.runId,
            })
          },
          ...(effectiveSandbox ? { sandbox: effectiveSandbox.policy } : {}),
          ...(sandboxExecutionInfo ? { execution: sandboxExecutionInfo } : {}),
        }),
      )
      registry.register(
        createLoadSkillTool(() =>
          skillCatalog.map((skill) => ({
            name: skill.name,
            description: skill.description,
            sha256: skill.sha256,
            body: skill.body,
            hasScripts: skill.hasScripts,
            files: skill.files,
            ...(skill.filesTruncated ? { filesTruncated: true as const } : {}),
          })),
        ),
      )
      // Agent 管理工具：只给交互式根运行。委派子运行与无人值守运行不暴露写入口。
      if (init.mode === 'interactive') {
        for (const tool of createAgentTools({
          list: (input) => endpoint.request('host.agent.list', input),
          get: (input) => endpoint.request('host.agent.get', input),
          create: (input) => endpoint.request('host.agent.create', input),
          update: (input) => endpoint.request('host.agent.update', input),
          delete: (input) => endpoint.request('host.agent.delete', input),
        })) {
          registry.register(tool)
        }
      }
    }

    /** 转交主进程写入记忆（M7-03）：拒绝原因（策略或范围变化）转成工具失败交给模型。 */
    async function rememberMemory(
      runId: string,
      agent: RunAgentRef,
      input: { readonly scope: MemoryScope; readonly content: string },
    ): Promise<{ memoryId: string; status: 'proposed' | 'active' }> {
      try {
        return await endpoint.request('host.memory.remember', {
          runId,
          agent,
          scope: input.scope,
          content: input.content,
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        const reason =
          error.code === 'memory.scope_not_allowed'
            ? 'the requested scope is not enabled for this agent'
            : error.code === 'memory.disabled'
              ? 'memory is turned off for this agent'
              : error.code
        throw new ToolError(ToolErrorCode.ExecutionFailed, `Memory was not saved: ${reason}.`, {
          code: error.code,
        })
      }
    }

    /** 把主进程的记忆拒绝原因转成模型能读懂的短语。 */
    function memoryReason(error: RpcError): string {
      switch (error.code) {
        case 'memory.scope_not_allowed':
          return 'the requested scope is not enabled for this agent'
        case 'memory.disabled':
          return 'memory is turned off for this agent'
        case 'memory.not_found':
          return 'the note does not exist or is not visible in this session'
        case 'memory.not_active':
          return 'only active notes can be corrected'
        default:
          return error.code
      }
    }

    /** 按需检索记忆（M10-03）：读工具，`never` 的只读 Agent 也能用。 */
    async function recallMemory(
      agent: RunAgentRef,
      query: string,
      limit?: number,
    ): Promise<{
      entries: readonly { memoryId: string; scope: MemoryScope; content: string }[]
    }> {
      try {
        return await endpoint.request('host.memory.recall', {
          agent,
          query,
          ...(limit === undefined ? {} : { limit }),
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Memory recall failed: ${memoryReason(error)}.`,
          { code: error.code },
        )
      }
    }

    /** 转交主进程遗忘一条记忆（M10-01）：拒绝原因转成工具失败交给模型。 */
    async function forgetMemory(
      runId: string,
      agent: RunAgentRef,
      input: { readonly memoryId: string },
    ): Promise<{ memoryId: string }> {
      try {
        return await endpoint.request('host.memory.forget', {
          runId,
          agent,
          memoryId: input.memoryId,
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Memory was not forgotten: ${memoryReason(error)}.`,
          { code: error.code },
        )
      }
    }

    /** 转交主进程更正一条记忆（M10-01）：新条目取代旧条目。 */
    async function updateMemory(
      runId: string,
      agent: RunAgentRef,
      input: { readonly memoryId: string; readonly content: string },
    ): Promise<{ memoryId: string; supersededBy: string }> {
      try {
        return await endpoint.request('host.memory.update', {
          runId,
          agent,
          memoryId: input.memoryId,
          content: input.content,
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Memory was not updated: ${memoryReason(error)}.`,
          { code: error.code },
        )
      }
    }

    /** 可委派目标的名称与描述（M4-02）；主进程没有这个接口时只列 id。 */
    async function loadDelegateTargets(agentIds: readonly string[]) {
      try {
        const { targets } = await endpoint.request('host.delegate.targets', {
          agents: [...agentIds],
        })
        for (const target of targets) delegationTargetModes.set(target.id, target.permissions)
        return targets
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        return agentIds.map((id) => ({ id, name: id, description: '' }))
      }
    }

    /** 把一次模型调用的上下文交给主进程存成检查器快照（M4-04）。 */
    function reportModelCall(
      call: ModelCallSnapshot,
      skills: readonly { name: string; description: string; pinned: boolean }[],
      memory?: RunSnapshotMemory,
    ): void {
      const snapshot = buildRunSnapshot({
        runId: call.runId,
        ...(call.parentRunId ? { parentRunId: call.parentRunId } : {}),
        agent: call.agent,
        model: call.model.ref,
        ...(call.turnId ? { turnId: call.turnId } : {}),
        ...(call.stepId ? { stepId: call.stepId } : {}),
        systemPrompt: call.systemPrompt,
        tools: call.tools,
        skills,
        ...(memory === undefined ? {} : { memory }),
        history: call.messages,
        ...(call.compaction
          ? {
              compaction: {
                summary: call.compaction.summary,
                coversTurns: call.compaction.coversTurns,
                ...(call.compaction.tokensBefore === undefined
                  ? {}
                  : { tokensBefore: call.compaction.tokensBefore }),
                ...(call.compaction.tokensAfter === undefined
                  ? {}
                  : { tokensAfter: call.compaction.tokensAfter }),
              },
            }
          : {}),
      })
      void endpoint.request('host.snapshot', snapshot).catch((error: unknown) => {
        // 测试或旧主进程没有这个接口；其他错误只记日志。
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
      })
    }

    /**
     * 构造委派子运行的工具与上下文（M4-02）：独立的运行时、工具选择、权限规则、Skills 与系统提示词。
     * 子运行可以继续委派时，按同一条链登记 `delegate`。
     */
    async function buildDelegatedContext(
      resolved: DelegatedTarget,
      chain: DelegationChain,
      handleRef: { current?: AgentRunHandle },
      parentGate: PermissionGate,
      parentRunId: string,
      workspace: DelegatedWorkspace,
    ): Promise<RunContext> {
      const definition = resolved.definition
      const childSandbox = sandboxFor(effectiveSandbox, definition)
      /** P2-6：子运行自己的沙箱单元——它的沙箱起不来只降级它自己，不碰根运行的状态。 */
      const childSandboxUnit = childSandbox ? sandboxUnit(childSandbox) : undefined
      const childSandboxExecution = childSandbox
        ? sandboxExecution(childSandbox.policy, childSandbox.capability)
        : undefined
      const child = await options.createRuntime(
        resolved.model,
        resolved.credential,
        resolved.modelConfig,
      )
      const childRegistry = createToolRegistry()
      const childArtifactsSubdir = () =>
        handleRef.current?.runId ? `runs/${handleRef.current.runId}` : undefined
      const environment =
        (init.artifactsDir !== undefined
          ? await options.registerTools?.(
              childRegistry,
              workspace.path,
              init.shell ?? 'auto',
              childSandbox ? childSandboxUnit?.config : undefined,
              init.artifactsDir,
            )
          : childSandbox
            ? await options.registerTools?.(
                childRegistry,
                workspace.path,
                init.shell ?? 'auto',
                childSandboxUnit?.config,
              )
            : await options.registerTools?.(childRegistry, workspace.path, init.shell ?? 'auto')) ??
        {}
      registerMcpToolsInto(childRegistry, resolved.mcpTools)
      childRegistry.register(
        createStartCommandTool({
          start: (input) => {
            return endpoint.request('host.command.start', {
              ...input,
              runId: handleRef.current?.runId ?? parentRunId,
            })
          },
          ...(childSandbox ? { sandbox: childSandbox.policy } : {}),
          ...(childSandboxExecution ? { execution: childSandboxExecution } : {}),
        }),
      )
      const skills = [...resolved.skills]
      const roots = skills.map((skill) => skill.root)
      if (childRegistry.list().length > 0) {
        childRegistry.register(
          createLoadSkillTool(() =>
            skills.map((skill) => ({
              name: skill.name,
              description: skill.description,
              sha256: skill.sha256,
              body: skill.body,
              hasScripts: skill.hasScripts,
              files: skill.files,
              ...(skill.filesTruncated ? { filesTruncated: true as const } : {}),
            })),
          ),
        )
      }
      const policy = resolveDelegationPolicy(definition.delegation)
      let rules: readonly PermissionRule[] = [...resolved.permissionRules]
      const childRules = (): readonly PermissionRule[] =>
        fullAccess() ? rules.filter((rule) => rule.effect !== 'ask') : rules
      const childGuards = unlessFullAccessAll([
        ...DEFAULT_PERMISSION_GUARDS,
        delegationApprovalGuard,
        createAgentPathGuard(definition.pathPolicy, {
          ...(options.caseInsensitive !== undefined
            ? { caseInsensitive: options.caseInsensitive }
            : {}),
        }),
      ])
      const childPermissions = createPermissionEngine({
        rules: childRules,
        guards: childGuards,
        ...(options.caseInsensitive !== undefined
          ? { caseInsensitive: options.caseInsensitive }
          : {}),
      })
      /**
       * P2-6：子沙箱单元只并进自己流水线的权限门。`effectiveGate` 传给孙运行时不带沙箱状态，
       * 孙运行有自己的单元。
       */
      const childGate = childSandboxUnit
        ? createPermissionEngine({
            rules: childRules,
            guards: [...childGuards, childSandboxUnit.guard],
            ...(options.caseInsensitive !== undefined
              ? { caseInsensitive: options.caseInsensitive }
              : {}),
          })
        : childPermissions
      // 嵌套委派继承整条祖先链：下一层以“父运行限制 ∩ 当前子 Agent 权限”为上限。
      const effectiveGate = combinePermissionGates(parentGate, childPermissions)
      await registerDelegateTool(
        childRegistry,
        policy,
        chain,
        handleRef,
        effectiveGate,
        parentRunId,
        workspace.checkpoints,
        workspace.path,
        workspace.gitDir,
      )
      const specs = childRegistry.specs((tool) => toolSelected(definition.tools, tool))
      const hasTools = specs.length > 0
      const childPipeline = hasTools
        ? createToolPipeline({
            registry: childRegistry,
            permissions: childGate,
            restriction: parentGate,
            approvals: createHostApprovalGate({
              endpoint,
              // 无人值守运行没有用户可回答（ADR-0018）：子运行的审批门继承父运行的模式，
              // 遇到 `ask` 立即按 deny 返回，而不是永久等待（P0-4）。
              unattended: init.mode !== 'interactive',
              onRule: (rule) => (rules = [...rules, rule]),
              attribution: () => ({
                runId: handleRef.current?.runId ?? '',
                parentRunId,
                agent: { id: definition.id, version: definition.version },
              }),
            }),
            checkpoints: workspace.checkpoints,
            changes: createHostChangeRecorder(endpoint),
            workspaceRoot: workspace.path,
            resolvePath: createPathResolver(workspace.path, {
              readOnlyRoots: () => roots,
              ...(init.artifactsDir
                ? {
                    artifactsDir: init.artifactsDir,
                    artifactWriteSubdir: childArtifactsSubdir,
                  }
                : {}),
            }),
            log: options.log ?? silentLogger,
            maxOutputTokens: toolOutputBudget(child.model.profile),
            createId: options.createId,
          })
        : undefined
      // 子 Agent 按自己的定义读记忆（M7-02）：只读子 Agent 默认只有会话范围。
      const loadChildMemory = async (): Promise<string | undefined> => {
        try {
          const loaded = await endpoint.request('host.memory', {
            agent: { id: definition.id, version: definition.version },
          })
          return loaded.text
        } catch (error) {
          if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
          return undefined
        }
      }
      const loadChildProjectInstructions = async (): Promise<string | undefined> => {
        if (definition.context.includeProjectInstructions === false) return undefined
        try {
          const loaded = await endpoint.request('host.agentsMd', {})
          return loaded.text
        } catch (error) {
          if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
          return undefined
        }
      }
      /** 每轮用子运行自己的工作区路径重装提示词，避免继承父运行的 prepareTurn（主工作区路径 + 编排工具）。 */
      const buildChildSystemPrompt = (input: {
        readonly memory?: string | undefined
        readonly projectInstructions?: string | undefined
        readonly skillList?: readonly {
          readonly name: string
          readonly description: string
          readonly body?: string
        }[]
      }): string => {
        const skillList = input.skillList ?? []
        const prompt = buildSystemPrompt({
          tools: hasTools,
          artifacts: init.artifactsDir !== undefined,
          environment: {
            os: operatingSystemName(options.platform ?? process.platform),
            ...(hasTools && environment.shell ? { shell: environment.shell } : {}),
            workspacePath: workspace.path,
            date: localDate(now()),
          },
          ...(definition.instructions.trim() ? { agentInstructions: definition.instructions } : {}),
          ...(input.projectInstructions ? { projectInstructions: input.projectInstructions } : {}),
          ...(input.memory ? { memory: input.memory } : {}),
          ...(skillList.length > 0 ? { skills: skillList } : {}),
        })
        return `${prompt}\n\n${DELEGATE_RESULT_INSTRUCTION}`
      }
      const pinnedSkills = skills.some((skill) => skill.pinned)
        ? skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            ...(skill.pinned ? { body: pinnedSkillBody(skill.body) } : {}),
          }))
        : []
      const childMemory = await loadChildMemory()
      const projectInstructions = await loadChildProjectInstructions()
      const systemPrompt = buildChildSystemPrompt({
        ...(childMemory === undefined ? {} : { memory: childMemory }),
        ...(projectInstructions === undefined ? {} : { projectInstructions }),
        ...(pinnedSkills.length > 0 ? { skillList: pinnedSkills } : {}),
      })
      return {
        runtime: child.runtime,
        model: child.model,
        limits: definition.limits,
        systemPrompt,
        prepareTurn: async () => {
          const [memory, agentsMd] = await Promise.all([
            loadChildMemory(),
            loadChildProjectInstructions(),
          ])
          return {
            systemPrompt: buildChildSystemPrompt({
              ...(memory === undefined ? {} : { memory }),
              ...(agentsMd === undefined ? {} : { projectInstructions: agentsMd }),
              ...(pinnedSkills.length > 0 ? { skillList: pinnedSkills } : {}),
            }),
            // 显式回填子运行工具，防止任何回退路径把父运行的编排工具塞进来。
            tools: specs,
          }
        },
        onModelCall: (call) =>
          reportModelCall(
            call,
            resolved.skills.map((skill) => ({
              name: skill.name,
              description: skill.description,
              pinned: skill.pinned,
            })),
          ),
        tools: specs,
        checkpoints: workspace.checkpoints,
        onCheckpointError: onError,
        ...(childPipeline ? { toolPipeline: childPipeline } : {}),
      }
    }

    /**
     * 登记 `delegate` 与 `review_loop` 工具（M4-02、M7-07）：权限 → 校验 → 解析目标 → 创建子运行
     * → 等待 → 结构化结果。未启用委派、没有可委派目标或深度已到上限时不登记，模型看不到它们。
     */
    async function registerDelegateTool(
      target: ToolRegistry,
      policy: ReturnType<typeof resolveDelegationPolicy>,
      chain: DelegationChain,
      handleRef: { current?: AgentRunHandle },
      parentGate: PermissionGate,
      parentRunId: string,
      parentCheckpoints: ToolCheckpoints,
      parentWorkspacePath: string,
      parentGitDir?: string,
    ): Promise<void> {
      const maxDepth = Math.min(chain.maxDepth ?? policy.maxDepth, policy.maxDepth)
      if (!policy.enabled || policy.allowedAgents.length === 0 || chain.depth + 1 > maxDepth) {
        return
      }
      const targets = await loadDelegateTargets(policy.allowedAgents)
      const spec = delegateToolSpec(targets)
      if (!spec) return
      const readOnlyTargets = targets.filter(
        (item) => !('permissions' in item) || item.permissions === 'read-only',
      )
      const loopSpec = reviewLoopToolSpec(readOnlyTargets)
      const pipelineSpec = runPipelineToolSpec(readOnlyTargets)
      let session: DelegationSession | undefined
      const delegationSession = (parent: AgentRunHandle): DelegationSession =>
        (session ??= new DelegationSession({ policy, parent, chain }))

      /** 解析委派目标；主进程的错误映射成工具错误。 */
      async function resolveDelegationTarget(agentId: string): Promise<DelegatedTarget> {
        try {
          return await endpoint.request('host.delegate', { agent: agentId })
        } catch (error) {
          if (error instanceof RpcError) {
            throw new ToolError(
              error.code,
              `Cannot delegate to ${agentId}: ${error.code}`,
              error.params ?? {},
            )
          }
          throw error
        }
      }

      /**
       * 创建并执行一次子运行：工作区、上下文、限额、改动集与清理都在这里。
       * `delegate` 与 `review_loop` 共用同一条边界；已解析的目标可以传入，避免重复请求主进程。
       */
      async function runDelegatedChild(
        parent: AgentRunHandle,
        owner: DelegationSession,
        input: DelegateInput,
        resolvedTarget?: DelegatedTarget,
      ) {
        const remaining = parent.remainingLimits
        // P1-8：在第一次 await 之前同步占位——名额的检查与占用一步完成，同一模型步里并行执行的
        // 多个委派（delegate 并行调用、流水线的并发波）不再都以「计数为 0」通过校验。
        const validation = owner.reserve(input, {
          ...(remaining ? { parentRemaining: remaining } : {}),
        })
        if (!validation.ok) {
          const problem = validation.issues.find((entry) => entry.severity === 'error')
          if (problem) {
            throw new ToolError(problem.code, problem.code, problem.params ?? {})
          }
        }
        const resolved = resolvedTarget ?? (await resolveDelegationTarget(input.agent))
        const childPolicy = resolveDelegationPolicy(resolved.definition.delegation)
        const childChain: DelegationChain = {
          agentIds: [...chain.agentIds, resolved.definition.id],
          depth: chain.depth + 1,
          maxDepth: Math.min(maxDepth, childPolicy.maxDepth),
        }
        const childHandleRef: { current?: AgentRunHandle } = {}
        const childRunId = options.createId()
        const readOnly = resolved.definition.permissions === 'read-only'
        // P1-9：模型显式 `shared` 不能弱化策略解析出的隔离（写入类 Agent 绕过隔离的洞），
        // 统一走 resolveDelegationWorkspace 的钳制逻辑。
        let workspaceMode: 'shared' | 'isolated' = resolveDelegationWorkspace(
          policy,
          input,
          resolved.definition.permissions,
        )
        let workspacePath = parentWorkspacePath
        let childCheckpoints = parentCheckpoints
        let childGitDir = parentGitDir
        let isolatedRunId: string | undefined
        let releaseShared: (() => void) | undefined
        // 占位交到 runDelegation 之后（它自己负责子运行创建失败的回滚），这里不再撤销。
        let handedOff = false
        try {
          if (workspaceMode === 'isolated') {
            let baseCommit: string | undefined
            try {
              const base = await parentCheckpoints.create('delegation')
              baseCommit = base?.id
            } catch (error) {
              onError(error)
            }
            if (baseCommit === undefined) {
              // 没有可用的检查点（未安装 Git 等）：退化为共享写入，由会话级锁串行。
              workspaceMode = 'shared'
            } else {
              try {
                const created = await endpoint.request('host.workspace.create', {
                  projectPath: parentWorkspacePath,
                  baseCommit,
                  sessionId: init.sessionId,
                  runId: childRunId,
                  ...(parentGitDir !== undefined ? { gitDir: parentGitDir } : {}),
                })
                workspacePath = created.path
                isolatedRunId = childRunId
                childGitDir = created.checkpoint.gitDir
                childCheckpoints = options.openCheckpoints
                  ? createHostCheckpoints({
                      gitDir: created.checkpoint.gitDir,
                      ref: created.checkpoint.ref,
                      workTree: created.path,
                      open: options.openCheckpoints,
                      ...(init.git
                        ? {
                            gitBinary: init.git.binary,
                            ...(init.git.env ? { gitEnv: init.git.env } : {}),
                          }
                        : {}),
                      // 追加项与默认排除（node_modules/ 等）合并，不覆盖。
                      extraExcludes: ['.git'],
                      onError,
                    })
                  : NO_CHECKPOINTS
              } catch (error) {
                // 主进程没有隔离工作区服务、磁盘配额或创建失败：回退到共享写入。
                onError(error)
                workspaceMode = 'shared'
              }
            }
          }
          if (workspaceMode === 'shared' && !readOnly) {
            releaseShared = await acquireSharedWrite()
          }
          const context = await buildDelegatedContext(
            resolved,
            childChain,
            childHandleRef,
            parentGate,
            handleRef.current?.runId ?? parentRunId,
            {
              path: workspacePath,
              checkpoints: childCheckpoints,
              ...(childGitDir !== undefined ? { gitDir: childGitDir } : {}),
            },
          )
          if (!supervisor) {
            throw new ToolError(ToolErrorCode.ExecutionFailed, 'The host is not ready.')
          }
          handedOff = true
          return await runDelegation({
            sessionId: init.sessionId,
            supervisor,
            parent,
            session: owner,
            target: {
              definition: resolved.definition,
              context,
              workspace: { path: workspacePath },
            } satisfies DelegationTarget,
            input,
            childRunId,
            workspace: workspaceMode,
            parentRemaining: remaining ?? {},
            systemPrompt: context.systemPrompt ?? '',
            onChildCreated: (created) => (childHandleRef.current = created),
            ...(isolatedRunId !== undefined
              ? {
                  // 隔离工作区里的改动先算成改动集（`changeset.created` 早于 `run.child.completed`），
                  // 再由下面的 finally 清理工作区。
                  collectChanges: async (childId: string): Promise<DelegateChanges | undefined> => {
                    try {
                      const created = await endpoint.request('host.changeset.create', {
                        runId: childId,
                        parentRunId: parent.runId,
                      })
                      return {
                        changeSetId: created.changeSetId,
                        files: created.files,
                        merge: 'pending_review',
                      }
                    } catch (error) {
                      // 旧主进程没有这个接口，或改动集生成失败：委派结果照常返回。
                      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') {
                        onError(error)
                      }
                      return undefined
                    }
                  },
                }
              : {}),
          })
        } catch (error) {
          // P1-8：还没交到 runDelegation 就失败（目标解析、工作区创建、上下文构建等）：
          // 撤销占位，失败的尝试不消耗本轮名额。runDelegation 内部负责创建失败时的回滚。
          if (!handedOff) owner.cancelReservation(input)
          throw error
        } finally {
          releaseShared?.()
          if (isolatedRunId !== undefined) {
            try {
              await endpoint.request('host.workspace.cleanup', { runId: isolatedRunId })
            } catch (error) {
              onError(error)
            }
          }
        }
      }

      const invalidInput = (
        label: string,
        error: { issues: { path: PropertyKey[]; message: string }[] },
      ) =>
        new ToolError(
          ToolErrorCode.InvalidInput,
          `Invalid ${label} input: ${error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`,
        )

      target.register({
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema as JsonSchema,
        category: 'delegate',
        source: { kind: 'builtin' },
        trust: 'builtin',
        parallel: true,
        async execute(raw) {
          const parsed = DelegateInput.safeParse(raw)
          if (!parsed.success) throw invalidInput('delegate', parsed.error)
          const parent = handleRef.current
          if (!parent) {
            throw new ToolError(ToolErrorCode.ExecutionFailed, 'Delegation is not ready yet.')
          }
          const result = await runDelegatedChild(parent, delegationSession(parent), parsed.data)
          const content: { type: 'text'; text: string }[] = [
            { type: 'text', text: JSON.stringify(result) },
          ]
          if (
            policy.mergeReview === 'parent-then-user' &&
            result.changes !== undefined &&
            result.changes.files.length > 0
          ) {
            content.push({
              type: 'text',
              text:
                'Merge review policy is parent-then-user: inspect the changed files and ' +
                'summarize your review for the user before they apply or reject the change set.',
            })
          }
          return { content }
        },
      })

      if (!loopSpec) return
      target.register({
        name: loopSpec.name,
        description: loopSpec.description,
        inputSchema: loopSpec.inputSchema as JsonSchema,
        category: 'delegate',
        source: { kind: 'builtin' },
        trust: 'builtin',
        // 每轮串行执行，父运行在等子运行时不会再并发发起下一轮。
        parallel: false,
        async execute(raw) {
          const parsed = ReviewLoopInput.safeParse(raw)
          if (!parsed.success) throw invalidInput('review_loop', parsed.error)
          const input = parsed.data
          const parent = handleRef.current
          if (!parent) {
            throw new ToolError(ToolErrorCode.ExecutionFailed, 'Delegation is not ready yet.')
          }
          if (input.maker === input.checker) {
            throw new ToolError(
              'review.same_agent',
              'The maker and checker must be different agents.',
            )
          }
          for (const agentId of [input.maker, input.checker]) {
            if (!policy.allowedAgents.includes(agentId)) {
              throw new ToolError(DelegationErrorCode.AgentNotAllowed, agentId, { agent: agentId })
            }
          }
          const makerTarget = await resolveDelegationTarget(input.maker)
          const checkerTarget = await resolveDelegationTarget(input.checker)
          for (const [role, resolved] of [
            ['maker', makerTarget],
            ['checker', checkerTarget],
          ] as const) {
            if (resolved.definition.permissions !== 'read-only') {
              throw new ToolError(
                'review.read_only_required',
                `The ${role} agent must be read-only: ${resolved.definition.id}`,
                { agent: resolved.definition.id, role },
              )
            }
          }

          const owner = delegationSession(parent)
          // 每轮两个子运行；按本轮剩余名额收缩轮次，避免中途被每轮上限截断。
          const roundsLeft = Math.floor((policy.maxChildrenPerTurn - owner.childrenThisTurn) / 2)
          if (roundsLeft < 1) {
            throw new ToolError(
              DelegationErrorCode.ChildrenPerTurnExceeded,
              DelegationErrorCode.ChildrenPerTurnExceeded,
              {
                children: owner.childrenThisTurn,
                maxChildrenPerTurn: policy.maxChildrenPerTurn,
              },
            )
          }
          const maxRounds = Math.min(input.maxRounds ?? REVIEW_LOOP_DEFAULT_MAX_ROUNDS, roundsLeft)

          const contextWith = (...parts: (string | undefined)[]): string | undefined => {
            const text = parts.filter((part): part is string => !!part).join('\n\n')
            return text === '' ? undefined : text.slice(0, TASK_BRIEF_CONTEXT_MAX_CHARS)
          }
          const reviewId = options.createId()
          let emittedRounds = 0
          const result = await (async () => {
            try {
              return await runReviewLoop({
                maxRounds,
                runMaker: async ({ round, feedback }) => {
                  const briefContext = contextWith(
                    input.context,
                    feedback === undefined
                      ? undefined
                      : `Reviewer feedback from the previous round:\n${feedback}`,
                  )
                  const child = await runDelegatedChild(
                    parent,
                    owner,
                    {
                      agent: input.maker,
                      task: `Round ${round} draft: ${input.goal}`.slice(0, DELEGATE_TASK_MAX_CHARS),
                      brief: {
                        goal: input.goal,
                        deliverable:
                          input.deliverable ?? 'A complete result that satisfies the goal.',
                        ...(briefContext === undefined ? {} : { context: briefContext }),
                        ...(input.files === undefined ? {} : { files: [...input.files] }),
                      },
                    },
                    makerTarget,
                  )
                  return {
                    status: child.status,
                    summary: child.summary,
                    runId: child.childRunId,
                  }
                },
                runChecker: async ({ round, makerSummary }) => {
                  const briefContext = contextWith(
                    input.context,
                    `Maker result for round ${round}:\n${makerSummary}`,
                  )
                  const child = await runDelegatedChild(
                    parent,
                    owner,
                    {
                      agent: input.checker,
                      task: `Round ${round} review: ${input.goal}`.slice(
                        0,
                        DELEGATE_TASK_MAX_CHARS,
                      ),
                      brief: {
                        goal: `Review whether the maker result satisfies this goal:\n${input.goal}`,
                        deliverable: 'Return the verdict object described in the system prompt.',
                        outputSchema: { ...REVIEW_VERDICT_SCHEMA },
                        ...(briefContext === undefined ? {} : { context: briefContext }),
                        ...(input.files === undefined ? {} : { files: [...input.files] }),
                      },
                    },
                    checkerTarget,
                  )
                  const output = child.output as
                    { readonly verdict?: unknown; readonly feedback?: unknown } | undefined
                  const feedback =
                    typeof output?.feedback === 'string'
                      ? output.feedback.slice(0, DELEGATE_SUMMARY_MAX_CHARS)
                      : undefined
                  return {
                    status: child.status,
                    summary: child.summary,
                    runId: child.childRunId,
                    verdict: output?.verdict === 'pass' ? ('pass' as const) : ('revise' as const),
                    ...(feedback === undefined ? {} : { feedback }),
                  }
                },
                onRound: (roundResult) => {
                  emittedRounds += 1
                  parent.emitEvent('team.review.round', {
                    reviewId,
                    round: roundResult.round,
                    makerRunId: roundResult.makerRunId,
                    checkerRunId: roundResult.checkerRunId,
                    verdict: roundResult.verdict,
                    ...(roundResult.feedback === undefined
                      ? {}
                      : { feedback: roundResult.feedback }),
                  })
                },
              })
            } catch (error) {
              // 循环被硬错误打断（校验、预算、主进程失败）：留下可展示的结局再抛给模型。
              parent.emitEvent('team.review.completed', {
                reviewId,
                status: 'failed',
                rounds: emittedRounds,
                summary:
                  error instanceof Error ? error.message.slice(0, 4_000) : 'Review loop failed.',
              })
              throw error
            }
          })()

          parent.emitEvent('team.review.completed', {
            reviewId,
            status: result.outcome,
            rounds: result.rounds.length,
            ...(result.summary === ''
              ? {}
              : { summary: result.summary.slice(0, DELEGATE_SUMMARY_MAX_CHARS) }),
          })
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: result.outcome,
                  rounds: result.rounds.length,
                  summary: result.summary,
                }),
              },
            ],
          }
        },
      })

      if (!pipelineSpec) return
      target.register({
        name: pipelineSpec.name,
        description: pipelineSpec.description,
        inputSchema: pipelineSpec.inputSchema as JsonSchema,
        category: 'delegate',
        source: { kind: 'builtin' },
        trust: 'builtin',
        // 阶段之间按依赖分波并发，工具本身不能被模型并行重复调用。
        parallel: false,
        async execute(raw) {
          const parsed = RunPipelineInput.safeParse(raw)
          if (!parsed.success) throw invalidInput('run_pipeline', parsed.error)
          const input = parsed.data
          const parent = handleRef.current
          if (!parent) {
            throw new ToolError(ToolErrorCode.ExecutionFailed, 'Delegation is not ready yet.')
          }
          const problem = validatePipelineStages(input.stages)
          if (problem !== undefined) throw new ToolError(ToolErrorCode.InvalidInput, problem)
          const agentIds = [...new Set(input.stages.map((stage) => stage.agent))]
          for (const agentId of agentIds) {
            if (!policy.allowedAgents.includes(agentId)) {
              throw new ToolError(DelegationErrorCode.AgentNotAllowed, agentId, { agent: agentId })
            }
          }
          const resolvedAgents = new Map<string, DelegatedTarget>()
          for (const agentId of agentIds) {
            resolvedAgents.set(agentId, await resolveDelegationTarget(agentId))
          }
          for (const resolved of resolvedAgents.values()) {
            if (resolved.definition.permissions !== 'read-only') {
              throw new ToolError(
                'review.read_only_required',
                `The pipeline agent must be read-only: ${resolved.definition.id}`,
                { agent: resolved.definition.id, role: 'pipeline' },
              )
            }
          }
          const owner = delegationSession(parent)
          const slots = policy.maxChildrenPerTurn - owner.childrenThisTurn
          if (slots < input.stages.length) {
            throw new ToolError(
              DelegationErrorCode.ChildrenPerTurnExceeded,
              DelegationErrorCode.ChildrenPerTurnExceeded,
              {
                children: owner.childrenThisTurn + input.stages.length,
                maxChildrenPerTurn: policy.maxChildrenPerTurn,
              },
            )
          }

          const pipelineId = options.createId()
          const emitted: string[] = []
          const stageContext = (...parts: (string | undefined)[]): string | undefined => {
            const text = parts.filter((part): part is string => !!part).join('\n\n')
            return text === '' ? undefined : text.slice(0, TASK_BRIEF_CONTEXT_MAX_CHARS)
          }
          let result
          try {
            result = await runTeamPipeline({
              stages: input.stages.map((stage) => ({
                stage: stage.stage,
                agent: stage.agent,
                ...(stage.dependsOn === undefined ? {} : { dependsOn: [...stage.dependsOn] }),
              })),
              maxParallel: Math.min(
                input.maxParallel ?? policy.maxParallel,
                policy.maxParallel,
                input.stages.length,
              ),
              runStage: async ({ stage, upstream }) => {
                const definition = input.stages.find((item) => item.stage === stage.stage)!
                const goal = definition.goal ?? input.goal
                const briefContext = stageContext(
                  `Stage ${stage.stage}`,
                  input.context,
                  ...upstream.map((item) => `Stage ${item.stage} result:\n${item.summary}`),
                )
                const child = await runDelegatedChild(
                  parent,
                  owner,
                  {
                    agent: stage.agent,
                    task: `Stage ${stage.stage}: ${goal}`.slice(0, DELEGATE_TASK_MAX_CHARS),
                    brief: {
                      goal,
                      deliverable:
                        definition.deliverable ?? 'A complete result for this pipeline stage.',
                      ...(briefContext === undefined ? {} : { context: briefContext }),
                      ...(input.files === undefined ? {} : { files: [...input.files] }),
                    },
                  },
                  resolvedAgents.get(stage.agent),
                )
                return {
                  stage: stage.stage,
                  runId: child.childRunId,
                  status: child.status,
                  // 有 output 时写成可解析信封，PipelineCard 才能出「在侧栏查看」。
                  summary: encodeDelegateSummaryForUi(child),
                }
              },
              onStage: (outcome) => {
                emitted.push(outcome.stage)
                parent.emitEvent('team.pipeline.stage', {
                  pipelineId,
                  stage: outcome.stage,
                  agentRunId: outcome.runId,
                  status: outcome.status,
                  summary: outcome.summary.slice(0, 4_000),
                })
              },
              stopped: () =>
                parent.state === 'aborting' ||
                parent.state === 'failed' ||
                parent.state === 'interrupted' ||
                parent.state === 'disposed',
            })
          } catch (error) {
            // 阶段被硬错误打断（校验、预算、主进程失败）：留下可展示的结局再抛给模型。
            parent.emitEvent('team.pipeline.completed', {
              pipelineId,
              status: 'failed',
              stages: emitted.length,
              skipped: [],
              summary: error instanceof Error ? error.message.slice(0, 4_000) : 'Pipeline failed.',
            })
            throw error
          }

          parent.emitEvent('team.pipeline.completed', {
            pipelineId,
            status: result.status,
            stages: result.stages.length,
            skipped: [...result.skipped],
            summary: result.summary.slice(0, 4_000),
          })
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: result.status,
                  stages: result.stages.map((item) => ({
                    stage: item.stage,
                    status: item.status,
                    summary: item.summary,
                  })),
                  skipped: result.skipped,
                  summary: result.summary,
                }),
              },
            ],
          }
        },
      })
    }

    const rootPolicy = resolveDelegationPolicy(agentDefinition?.delegation)
    const rootHandleRef: { current?: AgentRunHandle } = {}
    await registerDelegateTool(
      registry,
      rootPolicy,
      {
        agentIds: agentDefinition ? [agentDefinition.id] : [],
        depth: 0,
        maxDepth: rootPolicy.maxDepth,
      },
      rootHandleRef,
      permissions,
      init.runId,
      checkpoints,
      init.workspacePath,
    )

    /** 真正交给模型的内置 / MCP 工具（计划工具在 `prepareTurn` 里按模式加回）。 */
    // 无人值守运行没有用户可回答（ADR-0018）：不注册提问工具，模型按需要直接返回结果。
    if (hasBuiltinTools && init.mode === 'interactive') registerAskUserTool(registry)
    /** 内置/MCP 等 Agent 工具是否进入系统提示（不含计划/任务列表/记忆工具）。 */
    const promptHasTools = registry
      .list()
      .some((definition) => toolSelected(agentDefinition?.tools, definition))
    registerPlanTools(registry, { createId: options.createId })
    registerTaskListTools(registry, {
      createId: options.createId,
      lists: () => taskLists,
      createList: createTaskList,
      reviseItems: reviseTaskItems,
      updateItem: updateTaskItem,
      activePlan: () => activePlan,
      // 旧会话没有关联列表时，兼容别名回退到 `plan.steps.revised`；这里同步内存中的计划快照。
      revisePlan: (steps) => {
        if (activePlan) activePlan = { ...activePlan, steps: [...steps] }
      },
    })
    // 记忆写入（M7-03）：`never` 不登记，模型看不到这个工具；登记后主进程仍按最新定义再校验一次。
    const memoryPolicy = agentDefinition?.memory
    if (memoryPolicy !== undefined && memoryPolicy.write !== 'never') {
      const memoryMode = init.mode === 'interactive' ? 'interactive' : 'unattended'
      registerRememberTool(registry, {
        scopes: memoryPolicy.scopes,
        write: memoryPolicy.write,
        mode: memoryMode,
        remember: (input) => rememberMemory(init.runId, init.agent, input),
      })
      // 遗忘与更正（M10-01）：与写入同一套闸门，`never` 时不登记。
      registerForgetTool(registry, {
        scopes: memoryPolicy.scopes,
        write: memoryPolicy.write,
        mode: memoryMode,
        forget: (input) => forgetMemory(init.runId, init.agent, input),
      })
      registerUpdateMemoryTool(registry, {
        scopes: memoryPolicy.scopes,
        write: memoryPolicy.write,
        mode: memoryMode,
        update: (input) => updateMemory(init.runId, init.agent, input),
      })
    }
    registerScheduleToolsFromEndpoint(registry, init, endpoint)
    // 按需回忆（M10-03）：只读工具，与写入方式无关；`never` 的 explorer/reviewer/tester 也能用。
    const recallEnabled = memoryPolicy !== undefined && memoryPolicy.scopes.length > 0
    if (recallEnabled) {
      registerRecallTool(registry, {
        scopes: memoryPolicy.scopes,
        recall: (query, limit) => recallMemory(init.agent, query, limit),
      })
    }
    const rememberEnabled = memoryPolicy !== undefined && memoryPolicy.write !== 'never'
    /** 可执行工具流水线：模型工具 + 记忆写入/回忆（计划工具只在 plan 模式暴露，不算“有工具”提示）。 */
    const hasToolPipeline = promptHasTools || rememberEnabled || recallEnabled
    // 系统提示词（M1-13b）：基础提示词、用户的自定义说明与环境信息。项目说明每轮再补（M3-02）。
    const askUserDefinition = registry.get(ASK_USER_TOOL)
    const promptBase = {
      tools: promptHasTools,
      artifacts: init.artifactsDir !== undefined,
      userQuestions:
        askUserDefinition !== undefined && toolSelected(agentDefinition?.tools, askUserDefinition),
      environment: {
        os: operatingSystemName(options.platform ?? process.platform),
        ...(promptHasTools && toolEnvironment.shell ? { shell: toolEnvironment.shell } : {}),
        workspacePath: init.workspacePath,
        date: localDate(now()),
      },
      ...(init.instructions ? { userInstructions: init.instructions } : {}),
      ...(agentDefinition?.instructions.trim()
        ? { agentInstructions: agentDefinition.instructions }
        : {}),
    }
    const systemPrompt = buildSystemPrompt(promptBase)
    const toolPipeline = hasToolPipeline
      ? createToolPipeline({
          registry,
          permissions: rootPermissions,
          approvals: createHostApprovalGate({
            endpoint,
            unattended: init.mode !== 'interactive',
            onRule: (rule) => (permissionRules = [...permissionRules, rule]),
            attribution: () => ({
              runId: run?.runId ?? init.runId,
              agent: init.agent,
            }),
          }),
          askUser: createHostQuestionGate({ endpoint }),
          checkpoints,
          changes: createHostChangeRecorder(endpoint),
          workspaceRoot: init.workspacePath,
          resolvePath: createPathResolver(init.workspacePath, {
            readOnlyRoots: () => readOnlyRoots,
            ...(init.artifactsDir ? { artifactsDir: init.artifactsDir } : {}),
          }),
          log: options.log ?? silentLogger,
          // 单个工具结果的上限按模型的上下文窗口计算（M1-13a）
          maxOutputTokens: toolOutputBudget(model.profile),
          createId: options.createId,
        })
      : undefined
    supervisor = createRunSupervisor({
      runtime,
      model,
      maxRuns: options.maxRuns ?? DEFAULT_MAX_RUNS,
      ...(options.maxOverflowRuns !== undefined
        ? { maxOverflowRuns: options.maxOverflowRuns }
        : {}),
      limits: init.limits,
      systemPrompt,
      prepareTurn: async () => {
        turnMemory = undefined
        let text: string | undefined
        let context:
          | { agentsMd: { sha256: string; bytes: number; truncated: boolean; lines: number } }
          | undefined
        if (agentDefinition?.context.includeProjectInstructions !== false) {
          try {
            const loaded = await endpoint.request('host.agentsMd', {})
            text = loaded.text
            context = loaded.context
          } catch (error) {
            // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带项目说明。
            if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found')
              onError(error)
          }
        }
        // 记忆（M7-02，M10-03）：每轮重新取，确认或删除后下一轮就生效；本轮用户消息用于按需召回。
        let memory: string | undefined
        try {
          const query = turnQueries[0]
          const loaded = await endpoint.request('host.memory', {
            agent: init.agent,
            ...(query === undefined ? {} : { query }),
          })
          memory = loaded.text
          if (loaded.memoryIds !== undefined) {
            turnMemory = {
              ids: [...loaded.memoryIds],
              entries: loaded.entries ?? loaded.memoryIds.length,
              dropped: loaded.dropped ?? 0,
              truncated: loaded.truncated ?? false,
              ...(loaded.memoryItems === undefined ? {} : { items: [...loaded.memoryItems] }),
            }
          }
        } catch (error) {
          // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带记忆。
          if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        }
        try {
          const loaded = await endpoint.request('host.skills', {})
          skillCatalog.splice(0, skillCatalog.length, ...loaded.skills)
          readOnlyRoots.splice(0, readOnlyRoots.length, ...loaded.skills.map((skill) => skill.root))
        } catch (error) {
          skillCatalog.splice(0, skillCatalog.length)
          readOnlyRoots.splice(0, readOnlyRoots.length)
          // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带技能。
          if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        }
        const skills = skillCatalog.map((skill) => ({
          name: skill.name,
          description: skill.description,
          ...(skill.pinned ? { body: pinnedSkillBody(skill.body) } : {}),
        }))
        const mode = planTurn ? 'plan' : 'normal'
        const executing = mode === 'normal' ? activePlan : undefined
        /** 计划关联的执行列表；旧会话没有时回退到计划步骤。 */
        const planList =
          executing === undefined
            ? undefined
            : taskLists.find((list) => list.source === 'plan' && list.planId === executing.planId)
        return {
          systemPrompt: buildSystemPrompt({
            ...promptBase,
            tools: promptBase.tools || mode === 'plan' || executing !== undefined,
            environment: { ...promptBase.environment, date: localDate(now()) },
            ...(text ? { projectInstructions: text } : {}),
            ...(memory ? { memory } : {}),
            ...(skills.length > 0 ? { skills } : {}),
            ...(mode === 'plan'
              ? { plan: { kind: 'propose' as const } }
              : executing
                ? {
                    plan: {
                      kind: 'execute' as const,
                      goal: executing.goal,
                      ...(planList ? { listId: planList.listId } : {}),
                      steps: (
                        planList?.items ??
                        executing.steps.map((step) => ({ itemId: step.id, title: step.title }))
                      ).map((item) => ({ id: item.itemId, title: item.title })),
                    },
                  }
                : {}),
            ...(mode === 'normal' && taskLists.length > 0 ? { taskLists } : {}),
            ...(mode === 'normal' && activeGoal
              ? {
                  goal: {
                    condition: activeGoal.condition,
                    turn: activeGoal.turn,
                    maxTurns: activeGoal.limits.maxTurns,
                  },
                }
              : {}),
          }),
          tools: visibleSpecs(mode, executing !== undefined),
          ...(context ? { context } : {}),
        }
      },
      onModelCall: (call) =>
        reportModelCall(
          call,
          skillCatalog.map((skill) => ({
            name: skill.name,
            description: skill.description,
            pinned: skill.pinned,
          })),
          turnMemory,
        ),
      onModelCallError: onError,
      signal: shutdown.signal,
      createId: options.createId,
      now,
      ...(toolPipeline
        ? {
            tools: visibleSpecs('normal', false),
            toolPipeline,
          }
        : {}),
      checkpoints,
      onCheckpointError: onError,
      ...(options.retry ? { retry: options.retry } : {}),
      sessionBrief: async () => {
        try {
          const result = await endpoint.request('host.sessionBrief', {})
          return result.text ?? ''
        } catch (error) {
          // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不改要点。
          if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
          return undefined
        }
      },
      summarize: async (transcript) => {
        try {
          const result = await endpoint.request(
            'host.summarize',
            { transcript },
            { timeoutMs: 120_000 },
          )
          return result.text
        } catch (error) {
          // 测试里的主进程没有这个接口。其他错误只记日志，这一次不写摘要。
          if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
          return undefined
        }
      },
    })
    supervisor.onEvent((event) => {
      if (event.runId === run?.runId) {
        switch (event.type) {
          case 'tool.requested':
            requestedToolNames.set(event.payload.toolCallId, event.payload.name)
            break
          case 'tool.started': {
            const name = requestedToolNames.get(event.payload.toolCallId)
            requestedToolNames.delete(event.payload.toolCallId)
            if (name !== undefined) autoStartTaskItem(name)
            break
          }
          case 'tool.completed':
          case 'tool.failed':
          case 'tool.cancelled':
            requestedToolNames.delete(event.payload.toolCallId)
            break
          case 'turn.completed':
          case 'turn.aborted':
            requestedToolNames.clear()
            break
          default:
            break
        }
      }
      endpoint.emit('host.event', { event })
    })
    run = await supervisor.createRun({
      sessionId: init.sessionId,
      runId: init.runId,
      agent: init.agent,
      workspace: { path: init.workspacePath },
      mode: init.mode,
      ...(init.resume
        ? { restoreFrom: { runId: init.runId, history: init.history, state: init.resume.state } }
        : {}),
    })
    rootHandleRef.current = run
    return {}
  })

  endpoint.handle('host.prompt', (input) => {
    // 引导：注入当前轮，在下一次模型调用前生效；不另起一轮，也不改这一轮的计划模式。
    if (input.send === 'steer') {
      // 正常执行的引导同步计划与列表快照；只读计划轮不能借引导切换成执行模式。
      if (!planTurn && input.plan) activePlan = input.plan
      if (!planTurn && input.taskLists) taskLists = [...input.taskLists]
      // P1-10：引导被进行中的轮次消费时不影响记账；当前没有轮次时退化为排队的新一轮，
      // 按同一 FIFO 记账，避免引擎队列与模式队列错位。
      requireRun()
        .trySteer(input)
        .then((consumed) => {
          if (consumed) return
          pushPlanTurn(input.mode === 'plan')
          turnQueries.push(promptQuery(input.content))
          requireRun()
            .send(input, 'queue')
            .finally(() => {
              advancePlanTurn()
              advanceTurnQuery()
            })
            .catch(onError)
        })
        .catch(onError)
      return {}
    }
    const isPlan = input.mode === 'plan'
    pushPlanTurn(isPlan)
    activePlan = isPlan ? undefined : input.plan
    // 目标只随新的一轮更新；计划轮与暂停的目标由主进程不传，宿主自然清空。
    activeGoal = isPlan ? undefined : input.goal
    // 计划轮是只读调查，不携带待办列表（工具也不可见）。
    taskLists = isPlan ? [] : [...(input.taskLists ?? [])]
    // 一轮结束才 resolve；结果以事件回传，这里不等待。计划模式的只读拦截维持到这一轮结束。
    turnQueries.push(promptQuery(input.content))
    requireRun()
      .send(input, input.send)
      .finally(() => {
        advancePlanTurn()
        advanceTurnQuery()
      })
      .catch(onError)
    return {}
  })

  endpoint.handle('host.abort', async ({ reason }) => {
    await requireRun().abort(reason)
    return {}
  })

  endpoint.handle('host.compact', async () => ({ compacted: await requireRun().compact() }))

  endpoint.handle('host.shutdown', async () => {
    await supervisor?.abortAll('shutdown')
    shutdown.abort()
    // 先让回复发出，再退出
    setTimeout(() => {
      endpoint.close()
      options.exit(0)
    }, 0)
    return {}
  })

  endpoint.handle('host.permissions.update', ({ rules, permissionMode: mode }) => {
    permissionRules = rules
    if (mode) permissionMode = mode
    return {}
  })

  endpoint.handle('host.heartbeat', () => ({ ts: now() }))

  return { endpoint, permissions: rootGate }
}
