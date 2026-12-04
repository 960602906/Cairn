import type { SessionView } from '@cairn/core'
import type {
  ActivityDecision,
  ActivityListResult,
  AgentDefinitionRef,
  AgentDetail,
  AgentDiff,
  AgentDiffEndpoint,
  AgentDraftInput,
  AgentEffectiveConfig,
  AgentSource,
  AgentSummary,
  AgentTeamDetail,
  AgentTeamSummary,
  AgentTeamVersionSummary,
  AgentVersionSummary,
  AppInfo,
  AppLicenses,
  ApprovalDecision,
  AskUserResolution,
  AutoFixStatus,
  AutoFixTrigger,
  BackgroundCommand,
  BackgroundCommandOutput,
  ChangeSetConflictResolution,
  ChangeSetInfo,
  ChangeSetSummary,
  CheckpointRestorePlan,
  ErrorInfo,
  ExternalTerminalInfo,
  FileChangeSummary,
  FileContent,
  FileSearchEntry,
  HubMcpCard,
  HubSkillCard,
  IconSource,
  MainForRenderer,
  McpLogEntry,
  McpServerDetail,
  McpServerInput,
  McpServerSummary,
  McpStatusEvent,
  McpToolSummary,
  MemoryEntry,
  MemoryScope,
  MemoryStatus,
  ModelRef,
  OfficialCatalogOrigin,
  PendingApproval,
  PendingQuestion,
  PermissionEffect,
  PermissionRule,
  PermissionRuleEntry,
  ProjectSummary,
  PromptAgent,
  ProviderConfig,
  ReasoningEffort,
  RunInspectResult,
  SandboxStatus,
  SchedulePreview,
  ScheduleSpec,
  ScheduledTask,
  ScheduledTaskCreate,
  ScheduledTaskUpdate,
  SessionSummary,
  Settings,
  SettingsPatch,
  ShellPreference,
  SkillDetail,
  SkillInstallSource,
  SkillSource,
  SkillSummary,
  TeamDraftInput,
  ToolCategory,
  UpdateStatus,
} from '@cairn/protocol'
import type { z } from 'zod'
import type { StoreApi } from 'zustand/vanilla'
import type { MainApi } from '../api.js'
import type { DraftAttachment } from '../composer-attachments.js'

type Requests = (typeof MainForRenderer)['requests']
export type ProviderTestResult = z.output<Requests['provider.test']['result']>
export type ProviderModelsResult = z.output<Requests['provider.models']['result']>

/** 凭据状态（M6-04）：不可用时带上原因，界面据此给出具体说明。 */
export type CredentialStatus = z.output<Requests['credentials.status']['result']>

/** 已安装的供应商插件与无法加载的文件（ADR-0050）。 */
export type ProviderPluginList = z.output<Requests['providerPlugin.list']['result']>
export type ProviderPluginInstall = z.output<Requests['providerPlugin.install']['result']>
export type ProviderCatalogList = z.output<Requests['providerCatalog.list']['result']>
export type ProviderCatalogPreview = z.output<Requests['providerCatalog.preview']['result']>
export type TeamCatalogList = z.output<Requests['teamCatalog.list']['result']>
export type TeamCatalogPreview = z.output<Requests['teamCatalog.preview']['result']>
export type TeamCatalogSync = z.output<Requests['teamCatalog.sync']['result']>
export type TeamPluginInstall = z.output<Requests['teamPlugin.install']['result']>
export type AgentCatalogList = z.output<Requests['agentCatalog.list']['result']>
export type AgentCatalogPreview = z.output<Requests['agentCatalog.preview']['result']>
export type AgentCatalogSync = z.output<Requests['agentCatalog.sync']['result']>
export type AgentPluginInstall = z.output<Requests['agentPlugin.install']['result']>
export type AgentPluginList = z.output<Requests['agentPlugin.list']['result']>
export type TeamPluginList = z.output<Requests['teamPlugin.list']['result']>
/** 已安装的主题插件与官方主题目录。 */
export type ThemePluginList = z.output<Requests['themePlugin.list']['result']>
export type ThemePluginInstall = z.output<Requests['themePlugin.install']['result']>
export type ThemeCatalogList = z.output<Requests['themeCatalog.list']['result']>
export type ThemeCatalogPreview = z.output<Requests['themeCatalog.preview']['result']>

/** 目录操作的结果：失败时带回错误码，由目录界面就地说明（目录不可达不影响其余功能）。 */
export type Outcome<T> =
  { readonly ok: true; readonly result: T } | { readonly ok: false; readonly error: ErrorInfo }

/** 安装插件的结果：文件无效时带回错误码，由安装界面就地说明，不写全局 `error`。 */
export type ProviderPluginInstallOutcome =
  | { readonly ok: true; readonly result: ProviderPluginInstall }
  | { readonly ok: false; readonly error: ErrorInfo }

/** 安装团队插件的结果：无效文件时带回错误码，由安装界面就地说明。 */
export type TeamPluginInstallOutcome =
  | { readonly ok: true; readonly result: TeamPluginInstall }
  | { readonly ok: false; readonly error: ErrorInfo }

/** 安装 Agent 插件的结果：无效文件时带回错误码，由安装界面就地说明。 */
export type AgentPluginInstallOutcome =
  | { readonly ok: true; readonly result: AgentPluginInstall }
  | { readonly ok: false; readonly error: ErrorInfo }

/**
 * 目标命令的结果（ADR-0047）。失败时带回错误码而不写全局 `error`：
 * 指令与目标面板按错误码给具体提示（例如已有目标、运行中、待审计划）。
 */
export type GoalActionOutcome =
  { readonly ok: true } | { readonly ok: false; readonly code: string }

export interface InspectionState {
  readonly loading: boolean
  readonly result: RunInspectResult | undefined
  readonly error: ErrorInfo | undefined
}

export interface SessionState {
  /** 会话列表（按最近更新排序，由主进程决定）。 */
  readonly sessions: readonly SessionSummary[]
  /** 侧栏是否列出已归档的会话；关闭时 `session.list` 不带上 `includeArchived`。 */
  readonly showArchivedSessions: boolean
  /** 各会话的事件投影。 */
  readonly views: Readonly<Record<string, SessionView>>
  readonly activeSessionId: string | undefined
  /** 已发送输入、等待这一轮开始的会话。 */
  readonly awaitingTurn: Readonly<Record<string, true>>
  /** 各会话的未决审批（按请求顺序）；只读取当前会话的。 */
  readonly approvals: Readonly<Record<string, readonly PendingApproval[]>>
  /** 各会话的未回答提问（`ask_user`，按请求顺序）；只读取当前会话的。 */
  readonly questions: Readonly<Record<string, readonly PendingQuestion[]>>
  /** 各会话的文件改动记录（按发生顺序）；只读取当前会话的。 */
  readonly changes: Readonly<Record<string, readonly FileChangeSummary[]>>
  /** 各会话的改动集汇总（按创建顺序）；只读取当前会话的。 */
  readonly changeSets: Readonly<Record<string, readonly ChangeSetSummary[]>>
  /** 改动集汇总正在读取。 */
  readonly changeSetsLoading: Readonly<Record<string, boolean>>
  /** 已读取的改动集详情，键为 changeSetId。 */
  readonly changeSetDetails: Readonly<Record<string, ChangeSetInfo>>
  /** 改动集详情正在读取，键为 changeSetId。 */
  readonly changeSetLoading: Readonly<Record<string, boolean>>
  /** 改动集读取或操作失败，键为 changeSetId。 */
  readonly changeSetErrors: Readonly<Record<string, ErrorInfo>>
  /** 已打开过的项目（按打开时间倒序）。 */
  readonly projects: readonly ProjectSummary[]
  /** 最近读取或保存的设置；读取之前为 undefined。 */
  readonly settings: Settings | undefined
  /** 已安装的供应商插件（ADR-0050）；读取之前为 undefined。 */
  readonly providerPlugins: ProviderPluginList | undefined
  /** 已安装的主题插件；读取之前为 undefined。 */
  readonly themePlugins: ThemePluginList | undefined
  readonly agentPlugins: AgentPluginList | undefined
  readonly teamPlugins: TeamPluginList | undefined
  /** 应用版本与构建信息（M5-01）；关于页读取之前为 undefined。 */
  readonly appInfo: AppInfo | undefined
  /** 自动更新状态（M5-07）；更新设置与提示读取之前为 undefined。 */
  readonly updateStatus: UpdateStatus | undefined
  /** 最近一次失败的错误；界面显示后可以清除。 */
  readonly error: ErrorInfo | undefined
  /** 已保存的 Agent（M3-12）：内置编程助手加上用户与导入的 Agent。 */
  readonly agents: readonly AgentSummary[]
  /** 团队模板（M7-09）：输入框选择器用；应用启动时读取，设置页改动后刷新。 */
  readonly teams: readonly AgentTeamSummary[] | undefined
  /** 最近在会话里选用过的 Agent，最近的在前。 */
  readonly recentAgents: readonly string[]
  /** 运行检查器的按需结果，键为 `inspectionKey(sessionId, runId)`。 */
  readonly inspections: Readonly<Record<string, InspectionState>>
  /** 跨会话活动中心快照（M4-07）；读取之前为 undefined。 */
  readonly activity: ActivityListResult | undefined
  /** 活动中心正在读取快照。 */
  readonly activityLoading: boolean
  /** 活动中心最近一次读取失败。 */
  readonly activityError: ErrorInfo | undefined
  /** 自动修复监视（M8-02）：全局暂停、监视列表与最近的任务；读取之前为 undefined。 */
  readonly autofix: AutoFixStatus | undefined
  /** 定时任务（ADR-0053）；读取之前为空数组。 */
  readonly schedule: readonly ScheduledTask[]
  readonly scheduleLoaded: boolean
  /** 后台命令（M4-14）：跨会话的活动进程与已结束记录。 */
  readonly commands: readonly BackgroundCommand[]
  readonly commandsLoading: boolean
  /** 已读取的后台命令输出，键为 commandId。 */
  readonly commandOutputs: Readonly<Record<string, BackgroundCommandOutput>>
}

export interface SessionActions {
  refreshSessions(): Promise<void>
  /** 新建会话并选中，返回会话 id；失败时返回 undefined。 */
  createSession(projectPath: string, title?: string): Promise<string | undefined>
  /** 重命名会话（M2-02），成功后刷新列表；返回是否成功。 */
  renameSession(sessionId: string, title: string): Promise<boolean>
  /** 置顶 / 取消置顶会话，成功后刷新列表；返回是否成功。 */
  setSessionPinned(sessionId: string, pinned: boolean): Promise<boolean>
  /** 把整个会话导出为 Markdown 复制到剪贴板；返回是否成功。 */
  copyTranscript(sessionId: string): Promise<boolean>
  /** 导出为 `.md` 文件（主进程弹保存对话框）；返回是否写入（用户取消时为 false）。 */
  exportTranscript(sessionId: string): Promise<boolean>
  /**
   * 在消息正文里搜索（⌘K 的全文模式）：每个会话最多一条结果，`snippet` 是命中附近的片段。
   * 失败时返回 undefined。
   */
  searchMessages(
    query: string,
    includeArchived: boolean,
  ): Promise<readonly { readonly sessionId: string; readonly snippet: string }[] | undefined>
  /** 删除（归档）会话（M2-02）：是当前会话时先取消选中；成功后刷新列表。 */
  archiveSession(sessionId: string): Promise<boolean>
  /** 取消归档（M2-02）：会话重新出现在默认列表里；成功后刷新列表。 */
  unarchiveSession(sessionId: string): Promise<boolean>
  /** 彻底删除已归档的会话（不可恢复）；成功后刷新列表。 */
  deleteSession(sessionId: string): Promise<boolean>
  /** 是否在侧栏列出已归档的会话；切换后重新读取列表。 */
  setShowArchivedSessions(show: boolean): Promise<void>
  /** 更换会话的模型（M2-04），下一轮生效；返回是否成功。 */
  setSessionModel(sessionId: string, model: ModelRef): Promise<boolean>
  /** 设定本会话的思考强度（下一轮生效）；返回是否成功。 */
  setSessionThinkingLevel(sessionId: string, thinkingLevel: ReasoningEffort): Promise<boolean>
  /** 选中会话并订阅其事件；传 undefined 取消选中。 */
  selectSession(sessionId: string | undefined): Promise<void>
  /**
   * 向当前会话发送文本输入；没有发送（空输入、未选中会话或请求失败）时返回 false。
   * `mode` 省略或为 `normal` 时不传给主进程，避免改掉已有调用的请求体。
   * `references` 带上 `/技能名` 与 `@Agent名`；`agentNames` 用来把这些名字从文件引用里排除。
   */
  sendPrompt(
    text: string,
    mode?: 'normal' | 'plan',
    references?: {
      readonly skills?: readonly string[]
      readonly agents?: readonly PromptAgent[]
      readonly agentNames?: readonly string[]
      /** 待发送的附件（ADR-0052）；只有附件、没有文字也可以发送。 */
      readonly attachments?: readonly DraftAttachment[]
    },
  ): Promise<boolean>
  /**
   * 编辑一条用户消息并重发：主进程从这条消息开始回退对话，再用新文本开始一轮。
   * 引用（`@` 文件、`@Agent`）按新文本重新展开；失败时返回 false，编辑器保持打开。
   */
  editMessage(
    messageId: string,
    text: string,
    references?: {
      readonly agents?: readonly PromptAgent[]
      readonly agentNames?: readonly string[]
      /** 原消息里的附件；编辑文字时保留它们（ADR-0052）。 */
      readonly attachments?: readonly DraftAttachment[]
    },
  ): Promise<boolean>
  /** 重新生成这一轮的回复：回退这一轮并按原输入重新开始。失败时返回 false。 */
  regenerate(messageId: string): Promise<boolean>
  /** 删除这一轮：移除用户消息与助手回复，不自动恢复工作区文件。失败时返回 false。 */
  deleteTurn(messageId: string): Promise<boolean>
  /**
   * 新建目标并立即开始第一轮（ADR-0047）；失败时返回错误码。
   * `prompt` 是第一轮用户消息；省略时用 `condition`。
   */
  setGoal(sessionId: string, condition: string, prompt?: string): Promise<GoalActionOutcome>
  /** 暂停目标的自动续轮；不中止正在跑的一轮。 */
  pauseGoal(sessionId: string): Promise<GoalActionOutcome>
  /** 恢复暂停的目标；预算耗尽时只触发最终判定，不开始新轮。 */
  resumeGoal(sessionId: string): Promise<GoalActionOutcome>
  /** 结束目标；对已结束的目标幂等。 */
  clearGoal(sessionId: string): Promise<GoalActionOutcome>
  /** 更新未结束目标的完成条件；与当前相同则无操作。 */
  updateGoalCondition(sessionId: string, condition: string): Promise<GoalActionOutcome>
  /**
   * 输入框 `@` 引用的候选（ADR-0037）：在会话工作区或项目目录里按路径搜。
   * 失败时返回空列表，不弹错误：打字过程中的搜索失败不值得打断用户。
   */
  searchFiles(
    scope: { readonly sessionId: string } | { readonly projectId: string },
    query: string,
    limit?: number,
  ): Promise<{ entries: FileSearchEntry[]; truncated: boolean }>
  /**
   * 把助手消息里的文件引用解析成项目内的相对路径（引用 → 真实路径，正文里的文件名据此变成可点的路径）。
   * 失败时返回空映射，不打断渲染。
   */
  pathsExist(projectId: string, paths: readonly string[]): Promise<ReadonlyMap<string, string>>
  /** 批准待审计划。`steps` 是改过的步骤标题；省略表示按原文执行。 */
  approvePlan(planId: string, steps?: readonly { id: string; title: string }[]): Promise<boolean>
  /** 带着说明重新规划。新的一轮仍是计划模式。 */
  replan(planId: string, feedback: string): Promise<boolean>
  /** 放弃待审计划，不开始新的一轮。 */
  abandonPlan(planId: string): Promise<boolean>
  /**
   * 立刻压缩当前会话（M3-03）。
   * `true` 表示产生了压缩，`false` 表示没有可压缩的内容，`undefined` 表示请求失败。
   */
  compactSession(): Promise<boolean | undefined>
  /** 保存用户编辑的会话要点（M3-04）。失败时返回 false。 */
  updateBrief(sessionId: string, content: string): Promise<boolean>
  /** 停止当前会话正在进行的一轮。 */
  abort(): Promise<void>
  /** 决定当前会话的一个审批；成功时返回 true。 */
  resolveApproval(
    approvalId: string,
    decision: ApprovalDecision,
    feedback?: string,
  ): Promise<boolean>
  /** 回答当前会话的一个提问（`ask_user`），或整张取消；成功时返回 true。 */
  resolveQuestion(questionId: string, resolution: AskUserResolution): Promise<boolean>
  /**
   * 确认或忽略当前会话里一条 Agent 提议的记忆（M7-03）；成功时返回 true。
   * 结果由事件投影到 `view.memoryProposals`，卡片随之消失。
   */
  resolveMemory(memoryId: string, action: 'accept' | 'reject'): Promise<boolean>
  /** 管理界面：列出记忆（M7-04），可按范围与状态筛选；失败时返回 undefined。 */
  listMemories(params?: {
    scope?: MemoryScope
    status?: MemoryStatus
  }): Promise<MemoryEntry[] | undefined>
  /** 管理界面：编辑一条记忆的正文；成功时返回 true。 */
  updateMemory(memoryId: string, content: string): Promise<boolean>
  /** 管理界面：删除一条记忆；给了 `sessionId` 时会话里的提议卡片一起消失。 */
  deleteMemory(memoryId: string, sessionId?: string): Promise<boolean>
  /** 重新读取已打开过的项目；成功时返回最新列表，供需要立即使用的地方。 */
  refreshProjects(): Promise<readonly ProjectSummary[] | undefined>
  /** 用系统对话框选择文件夹作为项目；取消或失败时返回 undefined。 */
  openProject(): Promise<ProjectSummary | undefined>
  /** 修改项目名称或开关（M3-02）；失败时返回 undefined。 */
  updateProject(
    projectId: string,
    patch: {
      name?: string
      readAgentsMd?: boolean
      enableProjectSkills?: boolean
      pinned?: boolean
      archived?: boolean
    },
  ): Promise<ProjectSummary | undefined>
  /** 从列表移除项目（M3-02），不删除目录和会话；成功时返回 true。 */
  removeProject(projectId: string): Promise<boolean>
  /**
   * 已发现的技能（M3-08）。给出 `projectId` 时一并列出该项目开启后的项目内技能；
   * 失败时返回 undefined。
   */
  listSkills(projectId?: string): Promise<SkillSummary[] | undefined>
  /** 一份技能的原文与文件；找不到或失败时返回 undefined。 */
  getSkill(input: {
    name: string
    source: SkillSource
    projectId?: string
  }): Promise<SkillDetail | undefined>
  /** 用系统对话框选择文件夹或 zip；取消或失败时返回 undefined。 */
  pickSkillSource(kind: 'directory' | 'zip'): Promise<SkillInstallSource | undefined>
  /**
   * 预览（`confirm` 省略或为 false）或安装一份技能（M3-08）。
   * 失败时返回 undefined，错误码写入 `error`（例如 `skills.duplicate`）。
   */
  installSkill(
    source: SkillInstallSource,
    confirm?: boolean,
  ): Promise<{ installed: boolean; skill: SkillDetail } | undefined>
  /** 从市场下载并安装技能（M5）；失败时返回 undefined。 */
  installSkillFromUrl(url: string): Promise<{ installed: boolean; skill: SkillDetail } | undefined>
  /** 技能市场目录（ClawHub）；查询为空时按下载量列出。 */
  searchHubSkills(query?: string): Promise<HubSkillCard[] | undefined>
  /** MCP 市场目录（官方 Registry）。 */
  searchHubMcp(query?: string): Promise<HubMcpCard[] | undefined>
  /** 卸载用户安装的技能；成功时返回 true。 */
  uninstallSkill(name: string): Promise<boolean>
  /** 启用、停用或改“始终加载”；返回更新后的摘要。 */
  setSkillEnabled(input: {
    name: string
    source: SkillSource
    projectId?: string
    enabled?: boolean
    pinned?: boolean
  }): Promise<SkillSummary | undefined>
  /** 已配置的 MCP 服务（M3-10）；失败时返回 undefined。 */
  listMcpServers(): Promise<McpServerSummary[] | undefined>
  /** 一份 MCP 配置、凭据状态与当前工具；失败时返回 undefined。 */
  getMcpServer(serverId: string): Promise<McpServerDetail | undefined>
  /** 添加服务并立即连接；失败时返回 undefined（错误写入 `error`）。 */
  addMcpServer(input: McpServerInput): Promise<McpServerDetail | undefined>
  /** 修改服务并重新连接；失败时返回 undefined。 */
  updateMcpServer(serverId: string, server: McpServerInput): Promise<McpServerDetail | undefined>
  /** 删除配置与凭据；成功时返回 true。 */
  removeMcpServer(serverId: string): Promise<boolean>
  /** 重新连接；失败时返回 undefined。 */
  reconnectMcpServer(serverId: string): Promise<McpServerSummary | undefined>
  /** 启用或停用；失败时返回 undefined。 */
  setMcpServerEnabled(serverId: string, enabled: boolean): Promise<McpServerSummary | undefined>
  /** 修改单个工具的类别与默认效果；失败时返回 undefined。 */
  setMcpTool(input: {
    serverId: string
    name: string
    category?: ToolCategory
    effect?: PermissionEffect
  }): Promise<McpToolSummary | undefined>
  /** 最近若干条连接日志；失败时返回 undefined。 */
  mcpLogs(serverId: string): Promise<McpLogEntry[] | undefined>
  /** 订阅 MCP 连接状态；返回取消订阅函数。 */
  onMcpStatus(listener: (event: McpStatusEvent) => void): () => void
  /** 重新读取 Agent 列表（M3-12）。 */
  refreshAgents(input?: {
    includeArchived?: boolean
    source?: AgentSource
    status?: 'draft' | 'published'
    query?: string
  }): Promise<AgentSummary[] | undefined>
  /** 重新读取团队模板（M7-09），供输入框选择器使用；失败时返回 undefined。 */
  refreshTeams(includeArchived?: boolean): Promise<AgentTeamSummary[] | undefined>
  /** 一份 Agent 的当前状态（草稿优先）；失败时返回 undefined。 */
  getAgent(agentId: string, version?: number): Promise<AgentDetail | undefined>
  /**
   * 允许委派的目标（M4-02）：输入框 `@Agent` 候选只列这些。已有会话传 `sessionId`；
   * 新对话页传选中的团队或 Agent，省略时按默认 Agent 计算。主进程没有这个接口时返回 undefined。
   */
  delegationTargets(
    sessionId?: string,
    selection?: {
      readonly agent?: AgentDefinitionRef | undefined
      readonly teamId?: string | undefined
    },
  ): Promise<{ enabled: boolean; agentIds: readonly string[] } | undefined>
  /** 保存草稿；校验错误由主进程返回在 detail.validation 中。 */
  saveAgentDraft(definition: AgentDraftInput): Promise<AgentDetail | undefined>
  publishAgent(agentId: string): Promise<AgentDetail | undefined>
  duplicateAgent(agentId: string): Promise<AgentDetail | undefined>
  archiveAgent(agentId: string): Promise<AgentDetail | undefined>
  unarchiveAgent(agentId: string): Promise<AgentDetail | undefined>
  deleteAgent(agentId: string): Promise<boolean>
  agentVersions(agentId: string): Promise<AgentVersionSummary[] | undefined>
  agentDiff(
    agentId: string,
    from: AgentDiffEndpoint,
    to: AgentDiffEndpoint,
  ): Promise<AgentDiff | undefined>
  /** 导出 Markdown（YAML 头部 + 指令正文）；失败时返回 undefined。 */
  exportAgent(agentId: string, version?: number): Promise<string | undefined>
  /** 导入 Markdown 为草稿；失败时返回 undefined。 */
  importAgent(markdown: string): Promise<AgentDetail | undefined>
  agentEffectiveConfig(
    agentId: string,
    sessionId?: string,
  ): Promise<AgentEffectiveConfig | undefined>
  /** 团队模板列表（M7-09）；失败时返回 undefined。 */
  listTeams(includeArchived?: boolean): Promise<AgentTeamSummary[] | undefined>
  /** 一份团队模板的当前状态（草稿优先）；失败时返回 undefined。 */
  getTeam(teamId: string, version?: number): Promise<AgentTeamDetail | undefined>
  /** 团队模板的已发布版本历史，按版本号升序；失败时返回 undefined。 */
  teamVersions(teamId: string): Promise<AgentTeamVersionSummary[] | undefined>
  /** 保存团队模板草稿；校验结果在返回的 detail 里。 */
  saveTeamDraft(definition: TeamDraftInput): Promise<AgentTeamDetail | undefined>
  publishTeam(teamId: string): Promise<AgentTeamDetail | undefined>
  /** 归档团队模板：从默认列表隐藏；失败时返回 undefined。 */
  archiveTeam(teamId: string): Promise<AgentTeamDetail | undefined>
  /** 取消归档团队模板；失败时返回 undefined。 */
  unarchiveTeam(teamId: string): Promise<AgentTeamDetail | undefined>
  /** 将已发布的用户团队模板导出为团队插件 JSON；失败时返回 undefined。 */
  exportTeam(teamId: string): Promise<string | undefined>
  /** 命令沙箱的当前配置与能力（M5-05）。 */
  sandboxStatus(): Promise<SandboxStatus | undefined>
  /** 在会话中切换 Agent（新建一个运行）；运行中会失败。 */
  setSessionAgent(sessionId: string, agent: AgentDefinitionRef): Promise<boolean>
  /** 在会话中选用团队模板（传 null 取消选用）；运行中会失败。 */
  setSessionTeam(sessionId: string, teamId: string | null): Promise<boolean>
  /** 按需读取运行检查器；`runId` 省略时读取会话当前根运行。 */
  inspectRun(sessionId: string, runId?: string): Promise<RunInspectResult | undefined>
  /** 重新读取活动中心快照（M4-07）。 */
  refreshActivity(): Promise<void>
  /** 重新读取后台命令列表（M4-14）。 */
  refreshCommands(): Promise<void>
  /** 读取一个后台命令的开头与结尾输出。 */
  loadCommandOutput(commandId: string): Promise<BackgroundCommandOutput | undefined>
  /** 停止一个后台命令；成功后刷新列表与输出。 */
  stopCommand(commandId: string): Promise<boolean>
  /** 在活动中心就地决定一个审批；成功后刷新快照。 */
  resolveActivity(
    approvalId: string,
    decision: ActivityDecision,
    feedback?: string,
  ): Promise<boolean>
  /** 订阅“打开活动对应会话”的请求（通知点击或活动页跳转）。 */
  onActivityOpen(listener: (input: { sessionId: string }) => void): () => void
  loadSettings(): Promise<Settings | undefined>
  /** 读取应用版本与构建信息（M5-01）。 */
  loadAppInfo(): Promise<AppInfo | undefined>
  /** 读取自动更新状态（M5-07）；状态变化也会经 `update.status` 推送。 */
  loadUpdateStatus(): Promise<UpdateStatus | undefined>
  /** 检查更新（M5-07）。手动检查用 `force` 忽略跳过的版本。 */
  checkUpdate(force?: boolean): Promise<UpdateStatus | undefined>
  /** 下载已发现的更新（M5-07）。 */
  downloadUpdate(): Promise<UpdateStatus | undefined>
  /** 安装已下载的更新并重启（M5-07）；有运行中任务时主进程拒绝。 */
  installUpdate(): Promise<UpdateStatus | undefined>
  /** 取消正在进行的下载（M5-07）。 */
  cancelUpdate(): Promise<UpdateStatus | undefined>
  /** 跳过指定版本（M5-07）：写入设置并刷新更新状态。 */
  skipUpdateVersion(version: string): Promise<boolean>
  /** 清除跳过的版本（M5-07）。 */
  restoreSkippedUpdate(): Promise<boolean>
  /** 随包的第三方许可声明（M5-07）；读取失败时返回 undefined。 */
  licenses(): Promise<AppLicenses | undefined>
  /** 保存设置，返回保存后的全部设置；失败时返回 undefined。 */
  updateSettings(patch: SettingsPatch): Promise<Settings | undefined>
  /** 保存 Key；成功时返回 true。 */
  saveCredential(ref: string, secret: string): Promise<boolean>
  /** 删除保存的 Key（保存供应商失败时撤回刚写入的 Key）；成功时返回 true。 */
  deleteCredential(ref: string): Promise<boolean>
  /** Key 是否已保存、存储是否可用；失败时返回 undefined。 */
  credentialStatus(ref: string): Promise<CredentialStatus | undefined>
  /** 读取已安装的供应商插件（ADR-0050），结果保存在 `providerPlugins`。 */
  loadProviderPlugins(): Promise<ProviderPluginList | undefined>
  /** 用系统对话框选择插件文件；取消或失败时返回 undefined。 */
  pickProviderPlugin(): Promise<string | undefined>
  /** 预览（`confirm` 省略）或安装插件文件；安装后刷新 `providerPlugins`。 */
  installProviderPlugin(path: string, confirm?: boolean): Promise<ProviderPluginInstallOutcome>
  /** 卸载插件并刷新 `providerPlugins`；成功时返回 true。 */
  removeProviderPlugin(id: string): Promise<boolean>
  /** 官方插件目录（ADR-0050）。 */
  loadProviderCatalog(pin?: OfficialCatalogOrigin): Promise<Outcome<ProviderCatalogList>>
  /** 下载目录中的插件并预览。 */
  previewCatalogPlugin(id: string): Promise<Outcome<ProviderCatalogPreview>>
  /** 安装预览过的目录插件，成功后刷新 `providerPlugins`。 */
  installCatalogPlugin(id: string, sha256: string): Promise<Outcome<ProviderPluginInstall>>
  /** 手动触发官方团队插件自动同步（ADR-0056）。 */
  syncTeamCatalog(): Promise<Outcome<TeamCatalogSync>>
  /** 官方团队插件目录（ADR-0056）。 */
  loadTeamCatalog(pin?: OfficialCatalogOrigin): Promise<Outcome<TeamCatalogList>>
  /** 下载目录中的团队插件并预览。 */
  previewTeamCatalogPlugin(id: string): Promise<Outcome<TeamCatalogPreview>>
  /** 安装预览过的目录团队插件，成功后刷新团队列表。 */
  installTeamCatalogPlugin(id: string, sha256: string): Promise<Outcome<TeamPluginInstall>>
  /** 读取已安装的团队模板插件，结果保存在 `teamPlugins`。 */
  loadTeamPlugins(): Promise<TeamPluginList | undefined>
  /** 用系统对话框选择团队插件文件；取消或失败时返回 undefined。 */
  pickTeamPlugin(): Promise<string | undefined>
  /** 预览（`confirm` 省略）或安装团队插件文件；安装后刷新团队列表。 */
  installTeamPlugin(path: string, confirm?: boolean): Promise<TeamPluginInstallOutcome>
  /** 手动触发官方 Agent 插件自动同步（ADR-0057）。 */
  syncAgentCatalog(): Promise<Outcome<AgentCatalogSync>>
  /** 官方 Agent 插件目录（ADR-0057）。 */
  loadAgentCatalog(pin?: OfficialCatalogOrigin): Promise<Outcome<AgentCatalogList>>
  /** 下载目录中的 Agent 插件并预览。 */
  previewAgentCatalogPlugin(id: string): Promise<Outcome<AgentCatalogPreview>>
  /** 安装预览过的目录 Agent 插件，成功后刷新 Agent 列表。 */
  installAgentCatalogPlugin(id: string, sha256: string): Promise<Outcome<AgentPluginInstall>>
  /** 读取已安装的 Agent 模板插件，结果保存在 `agentPlugins`。 */
  loadAgentPlugins(): Promise<AgentPluginList | undefined>
  /** 用系统对话框选择 Agent 插件文件；取消或失败时返回 undefined。 */
  pickAgentPlugin(): Promise<string | undefined>
  /** 预览（`confirm` 省略）或安装 Agent 插件文件；安装后刷新 Agent 列表。 */
  installAgentPlugin(path: string, confirm?: boolean): Promise<AgentPluginInstallOutcome>
  /** 卸载 Agent 插件并刷新 Agent 列表；成功时返回 true。 */
  removeAgentPlugin(id: string): Promise<boolean>
  /** 卸载团队插件并刷新团队列表；成功时返回 true。 */
  removeTeamPlugin(id: string): Promise<boolean>
  /** 读取已安装的主题插件，结果保存在 `themePlugins`。 */
  loadThemePlugins(): Promise<ThemePluginList | undefined>
  /** 用系统对话框选择主题插件文件。 */
  pickThemePlugin(): Promise<string | undefined>
  /** 预览或安装本地主题插件文件；安装后刷新 `themePlugins`。 */
  installThemePlugin(path: string, confirm?: boolean): Promise<Outcome<ThemePluginInstall>>
  /** 卸载主题插件并刷新 `themePlugins`；若当前启用该插件内主题则自动回退到内置主题。 */
  removeThemePlugin(id: string): Promise<boolean>
  /** 官方主题插件目录。 */
  loadThemeCatalog(pin?: OfficialCatalogOrigin): Promise<Outcome<ThemeCatalogList>>
  /** 下载目录中的主题插件并预览。 */
  previewThemeCatalogPlugin(id: string): Promise<Outcome<ThemeCatalogPreview>>
  /** 安装预览过的目录主题插件，成功后刷新 `themePlugins`。 */
  installThemeCatalogPlugin(id: string, sha256: string): Promise<Outcome<ThemePluginInstall>>
  /** 供应商图标的 `data:` 地址；同一来源只请求一次，找不到或失败时为 undefined。 */
  providerIcon(source: IconSource): Promise<string | undefined>
  /** 测试供应商的连接（M2-10）；请求本身失败时返回 undefined（错误写入 `error`）。 */
  testProvider(
    provider: ProviderConfig,
    modelId: string,
    secret?: string,
  ): Promise<ProviderTestResult | undefined>
  /** 拉取供应商的模型列表（M2-10）；请求本身失败时返回 undefined。 */
  fetchModels(provider: ProviderConfig, secret?: string): Promise<ProviderModelsResult | undefined>
  /** 自动修复监视与任务快照（M8-02）；变化时主进程推送 `autofix.changed`。 */
  refreshAutofix(): Promise<void>
  /** 暂停或恢复全部后台自动修复监视。 */
  setAutoFixPaused(paused: boolean): Promise<AutoFixStatus | undefined>
  /** 更新单条监视（例如失败/放弃后重新启用重试）。 */
  updateAutoFixWatch(params: {
    watchId: string
    enabled?: boolean
    triggers?: AutoFixTrigger[]
    maxAttempts?: number
  }): Promise<AutoFixStatus | undefined>
  /** 停止监视并清理它的工作区与任务记录（M8-02）；开启由会话里的 Agent 完成。 */
  removeAutoFixWatch(watchId: string): Promise<AutoFixStatus | undefined>
  /** 定时任务（ADR-0053）；变化时主进程推送 `schedule.changed`。 */
  refreshSchedule(): Promise<void>
  createSchedule(input: ScheduledTaskCreate): Promise<Outcome<ScheduledTask>>
  updateSchedule(input: ScheduledTaskUpdate): Promise<Outcome<ScheduledTask>>
  removeSchedule(taskId: string): Promise<Outcome<void>>
  setScheduleEnabled(taskId: string, enabled: boolean): Promise<Outcome<ScheduledTask>>
  /** 立即触发一次；不改变下一次计划时间。 */
  runScheduleNow(taskId: string): Promise<Outcome<{ sessionId?: string | undefined }>>
  /** 校验计划并返回未来三次触发时间。 */
  previewSchedule(spec: ScheduleSpec): Promise<Outcome<SchedulePreview>>
  /** 保存的全局与项目权限规则（M2-11）；失败时返回 undefined。 */
  permissionRules(): Promise<PermissionRuleEntry[] | undefined>
  /** 手动添加一条权限规则（M2-11）；失败时返回 undefined。 */
  addPermissionRule(
    rule: PermissionRule,
    projectId?: string,
  ): Promise<PermissionRuleEntry | undefined>
  /** 删除一条保存的权限规则（M2-11）；成功时返回 true。 */
  deletePermissionRule(ruleId: string): Promise<boolean>
  /** 可选的 shell 与自动选择的结果（M2-09）；失败时返回 undefined。 */
  shellOptions(): Promise<{ detected: string; options: ShellPreference[] } | undefined>
  /** 可选的外部终端与自动探测结果（ADR-0058）；失败时返回 undefined。 */
  terminalOptions(): Promise<ExternalTerminalInfo | undefined>
  /** 在偏好的外部终端中打开项目根目录或指定路径所在目录（ADR-0058）。 */
  openTerminal(projectId: string, path?: string): Promise<boolean>
  /** 预览恢复到检查点将改动的文件；失败时返回 undefined。 */
  previewRestore(
    sessionId: string,
    checkpointId: string,
  ): Promise<CheckpointRestorePlan | undefined>
  /** 把工作区恢复到检查点；失败时返回 undefined。 */
  restoreCheckpoint(
    sessionId: string,
    checkpointId: string,
  ): Promise<CheckpointRestorePlan | undefined>
  /** 重新读取会话的改动记录；失败时保留之前的结果。 */
  loadChanges(sessionId: string): Promise<void>
  /** 一次改动前后的内容；失败时返回 undefined。 */
  changeContent(
    sessionId: string,
    changeId: string,
  ): Promise<{ before?: FileContent | undefined; after?: FileContent | undefined } | undefined>
  /** 整文件撤销这些改动，成功后重新读取改动记录；返回是否成功。 */
  revertChanges(sessionId: string, changeIds: readonly string[]): Promise<boolean>
  /** 撤销一条改动中的一块，成功后重新读取改动记录；返回是否成功。 */
  revertHunk(sessionId: string, changeId: string, hunkIndex: number): Promise<boolean>
  /** 重新读取会话的改动集汇总；失败时保留之前的结果。 */
  loadChangeSets(sessionId: string): Promise<void>
  /** 读取一个改动集的详情（含文件 diff）。 */
  loadChangeSet(sessionId: string, changeSetId: string): Promise<ChangeSetInfo | undefined>
  /**
   * 按需读取改动集详情：命中缓存直接返回，同一改动集的并发调用共用一个请求。
   * 用于文件标签判断某个文件是否属于待审阅的改动集，不触发重复请求。
   */
  ensureChangeSetLoaded(sessionId: string, changeSetId: string): Promise<ChangeSetInfo | undefined>
  /** 接受全部或部分待处理文件；成功时更新详情并重新读取汇总。 */
  applyChangeSet(
    sessionId: string,
    changeSetId: string,
    paths?: readonly string[],
  ): Promise<ChangeSetInfo | undefined>
  /** 拒绝全部或部分文件；成功时更新详情并重新读取汇总。 */
  rejectChangeSet(
    sessionId: string,
    changeSetId: string,
    paths?: readonly string[],
  ): Promise<ChangeSetInfo | undefined>
  /** 处理一个冲突文件：保留主工作区、采用子运行或手动处理。 */
  resolveChangeSetConflict(
    sessionId: string,
    changeSetId: string,
    path: string,
    resolution: ChangeSetConflictResolution,
  ): Promise<ChangeSetInfo | undefined>
  clearError(): void
  /** 取消订阅并停止接收事件。 */
  dispose(): void
}

export type SessionStore = StoreApi<SessionState & SessionActions>

export type StoreSet = SessionStore['setState']
export type StoreGet = SessionStore['getState']
export type RunRpc = <T>(action: () => Promise<T>) => Promise<T | undefined>

/** 各 action slice 共享的 store 原语。 */
export interface SliceContext {
  readonly api: MainApi
  readonly set: StoreSet
  readonly get: StoreGet
  readonly run: RunRpc
  readonly setAwaiting: (sessionId: string, awaiting: boolean) => void
}
