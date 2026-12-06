/**
 * 宿主进程生命周期（M0-13c，ADR-0003，架构 §4、§21）。
 *
 * `startHost(init)`：启动宿主进程 → 协议握手 → `host.init`。成功后：
 * - 宿主发出的 `host.event` 交给存储服务分配 seq、落库、转发；其他会话的事件丢弃；
 * - 定期请求 `host.heartbeat`，超时视为卡死；
 * - 宿主意外退出或卡死时结束进程，写入 `session.crashed`（错误码 `host.exited` / `host.unresponsive`）。
 *
 * `host.init` 前按模型解析凭据（M1-03b，ADR-0010）与模型配置（M1-04b），只经 `host.init` 传给宿主；
 * 无法解析（系统加密不可用、无法解密、模型已从配置中删除）按启动失败处理，原因的错误码记入 `cause`。
 * 适用于会话的权限规则（M1-10c）同样在 `host.init` 前汇总并下发；检查点位置（M1-12b）与用户的自定义说明
 * （M1-13b）也是。
 *
 * 宿主的 `host.approval.request` 与 `host.approval.cancelled`（M1-11a）交给审批服务（M1-11b），会话与运行
 * 同样按这个宿主填入。宿主退出或崩溃时仍未决的审批一并取消；崩溃时补写 `approval.resolved`
 * （`cancelled`，由系统决定），之后再写 `session.crashed`。
 *
 * 宿主的 `changes.record`（M1-08b）交给改动服务，会话与运行按这个宿主填入，宿主不能写入其他会话的记录。
 *
 * 启动失败（进程无法创建、握手或初始化超时、协议不兼容）同样写入 `session.crashed`
 * （`host.start_failed`），并以 `RpcError` 拒绝。`stop()` 请求宿主正常退出，超时后强制结束，
 * 不写崩溃事件。
 *
 * 并发上限、空闲回收与退出清理由会话管理器（M0-13d）负责。
 */
import {
  createEndpoint,
  HostForMain,
  type AgentDefinition,
  type AskUserRequest,
  type AutoFixSessionContext,
  type AutoFixTrigger,
  type GithubReviewComment,
  type PullRequestWatch,
  type AskUserResponse,
  type FileChangeInput,
  type HostApprovalRequest,
  type HostApprovalResponse,
  MainForHost,
  RpcError,
  type ErrorInfo,
  type HostModelConfig,
  type BackgroundCommand,
  type IsolatedWorkspaceInfo,
  type MemoryScope,
  type ModelRef,
  type PermissionRule,
  type PermissionMode,
  type RunAgentRef,
  type RunSnapshotInput,
  type SandboxCapability,
  type SandboxPolicy,
  type SandboxUnavailableBehavior,
  type ShellPreference,
  type SkillCatalogEntry,
  type McpToolExposure,
  type RequestOptions,
  type RpcEndpoint,
  type UnsequencedEvent,
  type ScheduleSpec,
  type ScheduledTask,
  type ScheduledTaskCreate,
  type ScheduledTaskUpdate,
} from '@cairn/protocol'
import { coveredSeqRange, type ResolvedCredential } from '@cairn/core'
import type { z } from 'zod'
import type { SessionEventService } from './event-service.js'
import type { HostProcess, SpawnHost } from './host-process.js'

export const HostErrorCode = {
  /** 宿主无法启动：进程创建失败、握手或初始化失败。 */
  StartFailed: 'host.start_failed',
  /** 宿主进程意外退出。 */
  Exited: 'host.exited',
  /** 心跳超时，宿主视为卡死并被结束。 */
  Unresponsive: 'host.unresponsive',
} as const

/** 会话管理器给出的初始化参数；凭据、模型配置、权限规则与检查点由监督器解析后加入。 */
export type HostInit = Omit<
  z.input<(typeof HostForMain)['requests']['host.init']['params']>,
  | 'credential'
  | 'modelConfig'
  | 'permissionRules'
  | 'checkpoints'
  | 'git'
  | 'instructions'
  | 'shell'
  | 'mcpTools'
  | 'agentDefinition'
  | 'sandbox'
  | 'artifactsDir'
>

/** 命令沙箱的初始化配置（M5-04）；由沙箱服务解析，随 `host.init` 下发。 */
export interface HostSandboxInit {
  readonly policy: SandboxPolicy
  readonly capability: SandboxCapability
  readonly unavailable: SandboxUnavailableBehavior
  readonly appContainerName?: string
}

/** 会话的检查点位置（M1-12b）：项目的影子仓库目录与会话的引用。 */
export interface HostCheckpointLocation {
  readonly gitDir: string
  readonly ref: string
}

/** 检查点使用的 Git（M5-03）：可执行文件与随包 MinGit 的受控环境变量。 */
export interface HostGit {
  readonly binary: string
  readonly env?: Readonly<Record<string, string>>
}

/** `host.delegate` 解析出的目标（M4-02）：凭据只留在宿主内存。 */
export interface HostDelegationTarget {
  readonly definition: AgentDefinition
  readonly model: ModelRef
  readonly credential?: { readonly apiKey: string }
  readonly modelConfig?: HostModelConfig
  readonly permissionRules: PermissionRule[]
  readonly skills: SkillCatalogEntry[]
  readonly mcpTools: McpToolExposure[]
  readonly workspace: 'shared' | 'isolated'
}

/** `delegate` 工具说明里列出的可委派目标（M4-02）。 */
export interface HostDelegateTargetInfo {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly permissions: PermissionMode
}

export type HostState = 'starting' | 'running' | 'stopping' | 'stopped' | 'crashed'

export interface HostExit {
  readonly reason: 'stopped' | 'crashed'
  readonly error?: ErrorInfo
}

export interface HostHandle {
  readonly sessionId: string
  readonly runId: string
  readonly pid: number | undefined
  state(): HostState
  /** 转发用户输入（`message.user` 已由主进程落库）。 */
  prompt(params: z.input<(typeof HostForMain)['requests']['host.prompt']['params']>): Promise<void>
  abort(reason: 'user' | 'shutdown'): Promise<void>
  /** 重新汇总权限规则并交给宿主（`host.permissions.update`，M1-11b）：新增规则或切换模式之后调用。 */
  refreshPermissions(): Promise<void>
  /** 立刻压缩上下文（M3-03）。宿主空闲时马上做；轮次还在跑时排到它结束之后。 */
  compact(): Promise<boolean>
  /** 请求宿主正常退出；超时后强制结束。重复调用返回同一个 Promise。 */
  stop(): Promise<HostExit>
  /** 宿主结束（正常停止或崩溃）时 resolve。 */
  readonly exited: Promise<HostExit>
}

export interface HostSupervisorOptions {
  readonly spawn: SpawnHost
  readonly events: Pick<SessionEventService, 'publish'> &
    Partial<Pick<SessionEventService, 'readAfter'>>
  /**
   * 压缩时总结更早的对话（M3-03）。由主进程用会话模型调用。没有可用模型时返回 undefined，
   * 宿主改为丢掉最早的工具输出。
   */
  readonly summarize?: (sessionId: string, transcript: string) => Promise<string | undefined>
  /** 当前会话要点（M3-04）。没有要点时返回 undefined 或空字符串。 */
  readonly sessionBrief?: (sessionId: string) => string | undefined
  /** 按模型解析凭据（M1-03b）；没有保存凭据时返回 undefined。省略表示不传凭据。 */
  readonly resolveCredential?: (model: HostInit['model']) => Promise<ResolvedCredential | undefined>
  /**
   * 按模型给出宿主的模型配置（M1-04b）；没有时返回 undefined（宿主用 FakeRuntime 或开发用的
   * 环境变量）。会话自己的思考强度在这里覆盖模型配置里的默认值。抛出时按启动失败处理。省略表示不传。
   */
  readonly resolveModelConfig?: (
    model: HostInit['model'],
    sessionId: string,
  ) => HostModelConfig | undefined
  /**
   * 适用于会话的权限规则（M1-10c，权限服务）。抛出时按启动失败处理。省略时不传，宿主按“询问”模式
   * 的预设判定。
   */
  readonly resolvePermissionRules?: (sessionId: string, agent: RunAgentRef) => PermissionRule[]
  /**
   * 当前的权限模式（ADR-0048，设置服务）。规则里已经带有模式的预设；宿主另据此决定“完全访问”时是否
   * 跳过强制拦截。按会话解析，定时任务可以有自己的模式（ADR-0053）。省略时不传，宿主按“询问”处理。
   */
  readonly resolvePermissionMode?: (sessionId: string) => PermissionMode
  /** 用户的自定义说明（M1-13b，设置服务）；省略或返回 undefined 时不传。 */
  readonly resolveInstructions?: () => string | undefined
  /** 命令执行使用的 shell（M2-09，设置服务）；省略或返回 undefined 时不传（宿主按 `auto`）。 */
  readonly resolveShell?: () => ShellPreference | undefined
  /** 会话的检查点位置（M1-12b）；省略或返回 undefined 时宿主不创建检查点。 */
  readonly resolveCheckpoints?: (sessionId: string) => HostCheckpointLocation | undefined
  /** 会话的独立产物目录（ADR-0059）；提供后下发给宿主启用 `@artifacts/…`。 */
  readonly resolveArtifactsDir?: (sessionId: string) => string | undefined
  /** 检查点使用的 Git（M5-03）；省略时不传，宿主用 PATH 中的 `git`。 */
  readonly resolveGit?: () => HostGit | undefined
  /** 命令沙箱（M5-04）；省略时不传，宿主按平台不支持处理。 */
  readonly resolveSandbox?: () => Promise<HostSandboxInit | undefined> | HostSandboxInit | undefined
  /**
   * 记录宿主报告的文件改动（M1-08b，改动服务）。会话与运行由这个宿主确定。
   * 省略时宿主的 `changes.record` 报 `run.unsupported`。
   */
  readonly recordChange?: (
    sessionId: string,
    runId: string,
    input: FileChangeInput,
  ) => Promise<{ changeId: string }>
  /**
   * 转交宿主的审批请求（M1-11a，审批服务），等用户决定后返回。省略时报 `run.unsupported`，
   * 宿主按工具执行失败处理。
   */
  readonly requestApproval?: (
    sessionId: string,
    runId: string,
    request: HostApprovalRequest,
  ) => Promise<HostApprovalResponse>
  /** 宿主取消了未决审批（M1-11a）。 */
  readonly cancelApproval?: (sessionId: string, approvalId: string) => void
  /**
   * 转交宿主的用户提问（`ask_user`），等用户回答后返回。省略时报 `run.unsupported`，
   * 宿主按工具执行失败处理。
   */
  readonly requestQuestion?: (
    sessionId: string,
    request: AskUserRequest,
  ) => Promise<AskUserResponse>
  /** 宿主取消了未决提问（用户停止、轮次中止或宿主退出）。 */
  readonly cancelQuestion?: (sessionId: string, questionId: string) => void
  /** 宿主上报一次模型调用前的上下文快照（M4-04）。 */
  readonly recordSnapshot?: (sessionId: string, snapshot: RunSnapshotInput) => void
  /** 握手与 `host.init` 的总时限，默认 10 秒。 */
  readonly startTimeoutMs?: number
  /** 心跳间隔，默认 5 秒。 */
  readonly heartbeatIntervalMs?: number
  /** 单次心跳的超时，默认 10 秒。 */
  readonly heartbeatTimeoutMs?: number
  /** `stop()` 等待宿主自行退出的时间，默认 3 秒。 */
  readonly shutdownTimeoutMs?: number
  readonly now?: () => number
  /** 记录异常：写崩溃事件失败、宿主发来其他会话的事件等。 */
  readonly onError?: (error: unknown) => void
  /**
   * 这一轮的项目说明（M3-02）。没有文件或项目关闭了读取时返回 undefined。
   * 省略时宿主每轮得到空结果，不读文件。
   */
  readonly loadAgentsMd?: (sessionId: string) =>
    | {
        readonly text: string
        readonly sha256: string
        readonly bytes: number
        readonly truncated: boolean
        readonly lines: number
      }
    | undefined
  /**
   * 这一轮的记忆（M7-02）。按 Agent 的 `memory.scopes` 只取对应范围里 `active` 的条目，已排好序并按
   * 上限裁剪；`query`（M10-03）是本轮用户消息，用于按需召回。省略或抛出时宿主这一轮不带记忆。
   */
  readonly loadMemory?: (
    sessionId: string,
    agent: RunAgentRef,
    query?: string,
  ) =>
    | {
        readonly text: string
        readonly entries: number
        readonly dropped: number
        readonly truncated: boolean
        /** 实际进入正文的条目 id（M10-04）。 */
        readonly memoryIds?: readonly string[]
        /** 与 id 同序的条目摘要（M10 视觉打磨）。 */
        readonly memoryItems?: readonly {
          readonly memoryId: string
          readonly scope: MemoryScope
          readonly content: string
        }[]
      }
    | undefined
  /**
   * 写入一条记忆（M7-03，记忆服务）。按 Agent 定义决定提议还是直接生效；`never`、范围不允许或
   * 条目不存在时抛出 `RpcError`，宿主把原因交给模型。省略时宿主的 `remember` 工具报 `run.unsupported`。
   */
  readonly rememberMemory?: (
    sessionId: string,
    params: {
      readonly runId: string
      readonly agent: RunAgentRef
      readonly scope: MemoryScope
      readonly content: string
    },
  ) => { readonly memoryId: string; readonly status: 'proposed' | 'active' }
  /**
   * 按 id 遗忘一条记忆（M10-01，`forget` 工具）。策略、范围与归属由记忆服务校验；拒绝时抛出
   * `RpcError`。省略时宿主的 `forget` 工具报 `run.unsupported`。
   */
  readonly forgetMemory?: (
    sessionId: string,
    params: {
      readonly runId: string
      readonly agent: RunAgentRef
      readonly memoryId: string
    },
  ) => { readonly memoryId: string }
  /**
   * 按 id 更正一条记忆（M10-01，`update_memory` 工具）：新条目取代旧条目。省略时报
   * `run.unsupported`。
   */
  readonly correctMemory?: (
    sessionId: string,
    params: {
      readonly runId: string
      readonly agent: RunAgentRef
      readonly memoryId: string
      readonly content: string
    },
  ) => { readonly memoryId: string; readonly supersededBy: string }
  /**
   * 按查询检索记忆（M10-03）；主进程按最新 Agent 定义校验范围并累计使用次数。
   */
  readonly recallMemory?: (
    sessionId: string,
    params: {
      readonly agent: RunAgentRef
      readonly query: string
      readonly limit?: number
    },
  ) => { readonly entries: readonly { memoryId: string; scope: MemoryScope; content: string }[] }
  /**
   * 这一轮交给模型的技能（M3-07）。省略或抛出时宿主这一轮不带技能。
   * 只应返回已启用、且没有被同名技能盖住的。
   */
  readonly loadSkills?: (sessionId: string, agent: RunAgentRef) => readonly SkillCatalogEntry[]
  /** 这一轮可用的 MCP 工具（M3-09）。省略表示没有。 */
  readonly resolveMcpTools?: (sessionId: string, agent: RunAgentRef) => readonly McpToolExposure[]
  /**
   * 运行引用的 Agent 定义（M3-11）：宿主据此决定指令、工具选择与上下文策略。省略时宿主按
   * 内置编程助手的行为运行（全部工具、没有额外指令）。普通会话选用团队模板时按会话并入
   * 模板的委派覆盖与协作说明（M7-09）。
   */
  readonly resolveAgentDefinition?: (
    agent: RunAgentRef,
    sessionId?: string,
  ) => AgentDefinition | undefined
  /**
   * 解析一次委派的目标 Agent（M4-02）：已发布定义、模型、凭据、模型配置、权限规则、Skills、MCP 与
   * 工作区方式。返回 undefined 表示目标不存在或未发布。省略时宿主的 `delegate` 报 `run.unsupported`。
   */
  readonly resolveDelegation?: (
    sessionId: string,
    agentId: string,
  ) => HostDelegationTarget | undefined | Promise<HostDelegationTarget | undefined>
  /** 可委派目标的名称与描述（M4-02），用于 `delegate` 工具说明。省略时宿主只列 id。 */
  readonly resolveDelegateTargets?: (
    sessionId: string,
    agentIds: readonly string[],
  ) => readonly HostDelegateTargetInfo[]
  /**
   * 创建隔离工作区（M4-08）。省略时宿主的 `host.workspace.create` 报 `run.unsupported`，写入类委派
   * 回退到共享工作区。
   */
  readonly createIsolatedWorkspace?: (input: {
    readonly projectPath: string
    readonly baseCommit: string
    readonly sessionId: string
    readonly runId: string
    readonly gitDir?: string | undefined
  }) => Promise<IsolatedWorkspaceInfo>
  /** 清理隔离工作区（M4-08）。省略时返回 `cleaned: false`。 */
  readonly cleanupWorkspace?: (runId: string) => Promise<boolean>
  /**
   * 计算隔离工作区中的改动集（M4-09）。省略时宿主的 `host.changeset.create` 报 `run.unsupported`，
   * 子运行的改动不再可审阅。
   */
  readonly createChangeSet?: (
    sessionId: string,
    input: { readonly runId: string; readonly parentRunId?: string | undefined },
  ) => Promise<{
    changeSetId: string
    files: { path: string; added: number; removed: number }[]
  }>
  /** 启动后台命令（M4-14）：会话由连接确定，命令在主进程存活到停止或应用退出。 */
  readonly startCommand?: (
    sessionId: string,
    input: { runId: string; command: string; cwd: string; timeoutSeconds?: number },
  ) => Promise<BackgroundCommand>
  /** 执行宿主的 `host.mcp.call`（M3-09）。省略时报 `run.unsupported`。 */
  readonly callMcpTool?: (
    sessionId: string,
    serverId: string,
    toolName: string,
    input: Readonly<Record<string, unknown>>,
    maxOutputTokens?: number,
  ) => Promise<{ text: string; isError: boolean }>
  /**
   * 自动修复会话的宿主上下文（M8-03）：只有 `kind === 'auto-fix'` 的会话才返回，宿主据此注册
   * `git_commit` / `git_push`。省略或返回 undefined 表示普通会话。
   */
  readonly resolveAutoFix?: (
    sessionId: string,
  ) => AutoFixSessionContext | undefined | Promise<AutoFixSessionContext | undefined>
  /** 在自动修复的监视工作区提交（M8-03）。省略时宿主的 `host.git.commit` 报 `run.unsupported`。 */
  readonly commitGit?: (
    sessionId: string,
    input: { readonly message: string },
  ) => Promise<{ sha: string }>
  /** 推送到 PR 的 head 分支（M8-03）。省略时宿主的 `host.git.push` 报 `run.unsupported`。 */
  readonly pushGit?: (sessionId: string) => Promise<{ sha: string; branch: string }>
  /**
   * 普通会话为刚创建的 PR 开启自动修复监视。省略时宿主的 `host.autofix.watch` 报 `run.unsupported`。
   */
  readonly watchPullRequest?: (
    sessionId: string,
    input: {
      readonly repo?: string | undefined
      readonly prNumber?: number | undefined
      readonly branch?: string | undefined
      readonly baseBranch?: string | undefined
      readonly verifyCommand?: string | undefined
      readonly triggers?: readonly AutoFixTrigger[] | undefined
    },
  ) => Promise<PullRequestWatch>
  /** 读取当前自动修复 PR 某个检查项的完整或分段日志。 */
  readonly checkAutoFixLog?: (
    sessionId: string,
    input: {
      readonly checkRunId?: number | undefined
      readonly checkName?: string | undefined
      readonly offsetChars?: number | undefined
      readonly maxChars?: number | undefined
    },
  ) => Promise<{
    checkRunId: number
    checkName: string
    totalChars: number
    offsetChars: number
    text: string
    truncated: boolean
  }>
  /** 读取当前自动修复 PR 的全部评论。 */
  readonly readAutoFixComments?: (sessionId: string) => Promise<{ comments: GithubReviewComment[] }>
  /**
   * 交互式聊天里管理定时任务（ADR-0053）。省略时相关 `host.schedule.*` 报 `run.unsupported`。
   */
  readonly scheduleChat?: {
    readonly assertAllowed: (sessionId: string) => void
    readonly list: () => readonly ScheduledTask[]
    readonly preview: (spec: ScheduleSpec) => { runs: number[] }
    readonly create: (input: ScheduledTaskCreate & { confirmFullAccess?: true }) => ScheduledTask
    readonly update: (input: ScheduledTaskUpdate & { confirmFullAccess?: true }) => ScheduledTask
    readonly remove: (taskId: string) => void
    readonly setEnabled: (taskId: string, enabled: boolean) => ScheduledTask
  }
}

export interface HostSupervisor {
  startHost(init: HostInit): Promise<HostHandle>
}

type Timer = ReturnType<typeof setTimeout>

/** 主进程知道 seq，宿主不知道。压缩事件的被替换范围在落库前补上。 */
function compactionWithRange(
  events: HostSupervisorOptions['events'],
  sessionId: string,
  event: UnsequencedEvent,
): UnsequencedEvent {
  if (event.type !== 'context.compacted' || event.payload.replacedSeq !== undefined) return event
  const readAfter = events.readAfter
  if (!readAfter) return event
  const range = coveredSeqRange(readAfter(sessionId, 0), event.payload.coversTurns)
  if (!range) return event
  return { ...event, payload: { ...event.payload, replacedSeq: [range[0], range[1]] } }
}

export function createHostSupervisor(options: HostSupervisorOptions): HostSupervisor {
  const startTimeoutMs = options.startTimeoutMs ?? 10_000
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5_000
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 3_000
  const now = options.now ?? Date.now

  return {
    async startHost(init) {
      const { sessionId, runId } = init

      const recordCrash = (error: ErrorInfo) => {
        try {
          options.events.publish([
            { v: 1, sessionId, runId, ts: now(), type: 'session.crashed', payload: { error } },
          ])
        } catch (e) {
          options.onError?.(e)
        }
      }

      let proc: HostProcess
      try {
        proc = options.spawn(sessionId)
      } catch (cause) {
        options.onError?.(cause)
        const error = { code: HostErrorCode.StartFailed }
        recordCrash(error)
        throw new RpcError(error.code)
      }

      let state: HostState = 'starting'
      let heartbeat: Timer | undefined
      let stopping: Promise<HostExit> | undefined
      let resolveExited!: (exit: HostExit) => void
      const exited = new Promise<HostExit>((resolve) => (resolveExited = resolve))

      const endpoint: RpcEndpoint<typeof MainForHost, typeof HostForMain> = createEndpoint(
        proc.channel,
        { local: MainForHost, remote: HostForMain },
      )

      /** 宿主请求、尚未结束的审批。 */
      const approvals = new Set<string>()
      /**
       * 先于请求到达的取消：宿主的事件立即发出，请求要等握手完成后才发出，请求刚发出就取消时
       * 取消可能先到。
       */
      const cancelledEarly = new Set<string>()
      /** 宿主请求、尚未回答的用户提问。 */
      const questions = new Set<string>()
      const cancelledQuestionsEarly = new Set<string>()

      const finish = (exit: HostExit) => {
        if (state === 'stopped' || state === 'crashed') return
        state = exit.reason
        if (heartbeat !== undefined) clearTimeout(heartbeat)
        endpoint.close()
        proc.kill()
        for (const approvalId of approvals) {
          options.cancelApproval?.(sessionId, approvalId)
          if (exit.error) {
            try {
              options.events.publish([
                {
                  v: 1,
                  sessionId,
                  runId,
                  ts: now(),
                  type: 'approval.resolved',
                  payload: { approvalId, decision: 'cancelled', decidedBy: 'system' },
                },
              ])
            } catch (e) {
              options.onError?.(e)
            }
          }
        }
        approvals.clear()
        cancelledEarly.clear()
        for (const questionId of questions) options.cancelQuestion?.(sessionId, questionId)
        questions.clear()
        cancelledQuestionsEarly.clear()
        if (exit.error) recordCrash(exit.error)
        resolveExited(exit)
      }
      const crash = (code: string, params?: ErrorInfo['params']) =>
        finish({ reason: 'crashed', error: params ? { code, params } : { code } })

      proc.onExit((exitCode) => {
        if (state === 'stopping') finish({ reason: 'stopped' })
        else
          crash(state === 'starting' ? HostErrorCode.StartFailed : HostErrorCode.Exited, {
            exitCode,
          })
      })

      endpoint.handle('host.summarize', async ({ transcript }) => {
        const text = await options.summarize?.(sessionId, transcript)
        return text ? { text } : {}
      })

      endpoint.handle('host.sessionBrief', () => {
        const text = options.sessionBrief?.(sessionId)?.trim()
        return text ? { text } : {}
      })

      endpoint.handle('host.agentsMd', () => {
        const loaded = options.loadAgentsMd?.(sessionId)
        if (!loaded) return {}
        const { text, sha256, bytes, truncated, lines } = loaded
        return { text, context: { agentsMd: { sha256, bytes, truncated, lines } } }
      })

      endpoint.handle('host.memory', ({ agent, query }) => {
        try {
          const loaded = options.loadMemory?.(sessionId, agent, query)
          if (!loaded) return {}
          const { text, entries, dropped, truncated, memoryIds, memoryItems } = loaded
          return {
            text,
            entries,
            dropped,
            truncated,
            ...(memoryIds === undefined ? {} : { memoryIds: [...memoryIds] }),
            ...(memoryItems === undefined ? {} : { memoryItems: [...memoryItems] }),
          }
        } catch (error) {
          // 读记忆失败不该让这一轮失败：宿主按没有记忆继续。
          options.onError?.(error)
          return {}
        }
      })

      endpoint.handle('host.memory.remember', ({ runId: sourceRunId, agent, scope, content }) => {
        if (!options.rememberMemory) throw new RpcError('run.unsupported')
        return options.rememberMemory(sessionId, {
          runId: sourceRunId,
          agent,
          scope,
          content,
        })
      })

      endpoint.handle('host.memory.forget', ({ runId: sourceRunId, agent, memoryId }) => {
        if (!options.forgetMemory) throw new RpcError('run.unsupported')
        return options.forgetMemory(sessionId, {
          runId: sourceRunId,
          agent,
          memoryId,
        })
      })

      endpoint.handle('host.memory.update', ({ runId: sourceRunId, agent, memoryId, content }) => {
        if (!options.correctMemory) throw new RpcError('run.unsupported')
        return options.correctMemory(sessionId, {
          runId: sourceRunId,
          agent,
          memoryId,
          content,
        })
      })

      endpoint.handle('host.memory.recall', ({ agent, query, limit }) => {
        if (!options.recallMemory) throw new RpcError('run.unsupported')
        const result = options.recallMemory(sessionId, {
          agent,
          query,
          ...(limit === undefined ? {} : { limit }),
        })
        return { entries: [...result.entries] }
      })

      endpoint.handle('host.skills', () => {
        try {
          return { skills: [...(options.loadSkills?.(sessionId, init.agent) ?? [])] }
        } catch (error) {
          options.onError?.(error)
          return { skills: [] }
        }
      })

      endpoint.handle('host.mcp.call', async ({ serverId, toolName, input, maxOutputTokens }) => {
        if (!options.callMcpTool) throw new RpcError('run.unsupported')
        return options.callMcpTool(sessionId, serverId, toolName, input, maxOutputTokens)
      })

      endpoint.handle('changes.record', (input) => {
        if (!options.recordChange) throw new RpcError('run.unsupported')
        return options.recordChange(sessionId, runId, input)
      })

      endpoint.handle('host.delegate', async ({ agent }) => {
        if (!options.resolveDelegation) throw new RpcError('run.unsupported')
        const target = await options.resolveDelegation(sessionId, agent)
        if (!target) throw new RpcError('delegation.agent_not_published', { agent })
        return target
      })

      endpoint.handle('host.delegate.targets', ({ agents }) => ({
        targets: [...(options.resolveDelegateTargets?.(sessionId, agents) ?? [])],
      }))

      endpoint.handle('host.workspace.create', async (input) => {
        if (!options.createIsolatedWorkspace) throw new RpcError('run.unsupported')
        return options.createIsolatedWorkspace(input)
      })

      endpoint.handle('host.workspace.cleanup', async ({ runId: childRunId }) => ({
        cleaned: (await options.cleanupWorkspace?.(childRunId)) ?? false,
      }))

      endpoint.handle('host.changeset.create', async (input) => {
        if (!options.createChangeSet) throw new RpcError('run.unsupported')
        return options.createChangeSet(sessionId, input)
      })

      endpoint.handle('host.command.start', async (input) => {
        if (!options.startCommand) throw new RpcError('run.unsupported')
        return options.startCommand(sessionId, {
          runId: input.runId,
          command: input.command,
          cwd: input.cwd,
          ...(input.timeoutSeconds === undefined ? {} : { timeoutSeconds: input.timeoutSeconds }),
        })
      })

      endpoint.handle('host.git.commit', async ({ message }) => {
        if (!options.commitGit) throw new RpcError('run.unsupported')
        return options.commitGit(sessionId, { message })
      })
      endpoint.handle('host.git.push', async () => {
        if (!options.pushGit) throw new RpcError('run.unsupported')
        return options.pushGit(sessionId)
      })
      endpoint.handle('host.autofix.watch', async (input) => {
        if (!options.watchPullRequest) throw new RpcError('run.unsupported')
        return options.watchPullRequest(sessionId, input)
      })
      endpoint.handle('host.autofix.checkLog', async (input) => {
        if (!options.checkAutoFixLog) throw new RpcError('run.unsupported')
        return options.checkAutoFixLog(sessionId, input)
      })
      endpoint.handle('host.autofix.comments', async () => {
        if (!options.readAutoFixComments) throw new RpcError('run.unsupported')
        return options.readAutoFixComments(sessionId)
      })

      const scheduleChat = options.scheduleChat
      endpoint.handle('host.schedule.list', () => {
        if (!scheduleChat) throw new RpcError('run.unsupported')
        scheduleChat.assertAllowed(sessionId)
        return { tasks: [...scheduleChat.list()] }
      })
      endpoint.handle('host.schedule.preview', ({ spec }) => {
        if (!scheduleChat) throw new RpcError('run.unsupported')
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.preview(spec)
      })
      endpoint.handle('host.schedule.create', (input) => {
        if (!scheduleChat) throw new RpcError('run.unsupported')
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.create(input as ScheduledTaskCreate & { confirmFullAccess?: true })
      })
      endpoint.handle('host.schedule.update', (input) => {
        if (!scheduleChat) throw new RpcError('run.unsupported')
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.update(input as ScheduledTaskUpdate & { confirmFullAccess?: true })
      })
      endpoint.handle('host.schedule.remove', ({ taskId }) => {
        if (!scheduleChat) throw new RpcError('run.unsupported')
        scheduleChat.assertAllowed(sessionId)
        scheduleChat.remove(taskId)
        return {}
      })
      endpoint.handle('host.schedule.setEnabled', ({ taskId, enabled }) => {
        if (!scheduleChat) throw new RpcError('run.unsupported')
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.setEnabled(taskId, enabled)
      })

      endpoint.handle('host.snapshot', (snapshot) => {
        if (!options.recordSnapshot) throw new RpcError('run.unsupported')
        options.recordSnapshot(sessionId, snapshot)
        return {}
      })

      endpoint.handle('host.approval.request', async (request) => {
        if (!options.requestApproval) throw new RpcError('run.unsupported')
        if (cancelledEarly.delete(request.approvalId)) {
          throw new RpcError('approval.cancelled', { approvalId: request.approvalId })
        }
        approvals.add(request.approvalId)
        try {
          return await options.requestApproval(sessionId, runId, request)
        } finally {
          approvals.delete(request.approvalId)
        }
      })
      endpoint.on('host.approval.cancelled', ({ approvalId }) => {
        if (!approvals.delete(approvalId)) {
          cancelledEarly.add(approvalId)
          return
        }
        options.cancelApproval?.(sessionId, approvalId)
      })

      endpoint.handle('host.question.request', async (request) => {
        if (!options.requestQuestion) throw new RpcError('run.unsupported')
        if (cancelledQuestionsEarly.delete(request.questionId)) {
          throw new RpcError('question.cancelled', { questionId: request.questionId })
        }
        questions.add(request.questionId)
        try {
          return await options.requestQuestion(sessionId, request)
        } finally {
          questions.delete(request.questionId)
        }
      })
      endpoint.on('host.question.cancelled', ({ questionId }) => {
        if (!questions.delete(questionId)) {
          cancelledQuestionsEarly.add(questionId)
          return
        }
        options.cancelQuestion?.(sessionId, questionId)
      })

      endpoint.on('host.event', ({ event }) => {
        if (state !== 'running' && state !== 'starting') return
        if (event.sessionId !== sessionId) {
          options.onError?.(
            new RpcError('rpc.invalid_params', { expected: sessionId, actual: event.sessionId }),
          )
          return
        }
        try {
          options.events.publish([compactionWithRange(options.events, sessionId, event)])
        } catch (e) {
          options.onError?.(e)
        }
      })

      const scheduleHeartbeat = () => {
        heartbeat = setTimeout(() => {
          heartbeat = undefined
          endpoint.request('host.heartbeat', {}, { timeoutMs: heartbeatTimeoutMs }).then(
            () => {
              if (state === 'running') scheduleHeartbeat()
            },
            () => {
              if (state === 'running') crash(HostErrorCode.Unresponsive)
            },
          )
        }, heartbeatIntervalMs)
      }

      // 握手与初始化在总时限内完成
      const started = (async () => {
        await endpoint.ready
        const modelConfig = options.resolveModelConfig?.(init.model, sessionId)
        const permissionRules = options.resolvePermissionRules?.(sessionId, init.agent)
        const permissionMode = options.resolvePermissionMode?.(sessionId)
        const checkpoints = options.resolveCheckpoints?.(sessionId)
        const git = options.resolveGit?.()
        const instructions = options.resolveInstructions?.()
        const shell = options.resolveShell?.()
        const sandbox = await options.resolveSandbox?.()
        const mcpTools = options.resolveMcpTools?.(sessionId, init.agent)
        const agentDefinition = options.resolveAgentDefinition?.(init.agent, sessionId)
        const credential = await options.resolveCredential?.(init.model)
        const autoFix = await options.resolveAutoFix?.(sessionId)
        const artifactsDir = options.resolveArtifactsDir?.(sessionId)
        await endpoint.request(
          'host.init',
          {
            ...init,
            ...(autoFix ? { autoFix } : {}),
            ...(artifactsDir ? { artifactsDir } : {}),
            ...(agentDefinition ? { agentDefinition } : {}),
            ...(credential ? { credential: { apiKey: credential.apiKey } } : {}),
            ...(modelConfig ? { modelConfig } : {}),
            ...(permissionRules ? { permissionRules } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(checkpoints ? { checkpoints } : {}),
            ...(git ? { git: { binary: git.binary, ...(git.env ? { env: git.env } : {}) } } : {}),
            ...(instructions ? { instructions } : {}),
            ...(shell ? { shell } : {}),
            ...(sandbox ? { sandbox } : {}),
            ...(mcpTools && mcpTools.length > 0 ? { mcpTools: [...mcpTools] } : {}),
          },
          { timeoutMs: startTimeoutMs },
        )
      })()
      let startTimer: Timer | undefined
      const timedOut = new Promise<never>((_, reject) => {
        startTimer = setTimeout(
          () => reject(new RpcError('rpc.timeout', { timeoutMs: startTimeoutMs })),
          startTimeoutMs,
        )
      })
      const exitedEarly = exited.then(() => {
        throw new RpcError(HostErrorCode.Exited)
      })
      exitedEarly.catch(() => undefined)
      timedOut.catch(() => undefined)
      try {
        await Promise.race([started, timedOut, exitedEarly])
      } catch (cause) {
        options.onError?.(cause)
        const params: ErrorInfo['params'] =
          cause instanceof RpcError ? { cause: cause.code } : undefined
        if (state === 'starting') crash(HostErrorCode.StartFailed, params)
        started.catch(() => undefined)
        throw new RpcError(HostErrorCode.StartFailed)
      } finally {
        clearTimeout(startTimer)
      }

      state = 'running'
      scheduleHeartbeat()

      const call = async (
        method: 'host.prompt' | 'host.abort',
        params: object,
        o?: RequestOptions,
      ) => {
        await endpoint.request(method, params as never, o)
      }

      return {
        sessionId,
        runId,
        pid: proc.pid,
        state: () => state,
        prompt: (params) => call('host.prompt', params),
        abort: (reason) => call('host.abort', { reason }),
        compact: async () => {
          const result = await endpoint.request('host.compact', {}, { timeoutMs: 120_000 })
          return result.compacted
        },
        async refreshPermissions() {
          if (state !== 'running' || !options.resolvePermissionRules) return
          const permissionMode = options.resolvePermissionMode?.(sessionId)
          await endpoint.request('host.permissions.update', {
            rules: options.resolvePermissionRules(sessionId, init.agent),
            ...(permissionMode ? { permissionMode } : {}),
          })
        },
        exited,
        stop() {
          if (stopping) return stopping
          if (state !== 'running') return (stopping = exited)
          state = 'stopping'
          if (heartbeat !== undefined) clearTimeout(heartbeat)
          const force = setTimeout(() => finish({ reason: 'stopped' }), shutdownTimeoutMs)
          endpoint
            .request('host.shutdown', {}, { timeoutMs: shutdownTimeoutMs })
            .catch(() => finish({ reason: 'stopped' }))
          stopping = exited.finally(() => clearTimeout(force))
          return stopping
        },
      }
    },
  }
}
