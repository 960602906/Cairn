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
 * - 改动记录：经 `changes.record` 交给主进程（`change-recorder.ts`）；检查点见 `checkpoints.ts`。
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
  DEFAULT_PERMISSION_GUARDS,
  PermissionReasonCode,
  resolveDelegationPolicy,
  presetRules,
  buildSystemPrompt,
  operatingSystemName,
  toolSelected,
  toolOutputBudget,
  isTaskListTool,
  PLAN_MODE_DENY_REASON,
  PlanModeReasonCode,
  planModeGuard,
  ASK_USER_TOOL,
  sandboxGuard,
  type AgentRunHandle,
  type AgentRuntime,
  type Logger,
  type PermissionGate,
  type PermissionGuard,
  type RetryPolicy,
  type ResolvedModel,
  type RunSupervisor,
  type HookBus,
  type ToolCheckpoints,
  type ToolRegistry,
} from '@cairn/core'
import {
  createEndpoint,
  HostForMain,
  MainForHost,
  RpcError,
  type ActiveGoal,
  type ActivePlan,
  type AgentDefinition,
  type HostModelConfig,
  type ModelRef,
  type RunSnapshotMemory,
  type PermissionMode,
  type PermissionRule,
  type RpcChannel,
  type RpcEndpoint,
  type RunLimits,
  type SandboxCapability,
  type SandboxExecution,
  type SandboxPolicy,
  type SandboxUnavailableBehavior,
  type ShellPreference,
  type SkillCatalogEntry,
  sandboxExecution,
} from '@cairn/protocol'
import { createPathResolver, type SessionFileState } from '@cairn/tools'
import { createHostApprovalGate } from './approval-gate.js'
import { createHostQuestionGate } from './question-gate.js'
import { type FolderCheckpointLocation, type OpenShadowRepo } from './checkpoints.js'
import { createHostCheckpointsForInit } from './host-checkpoint-init.js'
import { hostHookBase } from './host-hook-base.js'
import { applyHostInitFolders } from './host-init-folders.js'
import { createHostChangeRecorder } from './change-recorder.js'
import {
  createHostHookBusForEndpoint,
  createHostToolPipelineHooks,
  createHostTurnHooks,
  registerHostHookReloadHandler,
} from './host-hooks.js'
import { localDate, pinnedSkillBody, sandboxFor } from './host-utils.js'
import { createMcpLazyController } from './host-mcp-lazy.js'
import { createMcpToolRegistrar } from './host-mcp-tools.js'
import { createHostLspFileNotifier, registerHostLspTool } from './host-lsp-tools.js'
import { registerHostBrowserPreviewTool } from './host-browser-tools.js'
import { createDelegationTools } from './host-delegation-tools.js'
import { createModelCallReporter, createTurnPreparer } from './host-turn-preparer.js'
import { registerPlanAndAskTools, registerRootTools } from './host-tool-registration.js'
import { createMemoryClient, registerMemoryTools } from './host-memory-tools.js'
import { registerMessageEndpointTools } from './host-message-tools.js'
import { registerScheduleToolsFromEndpoint } from './schedule-host.js'
import { createTaskListProgress } from './task-list-progress.js'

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

/** `host.init` 带来的凭据（M1-03b）。 */
export interface HostCredential {
  readonly apiKey: string
}

/** 一次初始化所用的运行时与模型。 */
export interface HostRuntime {
  readonly runtime: AgentRuntime
  readonly model: ResolvedModel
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
  readonly getSecondaryRoots?: () => readonly string[]
  /** 收到 `host.init` 时更新宿主进程级的副目录列表（内置工具沙箱按它放行可写目录）。 */
  readonly setSecondaryRoots?: (roots: readonly string[]) => void
  readonly getSecondaryCheckpoints?: () => readonly FolderCheckpointLocation[]
  readonly setSecondaryCheckpoints?: (roots: readonly FolderCheckpointLocation[]) => void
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
  readonly fileState?: SessionFileState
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
  let initializing = false
  let permissionRules: readonly PermissionRule[] = presetRules('ask')
  /**
   * 当前的权限模式（ADR-0048）：`host.init` 与 `host.permissions.update` 下发。“完全访问”跳过强制
   * 拦截，但计划模式仍然只读。
   */
  let permissionMode: PermissionMode = 'ask'
  let activeHookBus: HookBus | undefined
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
  /** 宿主初始化时的运行限额；目标期间清空，目标结束 / 计划轮时恢复。 */
  let baseLimits: RunLimits = {}
  let goalLimitsApplied = false
  /** 目标与委派都不设运行限额：清空所有字段，而不是只在默认值上放宽。 */
  const UNLIMITED_RUN_LIMITS: Partial<RunLimits> = {
    maxStepsPerTurn: undefined,
    maxTokensPerTurn: undefined,
    maxTurnDurationMs: undefined,
    maxCostPerTurn: undefined,
    maxConsecutiveToolErrors: undefined,
  }
  /** 本会话未关闭的待办列表（ADR-0038）：内存镜像 + 自动进度。下一次 `host.prompt` 用主进程的投影覆盖。 */
  const taskLists = createTaskListProgress({
    run: () => run,
    activePlan: () => activePlan,
  })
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

  /** 目标轮不设步数 / token / 时长 / 成本 / 连续工具错误上限；恢复时用宿主初始限额。 */
  const applyGoalLimits = (): void => {
    if (activeGoal !== undefined) {
      if (!goalLimitsApplied) {
        requireRun().updateLimits(UNLIMITED_RUN_LIMITS)
        goalLimitsApplied = true
      }
      return
    }
    if (goalLimitsApplied) {
      requireRun().updateLimits(baseLimits)
      goalLimitsApplied = false
    }
  }

  endpoint.handle('host.init', async (init) => {
    applyHostInitFolders(options, init)
    if (initializing || run) throw new RpcError(AgentHostErrorCode.AlreadyInitialized)
    initializing = true
    baseLimits = init.limits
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
    const hookBus = await createHostHookBusForEndpoint(
      init,
      effectiveSandbox,
      (event) => endpoint.emit('host.event', { event }),
      () => run?.runId ?? init.runId,
      now,
    )
    activeHookBus = hookBus
    const hookBase = hostHookBase(init)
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
      createHostCheckpointsForInit({
        init,
        openCheckpoints: options.openCheckpoints,
        getSecondaryCheckpoints: options.getSecondaryCheckpoints,
        onError,
      }) ?? NO_CHECKPOINTS
    const registry = createToolRegistry()
    const [{ runtime, model }, toolEnvironment] = await Promise.all([
      options.createRuntime(init.model, init.credential, init.modelConfig),
      Promise.resolve(
        init.artifactsDir !== undefined
          ? options.registerTools?.(
              registry,
              init.workspacePath,
              init.shell ?? 'auto',
              effectiveSandbox ? rootSandbox?.config : undefined,
              init.artifactsDir,
            )
          : effectiveSandbox
            ? options.registerTools?.(
                registry,
                init.workspacePath,
                init.shell ?? 'auto',
                rootSandbox?.config,
              )
            : options.registerTools?.(registry, init.workspacePath, init.shell ?? 'auto'),
      ).then((env) => env ?? {}),
    ])
    const hasBuiltinTools = registry.list().length > 0
    /** Agent 定义（M3-11）：决定这一份运行的指令、工具选择与上下文策略。 */
    agentDefinition = init.agentDefinition
    rootPathGuard = createAgentPathGuard(agentDefinition?.pathPolicy, {
      ...(options.caseInsensitive !== undefined
        ? { caseInsensitive: options.caseInsensitive }
        : {}),
    })
    const registerMcpToolsInto = createMcpToolRegistrar(endpoint, onError)
    registerMcpToolsInto(registry, init.mcpTools ?? [])
    const mcpLazy = createMcpLazyController({
      registry,
      tools: init.mcpTools ?? [],
      getAgentDefinition: () => agentDefinition,
      config: init.mcpToolLoading,
    })
    const visibleSpecs = mcpLazy.visibleSpecs
    if (hasBuiltinTools) registerHostLspTool(registry, endpoint)
    if (hasBuiltinTools) registerHostBrowserPreviewTool(registry, endpoint, init)
    /** 本轮启用的技能。`prepareTurn` 每轮替换，`load_skill` 按名称读取。 */
    const skillCatalog: SkillCatalogEntry[] = []
    /** 技能目录只读。与 `skillCatalog` 一起每轮更新。 */
    const readOnlyRoots: string[] = []
    const rootToolsContext = {
      registry,
      endpoint,
      getRunId: () => run?.runId ?? init.runId,
      getAgentDefinition: () => agentDefinition,
      getActivePlan: () => activePlan,
      setActivePlan: (plan: ActivePlan | undefined) => {
        activePlan = plan
      },
      taskLists,
      createId: options.createId,
      hasBuiltinTools,
      interactive: init.mode === 'interactive',
      effectiveSandboxPolicy: effectiveSandbox?.policy,
      sandboxExecutionInfo,
      skillCatalog,
    }
    registerRootTools(rootToolsContext)

    const reportModelCall = createModelCallReporter(endpoint, onError)

    const delegation = createDelegationTools({
      endpoint,
      options,
      init,
      getSupervisor: () => supervisor,
      effectiveSandbox,
      sandboxFor,
      sandboxUnit,
      registerMcpToolsInto,
      onError,
      now,
      fullAccess,
      unlessFullAccessAll,
      delegationApprovalGuard,
      acquireSharedWrite,
      delegationTargetModes,
      reportModelCall,
      pinnedSkillBody,
      localDate,
      logger: options.log ?? silentLogger,
      noCheckpoints: NO_CHECKPOINTS,
    })
    const { registerDelegateTool } = delegation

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
      undefined,
      init.teamPattern,
    )

    const promptHasTools = registerPlanAndAskTools(rootToolsContext)

    const memoryClient = createMemoryClient(endpoint)
    const memoryPolicy = agentDefinition?.memory
    const { rememberEnabled, recallEnabled } = registerMemoryTools({
      registry,
      client: memoryClient,
      runId: init.runId,
      agent: init.agent,
      policy: memoryPolicy,
      mode: init.mode === 'interactive' ? 'interactive' : 'unattended',
    })
    const messageTools = await registerMessageEndpointTools(registry, endpoint, onError)
    registerScheduleToolsFromEndpoint(registry, init, endpoint)
    /** 可执行工具流水线：模型工具 + 记忆写入/回忆（计划工具只在 plan 模式暴露，不算“有工具”提示）。 */
    const hasToolPipeline =
      promptHasTools || rememberEnabled || recallEnabled || messageTools.enabled
    // 系统提示词（M1-13b）：基础提示词、用户的自定义说明与环境信息。项目说明每轮再补（M3-02）。
    const askUserDefinition = registry.get(ASK_USER_TOOL)
    const promptBase = {
      tools: promptHasTools || messageTools.enabled,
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
      ...(mcpLazy.deferredCatalog ? { deferredMcpCatalog: mcpLazy.deferredCatalog } : {}),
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
          notifyFileChanged: createHostLspFileNotifier(endpoint, init.workspacePath),
          checkpoints,
          ...(hookBus
            ? {
                hooks: createHostToolPipelineHooks(hookBus, hookBase, toolEnvironment?.fileState),
              }
            : {}),
          changes: createHostChangeRecorder(endpoint),
          workspaceRoot: init.workspacePath,
          resolvePath: createPathResolver(init.workspacePath, {
            readOnlyRoots: () => readOnlyRoots,
            extraRoots: () => options.getSecondaryRoots?.() ?? init.secondaryRoots ?? [],
            ...(init.artifactsDir ? { artifactsDir: init.artifactsDir } : {}),
          }),
          log: options.log ?? silentLogger,
          // 单个工具结果的上限按模型的上下文窗口计算（M1-13a）
          maxOutputTokens: toolOutputBudget(model.profile),
          createId: options.createId,
        })
      : undefined
    const turnPreparer = createTurnPreparer({
      endpoint,
      onError,
      agent: init.agent,
      getAgentDefinition: () => agentDefinition,
      getPlanTurn: () => planTurn,
      getActivePlan: () => activePlan,
      getActiveGoal: () => activeGoal,
      turnQueries,
      setTurnMemory: (memory) => {
        turnMemory = memory
      },
      taskLists,
      skillCatalog,
      readOnlyRoots,
      refreshMessageTargets: messageTools.refreshTargets,
      promptBase,
      visibleSpecs,
      pinnedSkillBody,
      localDate,
      now,
    })

    supervisor = createRunSupervisor({
      runtime,
      model,
      maxRuns: options.maxRuns ?? DEFAULT_MAX_RUNS,
      ...(options.maxOverflowRuns !== undefined
        ? { maxOverflowRuns: options.maxOverflowRuns }
        : {}),
      limits: init.limits,
      systemPrompt,
      ...turnPreparer,
      ...(hookBus
        ? {
            ...createHostTurnHooks(hookBus, hookBase, shutdown.signal),
            onHookError: onError,
          }
        : {}),
      onModelCall: (call) =>
        reportModelCall(call, skillCatalog, turnMemory, mcpLazy.snapshotStats()),
      onModelCallError: onError,
      signal: shutdown.signal,
      createId: options.createId,
      now,
      ...(toolPipeline
        ? {
            tools: visibleSpecs('normal', false),
            refreshTools: mcpLazy.refreshTools,
            toolPipeline,
          }
        : {}),
      checkpoints,
      onCheckpointError: onError,
      ...(options.retry ? { retry: options.retry } : {}),
    })
    supervisor.onEvent((event) => {
      if (event.runId === run?.runId) taskLists.handleEvent(event)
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
      if (!planTurn && input.taskLists) taskLists.replace(input.taskLists)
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
    applyGoalLimits()
    // 计划轮是只读调查，不携带待办列表（工具也不可见）。
    taskLists.replace(isPlan ? [] : [...(input.taskLists ?? [])])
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
  registerHostHookReloadHandler(endpoint, () => activeHookBus)
  endpoint.handle('host.heartbeat', () => ({ ts: now() }))

  return { endpoint, permissions: rootGate }
}
