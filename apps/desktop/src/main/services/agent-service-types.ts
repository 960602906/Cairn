/** Agent 服务的公开类型（M11-06 从 agent-service.ts 拆出）。 */
import type { Storage } from '@cairn/storage'
import type {
  AgentCreationInput,
  AgentDefinition,
  AgentDetail,
  AgentDiff,
  AgentDiffEndpoint,
  AgentDraftInput,
  AgentEffectiveConfig,
  AgentSource,
  AgentSummary,
  AgentUpdateInput,
  AgentVersionSummary,
  LocalizedText,
  McpToolExposure,
  ModelRef,
  PermissionRule,
  RunAgentRef,
  SkillCatalogEntry,
  SkillSummary,
} from '@cairn/protocol'
import type { SessionEventService } from './event-service.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'
import type { PluginBundleService } from './plugin-bundle-service.js'

export interface AgentServiceOptions {
  readonly storage: Pick<Storage, 'agents' | 'sessions' | 'mcpServers'> &
    Partial<Pick<Storage, 'projects'>>
  readonly events: Pick<SessionEventService, 'readAfter'>
  /** 项目信任模型（M13-03）：项目级 Agent 仅在有效信任时加载。省略时按未信任处理。 */
  readonly workspaceTrust?: WorkspaceTrustCommands | undefined
  /** 已安装 / 内置（含项目内）技能的摘要；校验与生效配置用。 */
  readonly skills: {
    list(input: { projectId?: string }): { skills: SkillSummary[] }
    catalog(sessionId: string): SkillCatalogEntry[]
  }
  /** 当前可用的 MCP 工具。 */
  readonly mcp: { exposures(): McpToolExposure[] }
  readonly models: { has(model: ModelRef): boolean }
  readonly now?: () => number
  readonly createId?: () => string
  readonly pluginBundles?: Pick<PluginBundleService, 'activeBundles'> | undefined
}

/** 界面可调用的 Agent 命令（M3-11）。 */
export interface AgentCommands {
  list(input: {
    includeArchived?: boolean | undefined
    source?: AgentSource | undefined
    status?: 'draft' | 'published' | undefined
    query?: string | undefined
    /** 项目级 Agent（M13-05）：按会话或项目列出受信任项目的 `.cairn/agents/*.md`。 */
    sessionId?: string | undefined
    projectId?: string | undefined
  }): { agents: AgentSummary[] }
  get(input: { agentId: string; version?: number | undefined }): AgentDetail
  saveDraft(input: { definition: AgentDraftInput }): AgentDetail
  publish(input: { agentId: string }): AgentDetail
  duplicate(input: { agentId: string; name?: LocalizedText | undefined }): AgentDetail
  archive(input: { agentId: string }): AgentDetail
  unarchive(input: { agentId: string }): AgentDetail
  delete(input: { agentId: string }): Record<string, never>
  versions(input: { agentId: string }): { versions: AgentVersionSummary[] }
  diff(input: { agentId: string; from: AgentDiffEndpoint; to: AgentDiffEndpoint }): AgentDiff
  export(input: { agentId: string; version?: number | undefined }): { markdown: string }
  import(input: { markdown: string }): AgentDetail
  effectiveConfig(input: { agentId: string; sessionId?: string | undefined }): AgentEffectiveConfig
}

export interface AgentService extends AgentCommands {
  /** 模型通过 `create_agent` 创建并立即发布；校验失败时不留下草稿。 */
  createFromInput(input: AgentCreationInput): AgentDetail
  /** 模型通过 `update_agent` 合并补丁并发布新版本；内置 Agent 拒绝，版本冲突时抛错。 */
  updateFromInput(input: AgentUpdateInput): AgentDetail
  /** 本机是否已有该 Agent（含内置）。 */
  agentExists(agentId: string): boolean
  /** 运行引用：已发布版本按 `id@version`，草稿按当前内容哈希。 */
  definition(ref: RunAgentRef): AgentDefinition | undefined
  /** 当前会话可用的 Agent 定义（含受信任项目 Agent，必要时写入版本快照）。 */
  definitionForSession(agentId: string, sessionId: string): AgentDefinition | undefined
  /** 当前会话所属项目可委派的项目级 Agent id（已同步快照）。 */
  projectAgentIdsForSession(sessionId: string): string[]
  /** 按 Agent 的选择过滤这一轮的技能。 */
  skillsFor(ref: RunAgentRef, sessionId: string): SkillCatalogEntry[]
  /** 按 Agent 的选择过滤这一轮的 MCP 工具。 */
  mcpToolsFor(ref: RunAgentRef): McpToolExposure[]
  /** Agent 的权限预设叠加应用已有的规则（引擎取最严格的）。 */
  permissionRulesFor(ref: RunAgentRef, rules: readonly PermissionRule[]): PermissionRule[]
}
