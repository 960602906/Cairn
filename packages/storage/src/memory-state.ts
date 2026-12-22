/** 内存存储的状态与共享依赖（M11-06 从 memory.ts 拆出）。 */
import type {
  BackgroundCommand,
  BackgroundCommandOutput,
  PersistedEvent,
  ProviderConfig,
} from '@cairn/protocol'
import type {
  AgentRecord,
  AgentTeamRecord,
  AgentTeamVersionRecord,
  AgentVersionRecord,
  ChangeSetFileRecord,
  ChangeSetRecord,
  FileChangeRecord,
  McpServerRecord,
  McpToolPref,
  MemoryEntryRecord,
  MemoryVectorRecord,
  NotificationChannelRecord,
  PermissionRuleRecord,
  PluginBundleRecord,
  ProjectHookTrustRecord,
  ProjectWorktreeScriptTrustRecord,
  ProjectRecord,
  RunSnapshotRecord,
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  SessionMessageRecord,
  SessionRecord,
  SessionListHeadRecord,
  SessionViewSnapshotRecord,
  SkillPref,
  StorageOptions,
} from './types.js'

export interface MemoryState {
  projects: Map<string, ProjectRecord>
  /** 键为 `${projectId}\0${path}`，值为挂载时间。 */
  projectFolders: Map<string, number>
  /** 键为 `${projectId}\0${configRelPath}`，值为项目 Hooks 哈希信任记录（M14 H-02）。 */
  projectHookTrust: Map<string, ProjectHookTrustRecord>
  /** 键为 `${projectId}\0${configRelPath}`，值为项目 Worktree 脚本哈希信任记录（M15-04）。 */
  projectWorktreeScriptTrust: Map<string, ProjectWorktreeScriptTrustRecord>
  pluginBundles: Map<string, PluginBundleRecord>
  projectPluginOverrides: Map<string, boolean>
  notificationChannels: Map<string, NotificationChannelRecord>
  sessions: Map<string, SessionRecord>
  /** 会话列表头投影（M12-07）；与 `sessions` 同生命周期。 */
  sessionListHeads: Map<string, SessionListHeadRecord>
  providers: ProviderConfig[]
  events: Map<string, PersistedEvent[]>
  /** 按记录顺序（Map 保持插入顺序）。 */
  changes: Map<string, FileChangeRecord>
  /** 按添加顺序。 */
  rules: Map<string, PermissionRuleRecord>
  /** 按提议顺序。 */
  memories: Map<string, MemoryEntryRecord>
  /** 用户拒绝过的提议正文指纹。 */
  memoryRejections: Set<string>
  /** 本地记忆嵌入向量缓存。 */
  memoryVectors: Map<string, MemoryVectorRecord>
  /** 跨会话消息信箱，按 messageId。 */
  messages: Map<string, SessionMessageRecord>
  /** 键为 scope、source、name。 */
  skillPrefs: Map<string, SkillPref>
  mcpServers: Map<string, McpServerRecord>
  /** 键为 serverId、name。 */
  mcpToolPrefs: Map<string, McpToolPref>
  agents: Map<string, AgentRecord>
  /** 键为 agentId；值按版本号升序。 */
  agentVersions: Map<string, AgentVersionRecord[]>
  teams: Map<string, AgentTeamRecord>
  /** 键为 teamId；值按版本号升序。 */
  teamVersions: Map<string, AgentTeamVersionRecord[]>
  /** 按 snapshotId；列表按创建顺序与插入顺序。 */
  runSnapshots: Map<string, RunSnapshotRecord>
  /** 键为 sessionId；每个会话只保留最新一份。 */
  sessionViewSnapshots: Map<string, SessionViewSnapshotRecord>
  /** 按 changeSetId；列表按创建顺序与插入顺序。 */
  changeSets: Map<string, ChangeSetRecord>
  /** 按 changeSetId → 路径 → 文件记录。 */
  changeSetFiles: Map<string, Map<string, ChangeSetFileRecord>>
  commands: Map<string, BackgroundCommand>
  commandOutputs: Map<string, BackgroundCommandOutput>
  scheduledTasks: Map<string, ScheduledTaskRecord>
  scheduledTaskRuns: Map<string, ScheduledTaskRunRecord>
}

export function cloneMemoryState(state: MemoryState): MemoryState {
  return {
    projects: new Map(state.projects),
    projectFolders: new Map(state.projectFolders),
    projectHookTrust: new Map(state.projectHookTrust),
    projectWorktreeScriptTrust: new Map(state.projectWorktreeScriptTrust),
    pluginBundles: new Map(state.pluginBundles),
    projectPluginOverrides: new Map(state.projectPluginOverrides),
    notificationChannels: new Map(state.notificationChannels),
    sessions: new Map(state.sessions),
    sessionListHeads: new Map(state.sessionListHeads),
    providers: state.providers,
    events: new Map([...state.events].map(([id, list]) => [id, [...list]])),
    changes: new Map(state.changes),
    rules: new Map(state.rules),
    memories: new Map(state.memories),
    memoryRejections: new Set(state.memoryRejections),
    memoryVectors: new Map(state.memoryVectors),
    messages: new Map(state.messages),
    skillPrefs: new Map(state.skillPrefs),
    mcpServers: new Map(state.mcpServers),
    mcpToolPrefs: new Map(state.mcpToolPrefs),
    agents: new Map(state.agents),
    agentVersions: new Map([...state.agentVersions].map(([id, list]) => [id, [...list]])),
    teams: new Map(state.teams),
    teamVersions: new Map([...state.teamVersions].map(([id, list]) => [id, [...list]])),
    runSnapshots: new Map(state.runSnapshots),
    sessionViewSnapshots: new Map(state.sessionViewSnapshots),
    changeSets: new Map(state.changeSets),
    changeSetFiles: new Map([...state.changeSetFiles].map(([id, files]) => [id, new Map(files)])),
    commands: new Map(state.commands),
    commandOutputs: new Map(state.commandOutputs),
    scheduledTasks: new Map(state.scheduledTasks),
    scheduledTaskRuns: new Map(state.scheduledTaskRuns),
  }
}

export const prefKey = (scope: string, source: string, name: string) =>
  `${scope}\0${source}\0${name}`
export const mcpToolKey = (serverId: string, name: string) => `${serverId}\0${name}`

export interface MemoryDeps {
  live(): MemoryState
  copy<T>(value: T): T
  now(): number
  options: StorageOptions
  requireSession(sessionId: string): SessionRecord
  updateSession(sessionId: string, patch: Partial<SessionRecord>): SessionRecord
  transaction<T>(fn: () => T): T
}
