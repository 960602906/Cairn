/** 宿主监督器的公开类型（M11-06 从 host-supervisor.ts 拆出）。 */
import type {
  AgentCreationInput,
  AgentDefinition,
  AgentDetail,
  AgentSource,
  AgentSummary,
  AgentUpdateInput,
  AskUserRequest,
  AskUserResponse,
  BackgroundCommand,
  DelegationPolicy,
  FileChangeInput,
  HostApprovalRequest,
  HostApprovalResponse,
  ErrorInfo,
  HostModelConfig,
  IsolatedWorkspaceInfo,
  MemoryScope,
  ModelRef,
  PermissionRule,
  PermissionMode,
  RunAgentRef,
  RunSnapshotInput,
  SandboxCapability,
  SandboxPolicy,
  SandboxUnavailableBehavior,
  SessionMessage,
  SessionMessageKind,
  ShellPreference,
  SkillCatalogEntry,
  McpServerDetail,
  McpServerInput,
  McpServerSummary,
  McpToolExposure,
  ScheduleSpec,
  ScheduledTask,
  ScheduledTaskCreate,
  ScheduledTaskUpdate,
  HostForMain,
  WebFetchResult,
  WebSearchResponse,
  BrowserPreviewResult,
  HookConfig,
  HookAgentList,
  HookWriteInput,
  HookPatchInput,
} from '@cairn/protocol'
import type { z } from 'zod'
import type { ResolvedCredential } from '@cairn/core'
import type { SessionEventService } from './event-service.js'
import type { SpawnHost } from './host-process.js'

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
  | 'mcpToolLoading'
  | 'agentDefinition'
  | 'sandbox'
  | 'artifactsDir'
  | 'secondaryRoots'
  | 'hooks'
  | 'safeMode'
>

/** 命令沙箱的初始化配置（M5-04）；由沙箱服务解析，随 `host.init` 下发。 */
export interface HostSandboxInit {
  readonly policy: SandboxPolicy
  readonly capability: SandboxCapability
  readonly unavailable: SandboxUnavailableBehavior
  readonly appContainerName?: string
  readonly proxyEnv?: Readonly<Record<string, string>>
}

/** 会话的检查点位置（M1-12b）：项目的影子仓库目录与会话的引用。 */
export interface HostCheckpointLocation {
  readonly gitDir: string
  readonly ref: string
  /** 副目录各自的影子仓库与引用；与主目录共用同一会话引用。 */
  readonly secondary?: {
    readonly path: string
    readonly gitDir: string
    readonly ref: string
  }[]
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
  refreshHooks(): Promise<void>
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
  /** 用户生命周期 Hooks（M13-04）：主进程已按项目信任过滤的全局 + 项目配置。 */
  readonly resolveHooks?: (sessionId: string) => readonly HookConfig[] | undefined
  /** MCP 工具按需懒加载策略（M15-02）。 */
  readonly resolveMcpToolLoading?: () =>
    { readonly mode?: 'auto' | 'eager' | 'lazy'; readonly threshold?: number } | undefined
  /** 命令执行使用的 shell（M2-09，设置服务）；省略或返回 undefined 时不传（宿主按 `auto`）。 */
  readonly resolveShell?: () => ShellPreference | undefined
  /** 会话的检查点位置（M1-12b）；省略或返回 undefined 时宿主不创建检查点。 */
  readonly resolveCheckpoints?: (sessionId: string) => HostCheckpointLocation | undefined
  /** 会话的独立产物目录（ADR-0059）；提供后下发给宿主启用 `@artifacts/…`。 */
  readonly resolveArtifactsDir?: (sessionId: string) => string | undefined
  /** 项目副目录（多目录工作区）；会话 worktree 不改变这些路径。 */
  readonly resolveSecondaryRoots?: (sessionId: string) => readonly string[]
  /** 检查点使用的 Git（M5-03）；省略时不传，宿主用 PATH 中的 `git`。 */
  readonly resolveGit?: () => HostGit | undefined
  /**
   * 启动宿主前确保会话工作区可用（被回收的会话工作区先从快照恢复）。
   * 失败时按启动失败处理，不落到项目目录继续运行。
   */
  readonly ensureWorkspace?: (sessionId: string) => Promise<void> | undefined
  /** 命令沙箱（M5-04）；省略时不传，宿主按平台不支持处理。 */
  readonly resolveSandbox?: () => Promise<HostSandboxInit | undefined> | HostSandboxInit | undefined
  /**
   * 绑定沙箱网络审计上下文（M15-07）：宿主前台 `run_command` 经代理被拦时写入 `sandbox.network.blocked`。
   * 在 `host.init` 之前调用，与会话的 `runId` 对应。
   */
  readonly prepareSandboxNetworkAudit?: (sessionId: string, runId: string) => Promise<void> | void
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
  /**
   * Agent 管理（`list_agents` / `get_agent` / `create_agent` / `update_agent` / `delete_agent`）。
   * 内置只读、运行引用检查与校验由实现方负责；省略时报 `run.unsupported`。
   */
  readonly hookAdmin?: {
    list(sessionId: string): HookAgentList
    create(sessionId: string, input: HookWriteInput): HookAgentList
    update(sessionId: string, input: HookPatchInput): HookAgentList
    delete(
      sessionId: string,
      input: { readonly hookId: string; readonly fingerprint: string },
    ): HookAgentList
  }
  readonly agentAdmin?: {
    list(input: {
      readonly includeArchived?: boolean | undefined
      readonly source?: AgentSource | undefined
      readonly status?: 'draft' | 'published' | undefined
      readonly query?: string | undefined
      /** 由宿主注入：列出受信任项目的 `.cairn/agents/*.md`（M13-05）。 */
      readonly sessionId?: string | undefined
    }): { readonly agents: AgentSummary[] }
    get(input: { readonly agentId: string; readonly version?: number | undefined }): AgentDetail
    create(input: AgentCreationInput): AgentDetail
    update(input: AgentUpdateInput): AgentDetail
    delete(input: { readonly agentId: string }): Record<string, never>
  }
  /**
   * MCP 管理（`list_mcp_servers` / `get_mcp_server` / `create_mcp_server` / `update_mcp_server` /
   * `delete_mcp_server`）。与设置页共用 `mcp_servers` 存储；省略时报 `run.unsupported`。
   */
  readonly mcpAdmin?: {
    list(): { readonly servers: readonly McpServerSummary[] }
    get(input: { readonly serverId: string }): McpServerDetail
    create(input: McpServerInput): Promise<McpServerDetail>
    update(input: {
      readonly serverId: string
      readonly server: McpServerInput
    }): Promise<McpServerDetail>
    delete(input: { readonly serverId: string }): Record<string, never>
  }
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
  ) =>
    | { readonly entries: readonly { memoryId: string; scope: MemoryScope; content: string }[] }
    | Promise<{
        readonly entries: readonly { memoryId: string; scope: MemoryScope; content: string }[]
      }>
  /**
   * 跨会话消息（ADR-0067）：可发送消息的同项目会话（不含自己与已归档）。省略时宿主看到空列表。
   */
  readonly listMessageTargets?: (
    sessionId: string,
  ) => readonly { readonly sessionId: string; readonly title: string }[]
  /**
   * 跨会话消息（ADR-0067）：给同项目会话发一条消息；拒绝时抛出 `RpcError`（如跨项目、目标已归档），
   * 宿主把原因交给模型。省略时宿主的 `send_message` 报 `run.unsupported`。
   */
  readonly sendSessionMessage?: (
    sessionId: string,
    params: {
      readonly toSessionId: string
      readonly kind: SessionMessageKind
      readonly title?: string | undefined
      readonly content: string
      readonly replyToMessageId?: string | undefined
    },
  ) => { readonly messageId: string }
  /**
   * 跨会话消息（ADR-0067）：当前会话的未读消息（一批，最多 10 条）与是否还有更多。
   * 省略或抛出时宿主这一轮不带跨会话消息。
   */
  readonly loadUnreadMessages?: (sessionId: string) => {
    readonly messages: readonly SessionMessage[]
    readonly hasMore: boolean
  }
  /** 按 id 读取发给当前会话的消息全文；其他会话的消息报 `session_message.not_found`。 */
  readonly loadMessage?: (sessionId: string, messageId: string) => SessionMessage
  /** 跨会话消息（ADR-0067）：把消息标记为已读（进入轮次并注入上下文后）。 */
  readonly markMessagesRead?: (sessionId: string, messageIds: readonly string[]) => void
  /** 只读读取主工作区文件（ADR-0067 §6，`read_main_file` 工具）：路径相对会话所属项目根目录。
   * 省略时宿主的 `host.mainFile.read` 报 `run.unsupported`。
   */
  readonly readMainFile?: (
    sessionId: string,
    path: string,
  ) => Promise<{ readonly content: string; readonly size: number; readonly truncated: boolean }>
  /**
   * 抓取公开网页（M13-01，`web_fetch` 工具）：主进程负责 SSRF 防护、体积 / 超时限制与 HTML→Markdown。
   * 省略时宿主的 `host.web.fetch` 报 `run.unsupported`。
   */
  readonly webFetch?: (url: string, maxOutputTokens?: number) => Promise<WebFetchResult>
  /**
   * 联网搜索（M13-01，`web_search` 工具）：搜索 Key 只在主进程解析。
   * 省略时宿主的 `host.web.search` 报 `run.unsupported`。
   */
  readonly webSearch?: (query: string, maxResults?: number) => Promise<WebSearchResponse>
  /**
   * 这一轮交给模型的技能（M3-07）。省略或抛出时宿主这一轮不带技能。
   * 只应返回已启用、且没有被同名技能盖住的。
   */
  readonly loadSkills?: (sessionId: string, agent: RunAgentRef) => readonly SkillCatalogEntry[]
  /** 按需规则正文（M14/M16），注入 `buildSystemPrompt` 的 `scopedRules`。 */
  readonly loadScopedRules?: (sessionId: string) => string | undefined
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
  /** 当前会话运行的委派策略（M13-05），含受信任项目 Agent。 */
  readonly resolveDelegationPolicy?: (sessionId: string, agent: RunAgentRef) => DelegationPolicy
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
  /** 查询语言服务端（LSP）。 */
  readonly lspQuery?: (params: {
    readonly workspacePath: string
    readonly operation: 'definition' | 'references' | 'hover' | 'diagnostics' | 'symbols'
    readonly filePath: string
    readonly line?: number | undefined
    readonly character?: number | undefined
    readonly query?: string | undefined
    readonly limit?: number | undefined
  }) => Promise<{
    readonly available: boolean
    readonly serverName?: string | undefined
    readonly text: string
    readonly isError?: boolean | undefined
  }>
  /** 写文件后通知活跃的 LSP 同步变更并返回增量 error 诊断摘要（M13-06）。 */
  readonly lspNotifyFileChanged?: (params: {
    readonly workspacePath: string
    readonly filePath: string
    readonly content: string
  }) => Promise<{
    readonly diagnosticsText?: string
    readonly diagnosticsPending?: boolean
    readonly introduced?: number
    readonly resolvedCount?: number
    readonly preExistingCount?: number
    readonly related?: {
      readonly filePath: string
      readonly line: number
      readonly character: number
      readonly message: string
      readonly source?: string | undefined
    }[]
  }>
  /** 本地回环浏览器预览（M13-07）：主进程离屏窗口采集控制台、DOM 与截图。 */
  readonly browserPreview?: (params: {
    readonly url: string
    readonly waitTimeoutMs?: number | undefined
  }) => Promise<BrowserPreviewResult>
  /** 安全模式（M13-07）：随 `host.init` 下发，禁用浏览器预览等本地能力。 */
  readonly resolveSafeMode?: () => boolean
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

/** 主进程知道 seq，宿主不知道。压缩事件的被替换范围在落库前补上。 */
