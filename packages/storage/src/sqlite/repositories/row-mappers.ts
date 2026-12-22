/**
 * SQLite 行类型与行 → 记录映射（M11-06：从 `storage.ts` 原样移出）。
 *
 * 只做列名到公开记录类型的转换，不访问连接、不做校验之外的副作用。
 */
import {
  parseEvent,
  type ChangeSetFileKind,
  type ChangeSetFileStatus,
  type ChangeSetStatus,
  type FileChangeKind,
  type FileChangeStatus,
  type McpAuthKind,
  type McpServerKind,
  type MemoryScope,
  type MemorySource,
  type MemoryStatus,
  type PermissionEffect,
  type PersistedEvent,
  type ProviderConfig,
  type PermissionRule,
  type SessionMessageKind,
  type SessionMessageStatus,
  type SkillSource,
  type ToolCategory,
} from '@cairn/protocol'
import type {
  AgentRecord,
  AgentTeamRecord,
  AgentTeamVersionRecord,
  AgentVersionRecord,
  ChangeSetFileRecord,
  ChangeSetRecord,
  FileChangeRecord,
  HunkRecord,
  McpEnvRef,
  McpServerRecord,
  McpToolPref,
  MemoryEntryRecord,
  PermissionRuleRecord,
  ProjectRecord,
  RunSnapshotRecord,
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  ScheduledTaskSpec,
  ScheduledTaskStatus,
  SessionMessageRecord,
  SessionRecord,
} from '../../types.js'

export interface SearchRow {
  session_id: string
  text: string
}

export interface ProjectRow {
  project_id: string
  name: string
  path: string
  created_at: number
  read_agents_md: number
  enable_project_skills: number
  trust_state: 'unknown' | 'untrusted' | 'trusted'
  pinned_at: number | null
  archived_at: number | null
  removed_at: number | null
}

export interface SessionRow {
  session_id: string
  project_id: string
  project_path: string
  workspace_path: string
  title: string
  archived: number
  pinned: number
  workspace_reclaimed: number
  auto_handle_inbox: number
  kind: SessionRecord['kind']
  trial_agent_id: string | null
  trial_draft_hash: string | null
  trial_team_id: string | null
  trial_team_draft_hash: string | null
  model_provider_id: string | null
  model_id: string | null
  thinking_level: string | null
  forked_from_session_id: string | null
  forked_from_seq: number | null
  forked_from_turn_id: string | null
  created_at: number
  updated_at: number
}

export interface SkillPrefRow {
  scope: string
  source: SkillSource
  name: string
  enabled: number
  pinned: number
}

export interface ProviderRow {
  provider_id: string
  position: number
  kind: ProviderConfig['kind']
  display_name: string
  base_url: string
  credential_ref: string | null
  template: string | null
  compat: string | null
  models: string
  catalog: string | null
  updated_at: number
}

export interface EventRow {
  session_id: string
  seq: number
  run_id: string
  parent_run_id: string | null
  turn_id: string | null
  step_id: string | null
  type: string
  v: number
  ts: number
  payload: string
}

export interface FileChangeRow {
  change_id: string
  session_id: string
  run_id: string | null
  turn_id: string | null
  tool_call_id: string | null
  path: string
  kind: FileChangeKind
  before_hash: string | null
  after_hash: string | null
  revert_of: string | null
  status: FileChangeStatus
  added: number
  removed: number
  created_at: number
}

export interface HunkRow {
  change_id: string
  position: number
  old_start: number
  old_lines: number
  new_start: number
  new_lines: number
  status: FileChangeStatus
}

export interface PermissionRuleRow {
  rule_id: string
  scope: PermissionRule['scope']
  project_id: string | null
  session_id: string | null
  effect: PermissionRule['effect']
  match: string
  source: PermissionRule['source']
  created_at: number
}

export interface MemoryEntryRow {
  memory_id: string
  scope: MemoryScope
  session_id: string | null
  project_id: string | null
  content: string
  status: MemoryStatus
  source: MemorySource
  importance: number
  pinned: number
  use_count: number
  last_used_at: number | null
  superseded_by: string | null
  corrects_memory_id: string | null
  proposal_kind: string | null
  source_run_id: string | null
  source_agent_id: string | null
  created_at: number
  updated_at: number
}

export interface McpServerRow {
  server_id: string
  name: string
  kind: McpServerKind
  command: string | null
  args: string
  cwd: string | null
  url: string | null
  auth: McpAuthKind
  header_name: string | null
  credential_ref: string | null
  env: string
  enabled: number
  created_at: number
  updated_at: number
}

export interface McpToolPrefRow {
  server_id: string
  name: string
  category: ToolCategory
  effect: PermissionEffect
}

export interface AgentRow {
  agent_id: string
  source: string
  archived: number
  draft: string | null
  created_at: number
  updated_at: number
}

export interface RunSnapshotRow {
  snapshot_id: string
  session_id: string
  run_id: string
  parent_run_id: string | null
  turn_id: string | null
  step_id: string | null
  created_at: number
  tokens: number
  data: string
}

export interface AgentVersionRow {
  agent_id: string
  version: number
  definition: string
  published_at: number
}

export interface AgentTeamRow {
  team_id: string
  archived: number
  draft: string | null
  created_at: number
  updated_at: number
}

export interface AgentTeamVersionRow {
  team_id: string
  version: number
  definition: string
  published_at: number
}

export interface ChangeSetRow {
  change_set_id: string
  session_id: string
  run_id: string
  parent_run_id: string | null
  base_commit: string
  base_created_at: number | null
  git_dir: string
  workspace_path: string
  status: ChangeSetStatus
  created_at: number
  merged_at: number | null
  checkpoint_commit: string | null
}

export interface ChangeSetFileRow {
  change_set_id: string
  path: string
  status: ChangeSetFileStatus
  kind: ChangeSetFileKind
  added: number
  removed: number
  patch: string | null
  binary: number
  large: number
  base_hash: string | null
  content_hash: string | null
}

export interface SessionMessageRow {
  message_id: string
  /** 系统合并器写入的消息为空。 */
  from_session_id: string | null
  to_session_id: string
  reply_to_message_id: string | null
  kind: SessionMessageKind
  title: string | null
  content: string
  status: SessionMessageStatus
  created_at: number
  read_at: number | null
}

export const toChangeSet = (row: ChangeSetRow): ChangeSetRecord => ({
  changeSetId: row.change_set_id,
  sessionId: row.session_id,
  runId: row.run_id,
  ...(row.parent_run_id === null ? {} : { parentRunId: row.parent_run_id }),
  baseCommit: row.base_commit,
  ...(row.base_created_at === null ? {} : { baseCreatedAt: row.base_created_at }),
  gitDir: row.git_dir,
  workspacePath: row.workspace_path,
  status: row.status,
  createdAt: row.created_at,
  ...(row.merged_at === null ? {} : { mergedAt: row.merged_at }),
  ...(row.checkpoint_commit === null ? {} : { checkpointCommit: row.checkpoint_commit }),
})

export const toChangeSetFile = (row: ChangeSetFileRow): ChangeSetFileRecord => ({
  changeSetId: row.change_set_id,
  path: row.path,
  status: row.status,
  kind: row.kind,
  added: row.added,
  removed: row.removed,
  ...(row.patch === null ? {} : { patch: row.patch }),
  binary: row.binary === 1,
  large: row.large === 1,
  ...(row.base_hash === null ? {} : { baseHash: row.base_hash }),
  ...(row.content_hash === null ? {} : { contentHash: row.content_hash }),
})

export const toSessionMessage = (row: SessionMessageRow): SessionMessageRecord => ({
  messageId: row.message_id,
  ...(row.from_session_id === null ? {} : { fromSessionId: row.from_session_id }),
  toSessionId: row.to_session_id,
  ...(row.reply_to_message_id === null ? {} : { replyToMessageId: row.reply_to_message_id }),
  kind: row.kind,
  ...(row.title === null || row.title === '' ? {} : { title: row.title }),
  content: row.content,
  status: row.status,
  createdAt: row.created_at,
  ...(row.read_at === null ? {} : { readAt: row.read_at }),
})

export const toAgent = (row: AgentRow): AgentRecord => ({
  agentId: row.agent_id,
  source: row.source as AgentRecord['source'],
  archived: row.archived !== 0,
  ...(row.draft === null ? {} : { draft: JSON.parse(row.draft) as unknown }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const toAgentVersion = (row: AgentVersionRow): AgentVersionRecord => ({
  agentId: row.agent_id,
  version: row.version,
  definition: JSON.parse(row.definition) as unknown,
  publishedAt: row.published_at,
})

export const toAgentTeam = (row: AgentTeamRow): AgentTeamRecord => ({
  teamId: row.team_id,
  archived: row.archived !== 0,
  ...(row.draft === null ? {} : { draft: JSON.parse(row.draft) as unknown }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const toAgentTeamVersion = (row: AgentTeamVersionRow): AgentTeamVersionRecord => ({
  teamId: row.team_id,
  version: row.version,
  definition: JSON.parse(row.definition) as unknown,
  publishedAt: row.published_at,
})

export const toRunSnapshot = (row: RunSnapshotRow): RunSnapshotRecord => ({
  snapshotId: row.snapshot_id,
  sessionId: row.session_id,
  runId: row.run_id,
  ...(row.parent_run_id === null ? {} : { parentRunId: row.parent_run_id }),
  ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
  ...(row.step_id === null ? {} : { stepId: row.step_id }),
  createdAt: row.created_at,
  tokens: row.tokens,
  data: JSON.parse(row.data) as unknown,
})

export const toMemoryEntry = (row: MemoryEntryRow): MemoryEntryRecord => ({
  memoryId: row.memory_id,
  scope: row.scope,
  ...(row.session_id === null ? {} : { sessionId: row.session_id }),
  ...(row.project_id === null ? {} : { projectId: row.project_id }),
  content: row.content,
  status: row.status,
  ...(row.source_run_id === null ? {} : { sourceRunId: row.source_run_id }),
  ...(row.source_agent_id === null ? {} : { sourceAgentId: row.source_agent_id }),
  importance: row.importance,
  pinned: row.pinned === 1,
  useCount: row.use_count,
  ...(row.last_used_at === null ? {} : { lastUsedAt: row.last_used_at }),
  ...(row.superseded_by === null ? {} : { supersededBy: row.superseded_by }),
  ...(row.corrects_memory_id === null ? {} : { correctsMemoryId: row.corrects_memory_id }),
  ...(row.proposal_kind === null || row.proposal_kind === ''
    ? {}
    : { proposalKind: row.proposal_kind as NonNullable<MemoryEntryRecord['proposalKind']> }),
  source: row.source,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const toPermissionRule = (row: PermissionRuleRow): PermissionRuleRecord => ({
  rule: {
    id: row.rule_id,
    scope: row.scope,
    effect: row.effect,
    match: JSON.parse(row.match) as PermissionRule['match'],
    source: row.source,
  },
  ...(row.project_id === null ? {} : { projectId: row.project_id }),
  ...(row.session_id === null ? {} : { sessionId: row.session_id }),
  createdAt: row.created_at,
})

export const toHunk = (row: HunkRow): HunkRecord => ({
  oldStart: row.old_start,
  oldLines: row.old_lines,
  newStart: row.new_start,
  newLines: row.new_lines,
  status: row.status,
})

export const toFileChange = (row: FileChangeRow, hunks: readonly HunkRow[]): FileChangeRecord => ({
  changeId: row.change_id,
  sessionId: row.session_id,
  ...(row.run_id === null ? {} : { runId: row.run_id }),
  ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
  ...(row.tool_call_id === null ? {} : { toolCallId: row.tool_call_id }),
  path: row.path,
  kind: row.kind,
  ...(row.before_hash === null ? {} : { beforeHash: row.before_hash }),
  ...(row.after_hash === null ? {} : { afterHash: row.after_hash }),
  ...(row.revert_of === null ? {} : { revertOf: row.revert_of }),
  status: row.status,
  added: row.added,
  removed: row.removed,
  hunks: hunks.map(toHunk),
  createdAt: row.created_at,
})

export const toProject = (row: ProjectRow): ProjectRecord => ({
  projectId: row.project_id,
  name: row.name,
  path: row.path,
  createdAt: row.created_at,
  readAgentsMd: row.read_agents_md === 1,
  enableProjectSkills: row.enable_project_skills === 1,
  trustState: row.trust_state,
  ...(row.pinned_at === null ? {} : { pinnedAt: row.pinned_at }),
  ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
  ...(row.removed_at === null ? {} : { removedAt: row.removed_at }),
})

export const toSession = (row: SessionRow): SessionRecord => ({
  sessionId: row.session_id,
  projectId: row.project_id,
  projectPath: row.project_path,
  workspacePath: row.workspace_path,
  title: row.title,
  archived: row.archived === 1,
  pinned: row.pinned === 1,
  ...(row.workspace_reclaimed === 1 ? { workspaceReclaimed: true } : {}),
  autoHandleInbox: row.auto_handle_inbox === 1,
  kind: row.kind,
  ...(row.trial_agent_id === null ? {} : { trialAgentId: row.trial_agent_id }),
  ...(row.trial_draft_hash === null ? {} : { trialDraftHash: row.trial_draft_hash }),
  ...(row.trial_team_id === null ? {} : { trialTeamId: row.trial_team_id }),
  ...(row.trial_team_draft_hash === null ? {} : { trialTeamDraftHash: row.trial_team_draft_hash }),
  ...(row.forked_from_session_id === null
    ? {}
    : { forkedFromSessionId: row.forked_from_session_id }),
  ...(row.forked_from_seq === null ? {} : { forkedFromSeq: row.forked_from_seq }),
  ...(row.forked_from_turn_id === null ? {} : { forkedFromTurnId: row.forked_from_turn_id }),
  ...(row.model_provider_id === null || row.model_id === null
    ? {}
    : { model: { providerId: row.model_provider_id, modelId: row.model_id } }),
  ...(row.thinking_level === null
    ? {}
    : { thinkingLevel: row.thinking_level as NonNullable<SessionRecord['thinkingLevel']> }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const toProvider = (row: ProviderRow): ProviderConfig => ({
  id: row.provider_id,
  kind: row.kind,
  displayName: row.display_name,
  baseUrl: row.base_url,
  ...(row.credential_ref === null ? {} : { credentialRef: row.credential_ref }),
  ...(row.template === null ? {} : { template: row.template }),
  ...(row.compat === null ? {} : { compat: JSON.parse(row.compat) as ProviderConfig['compat'] }),
  models: JSON.parse(row.models) as ProviderConfig['models'],
  ...(row.catalog === null
    ? {}
    : { catalog: JSON.parse(row.catalog) as NonNullable<ProviderConfig['catalog']> }),
})

/**
 * 把一行事件还原并校验（P2-11）：payload 与头部一起过 schema。坏行（旧 schema、半写入、
 * 迁移遗漏）记录诊断并跳过，不让投影拿到「类型正确」的垃圾数据。
 */
export const toEvent = (
  row: EventRow,
  onInvalid: (problem: string) => void,
): PersistedEvent | undefined => {
  let payload: unknown
  try {
    payload = JSON.parse(row.payload) as unknown
  } catch (error) {
    // JSON.parse 只会抛 SyntaxError（Error 子类），String() 带上错误信息即可。
    onInvalid(`payload is not JSON: ${String(error)}`)
    return undefined
  }
  const candidate = {
    v: row.v,
    sessionId: row.session_id,
    runId: row.run_id,
    ...(row.parent_run_id === null ? {} : { parentRunId: row.parent_run_id }),
    ts: row.ts,
    ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
    ...(row.step_id === null ? {} : { stepId: row.step_id }),
    seq: row.seq,
    type: row.type,
    payload,
  }
  const parsed = parseEvent(candidate)
  if (parsed.ok) return parsed.value as PersistedEvent
  onInvalid(
    parsed.error.issues
      .slice(0, 5)
      .map((issue) => issue.message)
      .join('; '),
  )
  return undefined
}

export const toMcpServer = (row: McpServerRow): McpServerRecord => ({
  serverId: row.server_id,
  name: row.name,
  kind: row.kind,
  ...(row.command === null ? {} : { command: row.command }),
  args: JSON.parse(row.args) as string[],
  ...(row.cwd === null ? {} : { cwd: row.cwd }),
  ...(row.url === null ? {} : { url: row.url }),
  auth: row.auth,
  ...(row.header_name === null ? {} : { headerName: row.header_name }),
  ...(row.credential_ref === null ? {} : { credentialRef: row.credential_ref }),
  env: JSON.parse(row.env) as McpEnvRef[],
  enabled: row.enabled === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export interface ScheduledTaskRow {
  task_id: string
  title: string
  project_path: string
  prompt: string
  agent_id: string | null
  agent_version: number | null
  model_provider_id: string | null
  model_id: string | null
  permission_mode: string
  schedule_kind: string
  schedule_expr: string
  timezone: string | null
  enabled: number
  worktree: number
  next_run_at: number | null
  last_run_at: number | null
  last_status: string | null
  last_session_id: string | null
  run_count: number
  created_at: number
  updated_at: number
}

export interface ScheduledTaskRunRow {
  run_id: string
  task_id: string
  scheduled_for: number
  session_id: string | null
  status: string
  detail: string | null
  started_at: number
  finished_at: number | null
}

export const toScheduledTaskSpec = (kind: string, expression: string): ScheduledTaskSpec =>
  kind === 'cron' ? { kind: 'cron', expression } : { kind: 'once', at: Number(expression) }

export const toScheduledTask = (row: ScheduledTaskRow): ScheduledTaskRecord => ({
  taskId: row.task_id,
  title: row.title,
  projectPath: row.project_path,
  prompt: row.prompt,
  ...(row.agent_id === null || row.agent_version === null
    ? {}
    : { agent: { id: row.agent_id, version: row.agent_version } }),
  ...(row.model_provider_id === null || row.model_id === null
    ? {}
    : { model: { providerId: row.model_provider_id, modelId: row.model_id } }),
  permissionMode: row.permission_mode as ScheduledTaskRecord['permissionMode'],
  spec: toScheduledTaskSpec(row.schedule_kind, row.schedule_expr),
  enabled: row.enabled === 1,
  ...(row.worktree === 1 ? { worktree: true } : {}),
  ...(row.next_run_at === null ? {} : { nextRunAt: row.next_run_at }),
  ...(row.last_run_at === null ? {} : { lastRunAt: row.last_run_at }),
  ...(row.last_status === null ? {} : { lastStatus: row.last_status as ScheduledTaskStatus }),
  ...(row.last_session_id === null ? {} : { lastSessionId: row.last_session_id }),
  runCount: row.run_count,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const toScheduledTaskRun = (row: ScheduledTaskRunRow): ScheduledTaskRunRecord => ({
  runId: row.run_id,
  taskId: row.task_id,
  scheduledFor: row.scheduled_for,
  ...(row.session_id === null ? {} : { sessionId: row.session_id }),
  status: row.status as ScheduledTaskRunRecord['status'],
  ...(row.detail === null ? {} : { detail: row.detail }),
  startedAt: row.started_at,
  ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
})

export const toMcpToolPref = (row: McpToolPrefRow): McpToolPref => ({
  serverId: row.server_id,
  name: row.name,
  category: row.category,
  effect: row.effect,
})
