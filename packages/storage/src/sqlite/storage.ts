/**
 * SQLite 存储实现（ADR-0006，引擎 better-sqlite3，S4）。与内存实现通过同一套契约测试。
 *
 * 打开时先执行迁移（`migrateDatabase`），再以 WAL 模式打开连接。只有主进程使用。
 */
import {
  isLiveEventType,
  parseEvent,
  MEMORY_IMPORTANCE_DEFAULT,
  type AutoFixForge,
  type ChangeSetFileKind,
  type ChangeSetFileStatus,
  type ChangeSetStatus,
  type BackgroundCommand,
  type BackgroundCommandOutput,
  type ContentPart,
  type FileChangeKind,
  type FileChangeStatus,
  type PermissionRule,
  type PersistedEvent,
  type ProviderConfig,
  type SkillSource,
  type McpAuthKind,
  type MemoryScope,
  type MemorySource,
  type McpServerKind,
  type PermissionEffect,
  type ToolCategory,
} from '@cairn/protocol'
import Database from 'better-sqlite3'
import {
  StorageError,
  StorageErrorCode,
  type AddChangeSetFileInput,
  type AddPermissionRuleInput,
  type AddRunSnapshotInput,
  type AgentRecord,
  type AgentTeamRecord,
  type AgentTeamVersionRecord,
  type AgentVersionRecord,
  type AutoFixJobRecord,
  type AutoFixDismissalRecord,
  type AutoFixTrigger,
  type CreateAutoFixJobInput,
  type CreateWatchInput,
  type CreateScheduledTaskInput,
  type CreateScheduledTaskRunInput,
  type PullRequestWatchRecord,
  type ScheduledTaskRecord,
  type ScheduledTaskRunRecord,
  type ScheduledTaskSpec,
  type ScheduledTaskStatus,
  type UpdateScheduledTaskInput,
  type UpdateScheduledTaskRunInput,
  type UpdateAutoFixJobInput,
  type UpdateWatchInput,
  type ChangeSetFileRecord,
  type ChangeSetRecord,
  type CreateChangeSetInput,
  type CreateFileChangeInput,
  type FileChangeRecord,
  type HunkRecord,
  type ListSessionsOptions,
  type McpEnvRef,
  type MemoryEntryRecord,
  type MemoryStatus,
  type CreateMemoryInput,
  type ProposeMemoryInput,
  type McpServerRecord,
  type McpToolPref,
  type PermissionRuleRecord,
  type ProjectRecord,
  type RunSnapshotRecord,
  type SearchMemoryOptions,
  type SessionRecord,
  type SessionSearchHit,
  type SessionSearchOptions,
  type SkillPref,
  type Storage,
  type StorageOptions,
} from '../types.js'
import {
  checkMemoryContent,
  checkMemoryImportance,
  checkMemoryOwner,
  memoryQueryTerms,
  rankMemorySearchResults,
} from '../memory-entries.js'
import { checkPermissionRuleOwner } from '../permission-rules.js'
import { contentText, normalizeQuery, searchableText, searchSnippet } from '../search.js'
import { migrateDatabase, type MigrateResult, type Migration } from './migrate.js'
import { MIGRATIONS } from './migrations/index.js'

export interface SqliteStorageOptions extends StorageOptions {
  /** 数据库文件路径（架构 §14.1）。 */
  readonly file: string
  /** 默认为应用的全部迁移；测试可替换。 */
  readonly migrations?: readonly Migration[]
  /**
   * 读回的事件没通过 schema 校验时调用（P2-11）：旧 schema、半写入或迁移遗漏的坏行
   * 会被跳过并在这里记录诊断，而不是以「类型正确」的样子进入投影。
   */
  readonly onInvalidEvent?: (sessionId: string, seq: number, problem: string) => void
}

export interface SqliteStorage extends Storage {
  /** 打开时执行迁移的结果。 */
  readonly migration: MigrateResult
}

interface SearchRow {
  session_id: string
  text: string
}

interface ProjectRow {
  project_id: string
  name: string
  path: string
  created_at: number
  read_agents_md: number
  enable_project_skills: number
  pinned_at: number | null
  archived_at: number | null
  removed_at: number | null
}

interface SessionRow {
  session_id: string
  project_id: string
  project_path: string
  workspace_path: string
  title: string
  archived: number
  pinned: number
  kind: SessionRecord['kind']
  trial_agent_id: string | null
  trial_draft_hash: string | null
  trial_team_id: string | null
  trial_team_draft_hash: string | null
  model_provider_id: string | null
  model_id: string | null
  thinking_level: string | null
  created_at: number
  updated_at: number
}

interface SkillPrefRow {
  scope: string
  source: SkillSource
  name: string
  enabled: number
  pinned: number
}

interface ProviderRow {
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

interface EventRow {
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

interface FileChangeRow {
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

interface HunkRow {
  change_id: string
  position: number
  old_start: number
  old_lines: number
  new_start: number
  new_lines: number
  status: FileChangeStatus
}

interface PermissionRuleRow {
  rule_id: string
  scope: PermissionRule['scope']
  project_id: string | null
  session_id: string | null
  effect: PermissionRule['effect']
  match: string
  source: PermissionRule['source']
  created_at: number
}

interface MemoryEntryRow {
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
  source_run_id: string | null
  source_agent_id: string | null
  created_at: number
  updated_at: number
}

interface McpServerRow {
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

interface McpToolPrefRow {
  server_id: string
  name: string
  category: ToolCategory
  effect: PermissionEffect
}

interface AgentRow {
  agent_id: string
  source: string
  archived: number
  draft: string | null
  created_at: number
  updated_at: number
}

interface RunSnapshotRow {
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

interface AgentVersionRow {
  agent_id: string
  version: number
  definition: string
  published_at: number
}

interface AgentTeamRow {
  team_id: string
  archived: number
  draft: string | null
  created_at: number
  updated_at: number
}

interface AgentTeamVersionRow {
  team_id: string
  version: number
  definition: string
  published_at: number
}

interface ChangeSetRow {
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

interface ChangeSetFileRow {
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

const toChangeSet = (row: ChangeSetRow): ChangeSetRecord => ({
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

const toChangeSetFile = (row: ChangeSetFileRow): ChangeSetFileRecord => ({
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

const toAgent = (row: AgentRow): AgentRecord => ({
  agentId: row.agent_id,
  source: row.source as AgentRecord['source'],
  archived: row.archived !== 0,
  ...(row.draft === null ? {} : { draft: JSON.parse(row.draft) as unknown }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toAgentVersion = (row: AgentVersionRow): AgentVersionRecord => ({
  agentId: row.agent_id,
  version: row.version,
  definition: JSON.parse(row.definition) as unknown,
  publishedAt: row.published_at,
})

const toAgentTeam = (row: AgentTeamRow): AgentTeamRecord => ({
  teamId: row.team_id,
  archived: row.archived !== 0,
  ...(row.draft === null ? {} : { draft: JSON.parse(row.draft) as unknown }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toAgentTeamVersion = (row: AgentTeamVersionRow): AgentTeamVersionRecord => ({
  teamId: row.team_id,
  version: row.version,
  definition: JSON.parse(row.definition) as unknown,
  publishedAt: row.published_at,
})

const toRunSnapshot = (row: RunSnapshotRow): RunSnapshotRecord => ({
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

const toMemoryEntry = (row: MemoryEntryRow): MemoryEntryRecord => ({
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
  source: row.source,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toPermissionRule = (row: PermissionRuleRow): PermissionRuleRecord => ({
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

const toHunk = (row: HunkRow): HunkRecord => ({
  oldStart: row.old_start,
  oldLines: row.old_lines,
  newStart: row.new_start,
  newLines: row.new_lines,
  status: row.status,
})

const toFileChange = (row: FileChangeRow, hunks: readonly HunkRow[]): FileChangeRecord => ({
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

const toProject = (row: ProjectRow): ProjectRecord => ({
  projectId: row.project_id,
  name: row.name,
  path: row.path,
  createdAt: row.created_at,
  readAgentsMd: row.read_agents_md === 1,
  enableProjectSkills: row.enable_project_skills === 1,
  ...(row.pinned_at === null ? {} : { pinnedAt: row.pinned_at }),
  ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
  ...(row.removed_at === null ? {} : { removedAt: row.removed_at }),
})

const toSession = (row: SessionRow): SessionRecord => ({
  sessionId: row.session_id,
  projectId: row.project_id,
  projectPath: row.project_path,
  workspacePath: row.workspace_path,
  title: row.title,
  archived: row.archived === 1,
  pinned: row.pinned === 1,
  kind: row.kind,
  ...(row.trial_agent_id === null ? {} : { trialAgentId: row.trial_agent_id }),
  ...(row.trial_draft_hash === null ? {} : { trialDraftHash: row.trial_draft_hash }),
  ...(row.trial_team_id === null ? {} : { trialTeamId: row.trial_team_id }),
  ...(row.trial_team_draft_hash === null ? {} : { trialTeamDraftHash: row.trial_team_draft_hash }),
  ...(row.model_provider_id === null || row.model_id === null
    ? {}
    : { model: { providerId: row.model_provider_id, modelId: row.model_id } }),
  ...(row.thinking_level === null
    ? {}
    : { thinkingLevel: row.thinking_level as NonNullable<SessionRecord['thinkingLevel']> }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toProvider = (row: ProviderRow): ProviderConfig => ({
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
const toEvent = (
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

const toMcpServer = (row: McpServerRow): McpServerRecord => ({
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

interface WatchRow {
  watch_id: string
  repo: string
  pr_number: number | null
  branch: string | null
  base_branch: string | null
  verify_command: string | null
  forge: AutoFixForge | null
  remote_host: string | null
  project_path: string
  triggers: string
  max_attempts: number
  enabled: number
  attempts: number
  last_signature: string | null
  last_comment_id: number | null
  last_evaluated_at: number | null
  post_merge_sha: string | null
  created_at: number
}

interface AutoFixJobRow {
  job_id: string
  watch_id: string
  session_id: string | null
  trigger: AutoFixTrigger
  signature: string
  status: AutoFixJobRecord['status']
  attempt: number
  detail: string | null
  created_at: number
  updated_at: number
}

/** 触发项是 JSON 数组；无法解析时按仅 CI 处理，避免整条监视失效。 */
const parseTriggers = (value: string): AutoFixTrigger[] => {
  try {
    const parsed: unknown = JSON.parse(value)
    if (Array.isArray(parsed)) {
      const triggers = parsed.filter(
        (item): item is AutoFixTrigger =>
          item === 'ci' || item === 'conflict' || item === 'comment',
      )
      if (triggers.length > 0) return triggers
    }
  } catch {
    // 落到默认值
  }
  return ['ci']
}

const toWatch = (row: WatchRow): PullRequestWatchRecord => ({
  watchId: row.watch_id,
  repo: row.repo,
  ...(row.pr_number === null ? {} : { prNumber: row.pr_number }),
  ...(row.branch === null ? {} : { branch: row.branch }),
  ...(row.base_branch === null ? {} : { baseBranch: row.base_branch }),
  ...(row.verify_command === null ? {} : { verifyCommand: row.verify_command }),
  ...(row.forge === null ? {} : { forge: row.forge }),
  ...(row.remote_host === null ? {} : { remoteHost: row.remote_host }),
  projectPath: row.project_path,
  triggers: parseTriggers(row.triggers),
  maxAttempts: row.max_attempts,
  enabled: row.enabled === 1,
  attempts: row.attempts,
  ...(row.last_signature === null ? {} : { lastSignature: row.last_signature }),
  ...(row.last_comment_id === null ? {} : { lastCommentId: row.last_comment_id }),
  ...(row.last_evaluated_at === null ? {} : { lastEvaluatedAt: row.last_evaluated_at }),
  ...(row.post_merge_sha === null ? {} : { postMergeSha: row.post_merge_sha }),
  createdAt: row.created_at,
})

const toAutoFixJob = (row: AutoFixJobRow): AutoFixJobRecord => ({
  jobId: row.job_id,
  watchId: row.watch_id,
  ...(row.session_id === null ? {} : { sessionId: row.session_id }),
  trigger: row.trigger,
  signature: row.signature,
  status: row.status,
  attempt: row.attempt,
  ...(row.detail === null ? {} : { detail: row.detail }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

interface ScheduledTaskRow {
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
  next_run_at: number | null
  last_run_at: number | null
  last_status: string | null
  last_session_id: string | null
  run_count: number
  created_at: number
  updated_at: number
}

interface ScheduledTaskRunRow {
  run_id: string
  task_id: string
  scheduled_for: number
  session_id: string | null
  status: string
  detail: string | null
  started_at: number
  finished_at: number | null
}

const toScheduledTaskSpec = (kind: string, expression: string): ScheduledTaskSpec =>
  kind === 'cron' ? { kind: 'cron', expression } : { kind: 'once', at: Number(expression) }

const toScheduledTask = (row: ScheduledTaskRow): ScheduledTaskRecord => ({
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
  ...(row.next_run_at === null ? {} : { nextRunAt: row.next_run_at }),
  ...(row.last_run_at === null ? {} : { lastRunAt: row.last_run_at }),
  ...(row.last_status === null ? {} : { lastStatus: row.last_status as ScheduledTaskStatus }),
  ...(row.last_session_id === null ? {} : { lastSessionId: row.last_session_id }),
  runCount: row.run_count,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toScheduledTaskRun = (row: ScheduledTaskRunRow): ScheduledTaskRunRecord => ({
  runId: row.run_id,
  taskId: row.task_id,
  scheduledFor: row.scheduled_for,
  ...(row.session_id === null ? {} : { sessionId: row.session_id }),
  status: row.status as ScheduledTaskRunRecord['status'],
  ...(row.detail === null ? {} : { detail: row.detail }),
  startedAt: row.started_at,
  ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
})

const toMcpToolPref = (row: McpToolPrefRow): McpToolPref => ({
  serverId: row.server_id,
  name: row.name,
  category: row.category,
  effect: row.effect,
})

export function openSqliteStorage(options: SqliteStorageOptions): SqliteStorage {
  const now = options.now ?? Date.now
  const migration = migrateDatabase({
    file: options.file,
    migrations: options.migrations ?? MIGRATIONS,
    now,
  })

  const db = new Database(options.file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  const q = {
    projectById: db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE project_id = ?'),
    projectByPath: db.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE path = ?'),
    projects: db.prepare<[], ProjectRow>(
      'SELECT * FROM projects WHERE removed_at IS NULL ORDER BY created_at DESC, project_id',
    ),
    insertProject: db.prepare(
      `INSERT INTO projects
         (project_id, name, path, created_at, read_agents_md, enable_project_skills)
       VALUES (@projectId, @name, @path, @createdAt, 1, 1)`,
    ),
    updateProject: db.prepare(
      `UPDATE projects SET
         name = coalesce(@name, name),
         read_agents_md = coalesce(@readAgentsMd, read_agents_md),
         enable_project_skills = coalesce(@enableSkills, enable_project_skills),
         pinned_at = CASE WHEN @pinChanged = 1 THEN @pinnedAt ELSE pinned_at END,
         archived_at = CASE WHEN @archiveChanged = 1 THEN @archivedAt ELSE archived_at END
       WHERE project_id = @projectId AND removed_at IS NULL`,
    ),
    removeProject: db.prepare(
      'UPDATE projects SET removed_at = @at WHERE project_id = @projectId AND removed_at IS NULL',
    ),
    restoreProject: db.prepare(
      'UPDATE projects SET removed_at = NULL WHERE project_id = @projectId',
    ),
    sessionById: db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE session_id = ?'),
    sessions: db.prepare<
      {
        projectId: string | null
        includeArchived: number
        includeTrial: number
        includeAutoFix: number
      },
      SessionRow
    >(
      `SELECT * FROM sessions
       WHERE (@includeArchived = 1 OR archived = 0)
         AND (@includeTrial = 1 OR kind <> 'trial')
         AND (@includeAutoFix = 1 OR kind <> 'auto-fix')
         AND (@projectId IS NULL OR project_id = @projectId)
       ORDER BY pinned DESC, updated_at DESC, session_id`,
    ),
    insertSession: db.prepare(
      `INSERT INTO sessions
         (session_id, project_id, project_path, workspace_path, title, archived,
          kind, trial_agent_id, trial_draft_hash, trial_team_id, trial_team_draft_hash,
          model_provider_id, model_id, created_at, updated_at)
       VALUES (@sessionId, @projectId, @projectPath, @workspacePath, @title, 0,
          @kind, @trialAgentId, @trialDraftHash, @trialTeamId, @trialTeamDraftHash,
          @modelProviderId, @modelId, @at, @at)`,
    ),
    setSessionModel: db.prepare(
      `UPDATE sessions SET model_provider_id = @providerId, model_id = @modelId, updated_at = @at
       WHERE session_id = @sessionId`,
    ),
    setSessionThinkingLevel: db.prepare(
      `UPDATE sessions SET thinking_level = @thinkingLevel, updated_at = @at
       WHERE session_id = @sessionId`,
    ),
    setSessionKind: db.prepare(
      'UPDATE sessions SET kind = @kind, updated_at = @at WHERE session_id = @sessionId',
    ),
    updateSession: db.prepare(
      `UPDATE sessions SET
         title = coalesce(@title, title),
         archived = max(archived, @archived),
         updated_at = @at
       WHERE session_id = @sessionId`,
    ),
    // 取消归档要能把 archived 归零，updateSession 的 max(archived, @archived) 做不到
    unarchiveSession: db.prepare(
      'UPDATE sessions SET archived = 0, updated_at = @at WHERE session_id = @sessionId',
    ),
    // 置顶不碰 updated_at：列表先按置顶、再按最近使用排，置顶本身不算“刚用过”。
    setSessionPinned: db.prepare(
      'UPDATE sessions SET pinned = @pinned WHERE session_id = @sessionId',
    ),
    deleteSessionEvents: db.prepare('DELETE FROM events WHERE session_id = ?'),
    deleteSessionFileChanges: db.prepare('DELETE FROM file_changes WHERE session_id = ?'),
    // hunks.change_id 没有 ON DELETE CASCADE：必须先删 hunk，再删改动记录（M1-08b）。
    deleteSessionHunks: db.prepare(
      'DELETE FROM hunks WHERE change_id IN (SELECT change_id FROM file_changes WHERE session_id = ?)',
    ),
    deleteSessionPermissionRules: db.prepare('DELETE FROM permission_rules WHERE session_id = ?'),
    deleteSessionRuns: db.prepare('DELETE FROM agent_runs WHERE session_id = ?'),
    deleteSessionSnapshots: db.prepare('DELETE FROM run_snapshots WHERE session_id = ?'),
    deleteSessionChangeSets: db.prepare('DELETE FROM change_sets WHERE session_id = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE session_id = ?'),
    providers: db.prepare<[], ProviderRow>('SELECT * FROM provider_configs ORDER BY position'),
    providerById: db.prepare<[string], ProviderRow>(
      'SELECT * FROM provider_configs WHERE provider_id = ?',
    ),
    deleteProviders: db.prepare('DELETE FROM provider_configs'),
    insertProvider: db.prepare(
      `INSERT INTO provider_configs
         (provider_id, position, kind, display_name, base_url, credential_ref, template, compat,
          models, catalog, updated_at)
       VALUES (@id, @position, @kind, @displayName, @baseUrl, @credentialRef, @template, @compat,
          @models, @catalog, @at)`,
    ),
    maxSeq: db.prepare<[string], { seq: number | null }>(
      'SELECT max(seq) AS seq FROM events WHERE session_id = ?',
    ),
    insertEvent: db.prepare(
      `INSERT INTO events (session_id, seq, run_id, parent_run_id, turn_id, step_id, type, v, ts, payload)
       VALUES (@sessionId, @seq, @runId, @parentRunId, @turnId, @stepId, @type, @v, @ts, @payload)`,
    ),
    readAfter: db.prepare<[string, number, number], EventRow>(
      'SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    ),
    readTurn: db.prepare<[string, number, string, number], EventRow>(
      `SELECT * FROM events
       WHERE session_id = ? AND seq <= ?
         AND seq > COALESCE((
           SELECT MAX(seq) FROM events
           WHERE session_id = ? AND seq < ?
             AND parent_run_id IS NULL
             AND type IN ('turn.completed', 'turn.failed', 'turn.aborted')
         ), 0)
       ORDER BY seq`,
    ),
    changeById: db.prepare<[string], FileChangeRow>(
      'SELECT * FROM file_changes WHERE change_id = ?',
    ),
    changesBySession: db.prepare<[string], FileChangeRow>(
      'SELECT * FROM file_changes WHERE session_id = ? ORDER BY rowid',
    ),
    hunksByChange: db.prepare<[string], HunkRow>(
      'SELECT * FROM hunks WHERE change_id = ? ORDER BY position',
    ),
    hunksBySession: db.prepare<[string], HunkRow>(
      `SELECT h.* FROM hunks h JOIN file_changes c ON c.change_id = h.change_id
       WHERE c.session_id = ? ORDER BY h.change_id, h.position`,
    ),
    insertChange: db.prepare(
      `INSERT INTO file_changes
         (change_id, session_id, run_id, turn_id, tool_call_id, path, kind, before_hash,
          after_hash, revert_of, status, added, removed, created_at)
       VALUES (@changeId, @sessionId, @runId, @turnId, @toolCallId, @path, @kind, @beforeHash,
          @afterHash, @revertOf, 'pending', @added, @removed, @at)`,
    ),
    insertHunk: db.prepare(
      `INSERT INTO hunks (change_id, position, old_start, old_lines, new_start, new_lines, status)
       VALUES (@changeId, @position, @oldStart, @oldLines, @newStart, @newLines, 'pending')`,
    ),
    setChangeStatus: db.prepare('UPDATE file_changes SET status = ? WHERE change_id = ?'),
    ruleById: db.prepare<[string], PermissionRuleRow>(
      'SELECT * FROM permission_rules WHERE rule_id = ?',
    ),
    rules: db.prepare<{ projectId: string | null; sessionId: string | null }, PermissionRuleRow>(
      `SELECT * FROM permission_rules
       WHERE scope = 'global'
          OR (scope = 'project' AND project_id = @projectId)
          OR (scope = 'session' AND session_id = @sessionId)
       ORDER BY CASE scope WHEN 'global' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, rowid`,
    ),
    insertRule: db.prepare(
      `INSERT INTO permission_rules
         (rule_id, scope, project_id, session_id, effect, match, source, created_at)
       VALUES (@ruleId, @scope, @projectId, @sessionId, @effect, @match, @source, @at)`,
    ),
    deleteRule: db.prepare('DELETE FROM permission_rules WHERE rule_id = ?'),
    memoryById: db.prepare<[string], MemoryEntryRow>(
      'SELECT * FROM memory_entries WHERE memory_id = ?',
    ),
    memories: db.prepare<
      { projectId: string | null; sessionId: string | null; status: string | null },
      MemoryEntryRow
    >(
      `SELECT * FROM memory_entries
       WHERE (@status IS NULL OR status = @status)
         AND superseded_by IS NULL
         AND ((scope = 'session' AND session_id = @sessionId)
           OR (scope = 'project' AND project_id = @projectId)
           OR scope = 'global')
       ORDER BY CASE scope WHEN 'session' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, rowid`,
    ),
    allMemories: db.prepare<{ scope: string | null; status: string | null }, MemoryEntryRow>(
      `SELECT * FROM memory_entries
       WHERE (@status IS NULL OR status = @status) AND (@scope IS NULL OR scope = @scope)
         AND superseded_by IS NULL
       ORDER BY CASE scope WHEN 'session' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, rowid`,
    ),
    insertMemory: db.prepare(
      `INSERT INTO memory_entries
         (memory_id, scope, session_id, project_id, content, status, source, importance,
          source_run_id, source_agent_id, created_at, updated_at)
       VALUES (@memoryId, @scope, @sessionId, @projectId, @content, @status, @source, @importance,
          @sourceRunId, @sourceAgentId, @at, @at)`,
    ),
    setMemoryStatus: db.prepare(
      'UPDATE memory_entries SET status = ?, updated_at = ? WHERE memory_id = ?',
    ),
    setMemoryContent: db.prepare(
      'UPDATE memory_entries SET content = ?, updated_at = ? WHERE memory_id = ?',
    ),
    setMemoryPinned: db.prepare('UPDATE memory_entries SET pinned = ? WHERE memory_id = ?'),
    setMemoryImportance: db.prepare('UPDATE memory_entries SET importance = ? WHERE memory_id = ?'),
    setMemoryUsage: db.prepare(
      'UPDATE memory_entries SET use_count = use_count + 1, last_used_at = ? WHERE memory_id = ?',
    ),
    setMemorySuperseded: db.prepare(
      'UPDATE memory_entries SET superseded_by = ? WHERE memory_id = ?',
    ),
    deleteMemory: db.prepare('DELETE FROM memory_entries WHERE memory_id = ?'),
    setHunkStatus: db.prepare('UPDATE hunks SET status = ? WHERE change_id = ?'),
    setHunkAt: db.prepare('UPDATE hunks SET status = ? WHERE change_id = ? AND position = ?'),
    skillPref: db.prepare<[string, string, string], SkillPrefRow>(
      'SELECT * FROM skill_prefs WHERE scope = ? AND source = ? AND name = ?',
    ),
    skillPrefsByScope: db.prepare<[string], SkillPrefRow>(
      'SELECT * FROM skill_prefs WHERE scope = ? ORDER BY source, name',
    ),
    upsertSkillPref: db.prepare(
      `INSERT INTO skill_prefs (scope, source, name, enabled, pinned)
       VALUES (@scope, @source, @name, @enabled, @pinned)
       ON CONFLICT (scope, source, name) DO UPDATE SET
         enabled = excluded.enabled,
         pinned = excluded.pinned`,
    ),
    deleteSkillPref: db.prepare(
      'DELETE FROM skill_prefs WHERE scope = ? AND source = ? AND name = ?',
    ),
    mcpServers: db.prepare<[], McpServerRow>('SELECT * FROM mcp_servers ORDER BY created_at'),
    mcpServerById: db.prepare<[string], McpServerRow>(
      'SELECT * FROM mcp_servers WHERE server_id = ?',
    ),
    insertMcpServer: db.prepare(
      `INSERT INTO mcp_servers
         (server_id, name, kind, command, args, cwd, url, auth, header_name, credential_ref,
          env, enabled, created_at, updated_at)
       VALUES (@serverId, @name, @kind, @command, @args, @cwd, @url, @auth, @headerName,
          @credentialRef, @env, @enabled, @at, @at)`,
    ),
    updateMcpServer: db.prepare(
      `UPDATE mcp_servers SET
         name = @name, kind = @kind, command = @command, args = @args, cwd = @cwd,
         url = @url, auth = @auth, header_name = @headerName, credential_ref = @credentialRef,
         env = @env, enabled = @enabled, updated_at = @at
       WHERE server_id = @serverId`,
    ),
    deleteMcpServer: db.prepare('DELETE FROM mcp_servers WHERE server_id = ?'),
    agents: db.prepare<[], AgentRow>('SELECT * FROM agents ORDER BY created_at'),
    agentById: db.prepare<[string], AgentRow>('SELECT * FROM agents WHERE agent_id = ?'),
    insertAgent: db.prepare(
      `INSERT INTO agents (agent_id, source, archived, draft, created_at, updated_at)
       VALUES (@agentId, @source, 0, @draft, @at, @at)`,
    ),
    setAgentDraft: db.prepare(
      'UPDATE agents SET draft = @draft, updated_at = @at WHERE agent_id = @agentId',
    ),
    setAgentArchived: db.prepare(
      'UPDATE agents SET archived = @archived, updated_at = @at WHERE agent_id = @agentId',
    ),
    deleteAgent: db.prepare('DELETE FROM agents WHERE agent_id = ?'),
    deleteAgentVersions: db.prepare('DELETE FROM agent_versions WHERE agent_id = ?'),
    agentVersions: db.prepare<[string], AgentVersionRow>(
      'SELECT * FROM agent_versions WHERE agent_id = ? ORDER BY version',
    ),
    agentVersion: db.prepare<[string, number], AgentVersionRow>(
      'SELECT * FROM agent_versions WHERE agent_id = ? AND version = ?',
    ),
    insertAgentVersion: db.prepare(
      `INSERT INTO agent_versions (agent_id, version, definition, published_at)
       VALUES (@agentId, @version, @definition, @at)`,
    ),
    teams: db.prepare<[], AgentTeamRow>('SELECT * FROM agent_teams ORDER BY created_at'),
    teamById: db.prepare<[string], AgentTeamRow>('SELECT * FROM agent_teams WHERE team_id = ?'),
    insertTeam: db.prepare(
      `INSERT INTO agent_teams (team_id, archived, draft, created_at, updated_at)
       VALUES (@teamId, 0, @draft, @at, @at)`,
    ),
    setTeamDraft: db.prepare(
      'UPDATE agent_teams SET draft = @draft, updated_at = @at WHERE team_id = @teamId',
    ),
    setTeamArchived: db.prepare(
      'UPDATE agent_teams SET archived = @archived, updated_at = @at WHERE team_id = @teamId',
    ),
    deleteTeam: db.prepare('DELETE FROM agent_teams WHERE team_id = ?'),
    deleteTeamVersions: db.prepare('DELETE FROM agent_team_versions WHERE team_id = ?'),
    teamVersions: db.prepare<[string], AgentTeamVersionRow>(
      'SELECT * FROM agent_team_versions WHERE team_id = ? ORDER BY version',
    ),
    teamVersion: db.prepare<[string, number], AgentTeamVersionRow>(
      'SELECT * FROM agent_team_versions WHERE team_id = ? AND version = ?',
    ),
    insertTeamVersion: db.prepare(
      `INSERT INTO agent_team_versions (team_id, version, definition, published_at)
       VALUES (@teamId, @version, @definition, @at)`,
    ),
    mcpToolPrefs: db.prepare<[string], McpToolPrefRow>(
      'SELECT * FROM mcp_tool_prefs WHERE server_id = ? ORDER BY name',
    ),
    mcpToolPref: db.prepare<[string, string], McpToolPrefRow>(
      'SELECT * FROM mcp_tool_prefs WHERE server_id = ? AND name = ?',
    ),
    upsertMcpToolPref: db.prepare(
      `INSERT INTO mcp_tool_prefs (server_id, name, category, effect)
       VALUES (@serverId, @name, @category, @effect)
       ON CONFLICT (server_id, name) DO UPDATE SET
         category = excluded.category,
         effect = excluded.effect`,
    ),
    deleteMcpToolPrefs: db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?'),
    runSnapshotById: db.prepare<[string], RunSnapshotRow>(
      'SELECT * FROM run_snapshots WHERE snapshot_id = ?',
    ),
    insertRunSnapshot: db.prepare(
      `INSERT INTO run_snapshots
         (snapshot_id, session_id, run_id, parent_run_id, turn_id, step_id, created_at, tokens, data)
       VALUES (@snapshotId, @sessionId, @runId, @parentRunId, @turnId, @stepId, @at, @tokens, @data)`,
    ),
    runSnapshotsByRun: db.prepare<[string, number], RunSnapshotRow>(
      'SELECT * FROM run_snapshots WHERE run_id = ? ORDER BY created_at, rowid LIMIT ?',
    ),
    pruneRunSnapshots: db.prepare(
      `DELETE FROM run_snapshots WHERE run_id = @runId AND snapshot_id NOT IN (
         SELECT snapshot_id FROM run_snapshots WHERE run_id = @runId
         ORDER BY created_at DESC, rowid DESC LIMIT 20
       )`,
    ),
    changeSetById: db.prepare<[string], ChangeSetRow>(
      'SELECT * FROM change_sets WHERE change_set_id = ?',
    ),
    changeSetsBySession: db.prepare<[string], ChangeSetRow>(
      'SELECT * FROM change_sets WHERE session_id = ? ORDER BY created_at, rowid',
    ),
    insertChangeSet: db.prepare(
      `INSERT INTO change_sets
         (change_set_id, session_id, run_id, parent_run_id, base_commit, base_created_at, git_dir,
          workspace_path, status, created_at, merged_at, checkpoint_commit)
       VALUES (@changeSetId, @sessionId, @runId, @parentRunId, @baseCommit, @baseCreatedAt, @gitDir,
         @workspacePath, @status, @createdAt, NULL, NULL)`,
    ),
    setChangeSetStatus: db.prepare(
      `UPDATE change_sets
       SET status = @status,
           merged_at = CASE WHEN @status = 'applied' THEN @at ELSE merged_at END
       WHERE change_set_id = @changeSetId`,
    ),
    setChangeSetCheckpoint: db.prepare(
      'UPDATE change_sets SET checkpoint_commit = @commit WHERE change_set_id = @changeSetId',
    ),
    changeSetFiles: db.prepare<[string], ChangeSetFileRow>(
      'SELECT * FROM change_set_files WHERE change_set_id = ? ORDER BY path',
    ),
    changeSetFile: db.prepare<[string, string], ChangeSetFileRow>(
      'SELECT * FROM change_set_files WHERE change_set_id = ? AND path = ?',
    ),
    insertChangeSetFile: db.prepare(
      `INSERT INTO change_set_files
         (change_set_id, path, status, kind, added, removed, patch, binary, large, base_hash,
          content_hash)
       VALUES (@changeSetId, @path, 'pending', @kind, @added, @removed, @patch, @binary, @large,
         @baseHash, @contentHash)`,
    ),
    setChangeSetFileStatus: db.prepare(
      `UPDATE change_set_files SET status = @status
       WHERE change_set_id = @changeSetId AND path = @path`,
    ),
    insertSearchText: db.prepare(
      'INSERT INTO session_search_text (session_id, text) VALUES (@sessionId, @text)',
    ),
    upsertSearchText: db.prepare(
      `INSERT INTO session_search_text (session_id, text) VALUES (@sessionId, @text)
       ON CONFLICT (session_id) DO UPDATE SET
         text = session_search_text.text || char(10) || excluded.text`,
    ),
    deleteSearchText: db.prepare('DELETE FROM session_search_text WHERE session_id = ?'),
    countSearchText: db.prepare<[], { count: number }>(
      'SELECT COUNT(*) AS count FROM session_search_text',
    ),
    searchableEvents: db.prepare<[], { session_id: string; payload: string }>(
      `SELECT session_id, payload FROM events
       WHERE type IN ('message.user', 'message.assistant.completed')
       ORDER BY session_id, seq`,
    ),
    searchTextFts: db.prepare<{ query: string; includeArchived: number; limit: number }, SearchRow>(
      `SELECT search.session_id AS session_id, search.text AS text
       FROM session_search_fts
       JOIN session_search_text AS search ON search.rowid = session_search_fts.rowid
       JOIN sessions AS s ON s.session_id = search.session_id
       WHERE session_search_fts MATCH @query
         AND (@includeArchived = 1 OR s.archived = 0)
         AND s.kind = 'normal'
       ORDER BY s.pinned DESC, s.updated_at DESC
       LIMIT @limit`,
    ),
  }

  const toSkillPref = (row: SkillPrefRow): SkillPref => ({
    scope: row.scope,
    source: row.source,
    name: row.name,
    enabled: row.enabled === 1,
    pinned: row.pinned === 1,
  })

  const updateSession = (
    sessionId: string,
    title: string | null,
    archived: 0 | 1,
  ): SessionRecord => {
    const { changes } = q.updateSession.run({ sessionId, title, archived, at: now() })
    if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
    return toSession(q.sessionById.get(sessionId)!)
  }

  const maxSeq = (sessionId: string): number => q.maxSeq.get(sessionId)?.seq ?? 0

  /** 旧数据库首次打开时回填搜索正文；之后由 `append` 增量维护。 */
  const backfillSearch = (): void => {
    if ((q.countSearchText.get()?.count ?? 0) > 0) return
    const rows = q.searchableEvents.all()
    if (rows.length === 0) return
    const bySession = new Map<string, string[]>()
    for (const row of rows) {
      let content: unknown
      try {
        content = (JSON.parse(row.payload) as { content?: unknown }).content
      } catch {
        continue
      }
      if (!Array.isArray(content)) continue
      const text = contentText(content as readonly ContentPart[])
      if (text === undefined) continue
      const list = bySession.get(row.session_id) ?? []
      list.push(text)
      bySession.set(row.session_id, list)
    }
    if (bySession.size === 0) return
    db.transaction(() => {
      for (const [sessionId, texts] of bySession) {
        q.insertSearchText.run({ sessionId, text: texts.join('\n') })
      }
    })()
  }
  backfillSearch()

  const addRunSnapshot = db.transaction((input: AddRunSnapshotInput): RunSnapshotRecord => {
    if (!q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.runSnapshotById.get(input.snapshotId)) {
      throw new StorageError(StorageErrorCode.Conflict, { snapshotId: input.snapshotId })
    }
    q.insertRunSnapshot.run({
      snapshotId: input.snapshotId,
      sessionId: input.sessionId,
      runId: input.runId,
      parentRunId: input.parentRunId ?? null,
      turnId: input.turnId ?? null,
      stepId: input.stepId ?? null,
      at: now(),
      tokens: input.tokens,
      data: JSON.stringify(input.data),
    })
    q.pruneRunSnapshots.run({ runId: input.runId })
    return toRunSnapshot(q.runSnapshotById.get(input.snapshotId)!)
  })

  const replaceProviders = db.transaction((configs: readonly ProviderConfig[]) => {
    q.deleteProviders.run()
    const at = now()
    configs.forEach((config, position) => {
      if (q.providerById.get(config.id)) {
        throw new StorageError(StorageErrorCode.Conflict, { providerId: config.id })
      }
      q.insertProvider.run({
        id: config.id,
        position,
        kind: config.kind,
        displayName: config.displayName,
        baseUrl: config.baseUrl,
        credentialRef: config.credentialRef ?? null,
        template: config.template ?? null,
        compat: config.compat ? JSON.stringify(config.compat) : null,
        models: JSON.stringify(config.models),
        catalog: config.catalog ? JSON.stringify(config.catalog) : null,
        at,
      })
    })
  })

  const createChangeSet = db.transaction((input: CreateChangeSetInput): ChangeSetRecord => {
    if (!q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.changeSetById.get(input.changeSetId)) {
      throw new StorageError(StorageErrorCode.Conflict, { changeSetId: input.changeSetId })
    }
    q.insertChangeSet.run({
      changeSetId: input.changeSetId,
      sessionId: input.sessionId,
      runId: input.runId,
      parentRunId: input.parentRunId ?? null,
      baseCommit: input.baseCommit,
      baseCreatedAt: input.baseCreatedAt ?? null,
      gitDir: input.gitDir,
      workspacePath: input.workspacePath,
      status: 'pending',
      createdAt: now(),
    })
    return toChangeSet(q.changeSetById.get(input.changeSetId)!)
  })

  const requireChangeSet = (changeSetId: string): ChangeSetRow => {
    const row = q.changeSetById.get(changeSetId)
    if (!row) throw new StorageError(StorageErrorCode.NotFound, { changeSetId })
    return row
  }

  const addChangeSetFile = db.transaction((input: AddChangeSetFileInput): ChangeSetFileRecord => {
    requireChangeSet(input.changeSetId)
    if (q.changeSetFile.get(input.changeSetId, input.path)) {
      throw new StorageError(StorageErrorCode.Conflict, {
        changeSetId: input.changeSetId,
        path: input.path,
      })
    }
    q.insertChangeSetFile.run({
      changeSetId: input.changeSetId,
      path: input.path,
      kind: input.kind,
      added: input.added,
      removed: input.removed,
      patch: input.patch ?? null,
      binary: input.binary ? 1 : 0,
      large: input.large ? 1 : 0,
      baseHash: input.baseHash ?? null,
      contentHash: input.contentHash ?? null,
    })
    return toChangeSetFile(q.changeSetFile.get(input.changeSetId, input.path)!)
  })

  const append = db.transaction((events: readonly PersistedEvent[]) => {
    const lastSeq = new Map<string, number>()
    for (const event of events) {
      if (isLiveEventType(event.type)) {
        throw new StorageError(StorageErrorCode.InvalidEvent, { type: event.type, seq: event.seq })
      }
      let last = lastSeq.get(event.sessionId)
      if (last === undefined) {
        if (!q.sessionById.get(event.sessionId)) {
          throw new StorageError(StorageErrorCode.InvalidEvent, { sessionId: event.sessionId })
        }
        last = maxSeq(event.sessionId)
      }
      // 严格递增，允许空缺（增量事件占用的 seq 不落库）
      if (event.seq <= last) {
        throw new StorageError(StorageErrorCode.SeqConflict, {
          sessionId: event.sessionId,
          after: last,
          actual: event.seq,
        })
      }
      q.insertEvent.run({
        sessionId: event.sessionId,
        seq: event.seq,
        runId: event.runId,
        parentRunId: event.parentRunId ?? null,
        turnId: event.turnId ?? null,
        stepId: event.stepId ?? null,
        type: event.type,
        v: event.v,
        ts: event.ts,
        payload: JSON.stringify(event.payload),
      })
      const text = searchableText(event)
      if (text !== undefined) q.upsertSearchText.run({ sessionId: event.sessionId, text })
      lastSeq.set(event.sessionId, event.seq)
    }
  })

  const getChange = (changeId: string): FileChangeRecord | undefined => {
    const row = q.changeById.get(changeId)
    return row && toFileChange(row, q.hunksByChange.all(changeId))
  }

  const createChange = db.transaction((input: CreateFileChangeInput): FileChangeRecord => {
    if (!q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.changeById.get(input.changeId)) {
      throw new StorageError(StorageErrorCode.Conflict, { changeId: input.changeId })
    }
    if (input.revertOf !== undefined && !q.changeById.get(input.revertOf)) {
      throw new StorageError(StorageErrorCode.NotFound, { changeId: input.revertOf })
    }
    q.insertChange.run({
      changeId: input.changeId,
      sessionId: input.sessionId,
      runId: input.runId ?? null,
      turnId: input.turnId ?? null,
      toolCallId: input.toolCallId ?? null,
      path: input.path,
      kind: input.kind,
      beforeHash: input.beforeHash ?? null,
      afterHash: input.afterHash ?? null,
      revertOf: input.revertOf ?? null,
      added: input.added,
      removed: input.removed,
      at: now(),
    })
    input.hunks.forEach((hunk, position) =>
      q.insertHunk.run({
        changeId: input.changeId,
        position,
        oldStart: hunk.oldStart,
        oldLines: hunk.oldLines,
        newStart: hunk.newStart,
        newLines: hunk.newLines,
      }),
    )
    return getChange(input.changeId)!
  })

  const setChangeStatus = db.transaction(
    (changeId: string, status: FileChangeStatus): FileChangeRecord => {
      const { changes } = q.setChangeStatus.run(status, changeId)
      if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { changeId })
      q.setHunkStatus.run(status, changeId)
      return getChange(changeId)!
    },
  )

  const setOneHunkStatus = db.transaction(
    (changeId: string, hunkIndex: number, status: FileChangeStatus): FileChangeRecord => {
      const current = getChange(changeId)
      if (!current || !Number.isInteger(hunkIndex) || hunkIndex < 0 || !current.hunks[hunkIndex]) {
        throw new StorageError(StorageErrorCode.NotFound, { changeId, hunkIndex })
      }
      q.setHunkAt.run(status, changeId, hunkIndex)
      const next = getChange(changeId)!
      const allReverted = next.hunks.every((hunk) => hunk.status === 'reverted')
      const changeStatus = allReverted
        ? 'reverted'
        : next.status === 'reverted'
          ? 'pending'
          : next.status
      if (changeStatus !== next.status) q.setChangeStatus.run(changeStatus, changeId)
      return changeStatus === next.status ? next : getChange(changeId)!
    },
  )

  const addRule = db.transaction((input: AddPermissionRuleInput): PermissionRuleRecord => {
    checkPermissionRuleOwner(input)
    const { rule } = input
    if (input.projectId !== undefined && !q.projectById.get(input.projectId)) {
      throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
    }
    if (input.sessionId !== undefined && !q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (q.ruleById.get(rule.id)) {
      throw new StorageError(StorageErrorCode.Conflict, { ruleId: rule.id })
    }
    q.insertRule.run({
      ruleId: rule.id,
      scope: rule.scope,
      projectId: input.projectId ?? null,
      sessionId: input.sessionId ?? null,
      effect: rule.effect,
      match: JSON.stringify(rule.match),
      source: rule.source,
      at: now(),
    })
    return toPermissionRule(q.ruleById.get(rule.id)!)
  })

  const proposeMemory = db.transaction((input: ProposeMemoryInput): MemoryEntryRecord => {
    checkMemoryOwner(input)
    if (input.sessionId !== undefined && !q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (input.projectId !== undefined && !q.projectById.get(input.projectId)) {
      throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
    }
    if (q.memoryById.get(input.memoryId)) {
      throw new StorageError(StorageErrorCode.Conflict, { memoryId: input.memoryId })
    }
    const importance = input.importance ?? MEMORY_IMPORTANCE_DEFAULT
    checkMemoryImportance(importance)
    q.insertMemory.run({
      memoryId: input.memoryId,
      scope: input.scope,
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      content: input.content,
      status: 'proposed',
      source: input.source ?? 'remember',
      importance,
      sourceRunId: input.sourceRunId ?? null,
      sourceAgentId: input.sourceAgentId ?? null,
      at: now(),
    })
    return toMemoryEntry(q.memoryById.get(input.memoryId)!)
  })

  const createMemory = db.transaction((input: CreateMemoryInput): MemoryEntryRecord => {
    checkMemoryOwner(input)
    if (input.sessionId !== undefined && !q.sessionById.get(input.sessionId)) {
      throw new StorageError(StorageErrorCode.NotFound, { sessionId: input.sessionId })
    }
    if (input.projectId !== undefined && !q.projectById.get(input.projectId)) {
      throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
    }
    if (q.memoryById.get(input.memoryId)) {
      throw new StorageError(StorageErrorCode.Conflict, { memoryId: input.memoryId })
    }
    const importance = input.importance ?? MEMORY_IMPORTANCE_DEFAULT
    checkMemoryImportance(importance)
    q.insertMemory.run({
      memoryId: input.memoryId,
      scope: input.scope,
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      content: input.content,
      status: 'active',
      source: input.source ?? 'user',
      importance,
      sourceRunId: null,
      sourceAgentId: null,
      at: now(),
    })
    return toMemoryEntry(q.memoryById.get(input.memoryId)!)
  })

  /** SQLite LIKE 的字面量转义。 */
  const escapeLike = (value: string): string =>
    value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')

  /**
   * 记忆检索（M10-03）：trigram FTS 覆盖 ≥3 字符的词（中文与英文子串都可用）；更短的词退回 LIKE。
   * 任一词项命中即可进入候选，再按命中词项数与出现次数排序；范围隔离与 `list` 相同。
   */
  const searchMemories = (searchOptions: SearchMemoryOptions): MemoryEntryRecord[] => {
    const terms = memoryQueryTerms(searchOptions.query)
    if (terms.length === 0) return []
    if (searchOptions.scopes !== undefined && searchOptions.scopes.length === 0) return []
    const limit = Math.min(50, Math.max(0, searchOptions.limit ?? 5))
    if (limit === 0) return []

    const baseFilters = [
      "m.status = 'active'",
      'm.superseded_by IS NULL',
      `(m.scope = 'global'
        OR (m.scope = 'project' AND m.project_id = @projectId)
        OR (m.scope = 'session' AND m.session_id = @sessionId))`,
    ]
    const params: Record<string, unknown> = {
      sessionId: searchOptions.sessionId ?? null,
      projectId: searchOptions.projectId ?? null,
      candidateLimit: 50,
    }
    const scopeFilters = [...baseFilters]
    if (searchOptions.scopes !== undefined) {
      scopeFilters.push(
        `m.scope IN (${searchOptions.scopes.map((_, index) => `@scope${index}`).join(', ')})`,
      )
      searchOptions.scopes.forEach((scope, index) => {
        params[`scope${index}`] = scope
      })
    }

    const ftsEligible = terms.every((term) => term.length >= 3 && /[\p{L}\p{N}]/u.test(term))
    const bm25Order = `bm25(memory_search_fts), m.pinned DESC, m.importance DESC, m.use_count DESC,
      m.last_used_at DESC, m.updated_at DESC`
    let rows: MemoryEntryRow[]
    if (ftsEligible) {
      params['match'] = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ')
      rows = db
        .prepare<Record<string, unknown>, MemoryEntryRow>(
          `SELECT m.* FROM memory_entries m
           JOIN memory_search_fts ON memory_search_fts.rowid = m.rowid
           WHERE memory_search_fts MATCH @match AND ${scopeFilters.join(' AND ')}
           ORDER BY ${bm25Order}
           LIMIT @candidateLimit`,
        )
        .all(params)
    } else {
      const likeClauses = terms.map((_term, index) => `m.content LIKE @like${index} ESCAPE '\\'`)
      terms.forEach((term, index) => {
        params[`like${index}`] = `%${escapeLike(term)}%`
      })
      const order = `m.pinned DESC, m.importance DESC, m.use_count DESC,
        m.last_used_at DESC, m.updated_at DESC`
      rows = db
        .prepare<Record<string, unknown>, MemoryEntryRow>(
          `SELECT m.* FROM memory_entries m
           WHERE (${likeClauses.join(' OR ')}) AND ${scopeFilters.join(' AND ')}
           ORDER BY ${order}
           LIMIT @candidateLimit`,
        )
        .all(params)
    }

    return rankMemorySearchResults(rows.map(toMemoryEntry), terms, limit)
  }

  const touchMemoryUsage = db.transaction((memoryIds: readonly string[], at: number) => {
    for (const memoryId of memoryIds) q.setMemoryUsage.run(at, memoryId)
  })

  const watchById = (watchId: string): PullRequestWatchRecord | undefined => {
    const row = db
      .prepare<[string], WatchRow>('SELECT * FROM pull_request_watches WHERE watch_id = ?')
      .get(watchId)
    return row && toWatch(row)
  }

  const watchByPullRequest = (
    repo: string,
    prNumber: number,
  ): PullRequestWatchRecord | undefined => {
    const row = db
      .prepare<[string, number], WatchRow>(
        'SELECT * FROM pull_request_watches WHERE repo = ? AND pr_number = ?',
      )
      .get(repo, prNumber)
    return row && toWatch(row)
  }

  const watchByBranch = (
    projectPath: string,
    branch: string,
  ): PullRequestWatchRecord | undefined => {
    const row = db
      .prepare<[string, string], WatchRow>(
        'SELECT * FROM pull_request_watches WHERE project_path = ? AND branch = ?',
      )
      .get(projectPath, branch)
    return row && toWatch(row)
  }

  const autoFixJobById = (jobId: string): AutoFixJobRecord | undefined => {
    const row = db
      .prepare<[string], AutoFixJobRow>('SELECT * FROM auto_fix_jobs WHERE job_id = ?')
      .get(jobId)
    return row && toAutoFixJob(row)
  }

  const scheduledTaskById = (taskId: string): ScheduledTaskRecord | undefined => {
    const row = db
      .prepare<[string], ScheduledTaskRow>('SELECT * FROM scheduled_tasks WHERE task_id = ?')
      .get(taskId)
    return row && toScheduledTask(row)
  }

  const scheduledTaskRunById = (runId: string): ScheduledTaskRunRecord | undefined => {
    const row = db
      .prepare<[string], ScheduledTaskRunRow>('SELECT * FROM scheduled_task_runs WHERE run_id = ?')
      .get(runId)
    return row && toScheduledTaskRun(row)
  }

  const backgroundCommand = (commandId: string): BackgroundCommand | undefined => {
    const row = db
      .prepare<
        [string],
        {
          command_id: string
          session_id: string
          run_id: string
          command: string
          cwd: string
          started_at: number
          ended_at: number | null
          exit_code: number | null
          status: BackgroundCommand['status']
        }
      >(
        `SELECT command_id, session_id, run_id, command, cwd, started_at, ended_at, exit_code, status
      FROM background_commands WHERE command_id = ?`,
      )
      .get(commandId)
    if (!row) return undefined
    return {
      commandId: row.command_id,
      sessionId: row.session_id,
      runId: row.run_id,
      command: row.command,
      cwd: row.cwd,
      startedAt: row.started_at,
      status: row.status,
      ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
      ...(row.exit_code === null && row.ended_at === null ? {} : { exitCode: row.exit_code }),
    }
  }

  const readTypesStatements = new Map<
    number,
    Database.Statement<[string, ...(string | number)[]], EventRow>
  >()

  const readTypesStatement = (count: number) => {
    let stmt = readTypesStatements.get(count)
    if (!stmt) {
      const placeholders = Array.from({ length: count }, () => '?').join(', ')
      stmt = db.prepare<[string, ...(string | number)[]], EventRow>(
        `SELECT * FROM events INDEXED BY events_by_session_type
         WHERE session_id = ? AND type IN (${placeholders}) ORDER BY seq LIMIT ?`,
      )
      readTypesStatements.set(count, stmt)
    }
    return stmt
  }

  const toPersistedEvents = (rows: readonly EventRow[]): PersistedEvent[] =>
    rows.flatMap((row) => {
      const event = toEvent(row, (problem) =>
        options.onInvalidEvent?.(row.session_id, row.seq, problem),
      )
      return event ? [event] : []
    })

  return {
    migration,

    projects: {
      create(input) {
        if (q.projectById.get(input.projectId)) {
          throw new StorageError(StorageErrorCode.Conflict, { projectId: input.projectId })
        }
        if (q.projectByPath.get(input.path)) {
          throw new StorageError(StorageErrorCode.Conflict, { path: input.path })
        }
        q.insertProject.run({ ...input, createdAt: now() })
        return toProject(q.projectById.get(input.projectId)!)
      },
      get(projectId) {
        const row = q.projectById.get(projectId)
        return row && toProject(row)
      },
      getByPath(path) {
        const row = q.projectByPath.get(path)
        return row && toProject(row)
      },
      list: () => q.projects.all().map(toProject),
      update(projectId, patch) {
        const at = now()
        const info = q.updateProject.run({
          projectId,
          name: patch.name ?? null,
          readAgentsMd: patch.readAgentsMd === undefined ? null : patch.readAgentsMd ? 1 : 0,
          enableSkills:
            patch.enableProjectSkills === undefined ? null : patch.enableProjectSkills ? 1 : 0,
          pinChanged: patch.pinned === undefined ? 0 : 1,
          pinnedAt: patch.pinned ? at : null,
          archiveChanged: patch.archived === undefined ? 0 : 1,
          archivedAt: patch.archived ? at : null,
        })
        if (info.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { projectId })
        return toProject(q.projectById.get(projectId)!)
      },
      remove(projectId) {
        const info = q.removeProject.run({ projectId, at: now() })
        if (info.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { projectId })
        return toProject(q.projectById.get(projectId)!)
      },
      restore(projectId) {
        if (!q.projectById.get(projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        q.restoreProject.run({ projectId })
        return toProject(q.projectById.get(projectId)!)
      },
    },

    sessions: {
      create(input) {
        const project = q.projectById.get(input.projectId)
        if (!project)
          throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
        if (q.sessionById.get(input.sessionId)) {
          throw new StorageError(StorageErrorCode.Conflict, { sessionId: input.sessionId })
        }
        const {
          model,
          kind,
          trialAgentId,
          trialDraftHash,
          trialTeamId,
          trialTeamDraftHash,
          ...rest
        } = input
        q.insertSession.run({
          ...rest,
          projectPath: project.path,
          kind: kind ?? 'normal',
          trialAgentId: trialAgentId ?? null,
          trialDraftHash: trialDraftHash ?? null,
          trialTeamId: trialTeamId ?? null,
          trialTeamDraftHash: trialTeamDraftHash ?? null,
          modelProviderId: model?.providerId ?? null,
          modelId: model?.modelId ?? null,
          at: now(),
        })
        return toSession(q.sessionById.get(input.sessionId)!)
      },
      get(sessionId) {
        const row = q.sessionById.get(sessionId)
        return row && toSession(row)
      },
      list(listOptions: ListSessionsOptions = {}) {
        return q.sessions
          .all({
            projectId: listOptions.projectId ?? null,
            includeArchived: listOptions.includeArchived ? 1 : 0,
            includeTrial: listOptions.includeTrial ? 1 : 0,
            includeAutoFix: listOptions.includeAutoFix ? 1 : 0,
          })
          .map(toSession)
      },
      searchText(query: string, searchOptions: SessionSearchOptions = {}) {
        const normalized = normalizeQuery(query)
        if (normalized === undefined) return []
        const limit = Math.max(0, searchOptions.limit ?? 100)
        if (limit === 0) return []
        const includeArchived = searchOptions.includeArchived ? 1 : 0
        const terms = normalized.toLowerCase().split(' ')
        let rows: SearchRow[]
        // trigram 分词只支持 ≥3 个字符的子串；更短的词（常见的中文两字词）退回 LIKE。
        if (terms.every((term) => term.length >= 3)) {
          const match = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' AND ')
          rows = q.searchTextFts.all({ query: match, includeArchived, limit })
        } else {
          const conditions = terms.map(
            (_term, index) => `instr(lower(search.text), @term${index}) > 0`,
          )
          const statement = db.prepare(
            `SELECT search.session_id AS session_id, search.text AS text
             FROM session_search_text AS search
             JOIN sessions AS s ON s.session_id = search.session_id
             WHERE (@includeArchived = 1 OR s.archived = 0)
               AND s.kind = 'normal'
               AND ${conditions.join(' AND ')}
             ORDER BY s.pinned DESC, s.updated_at DESC
             LIMIT @limit`,
          )
          const params: Record<string, string | number> = { includeArchived, limit }
          terms.forEach((term, index) => {
            params[`term${index}`] = term
          })
          rows = statement.all(params) as SearchRow[]
        }
        return rows.map((row): SessionSearchHit => ({
          sessionId: row.session_id,
          snippet: searchSnippet(row.text, normalized),
        }))
      },
      remove(sessionId) {
        if (!q.sessionById.get(sessionId)) {
          throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        }
        db.transaction(() => {
          q.deleteSearchText.run(sessionId)
          q.deleteSessionEvents.run(sessionId)
          q.deleteSessionHunks.run(sessionId)
          q.deleteSessionFileChanges.run(sessionId)
          q.deleteSessionPermissionRules.run(sessionId)
          q.deleteSessionRuns.run(sessionId)
          q.deleteSessionSnapshots.run(sessionId)
          q.deleteSessionChangeSets.run(sessionId)
          q.deleteSession.run(sessionId)
        })()
      },
      rename: (sessionId, title) => updateSession(sessionId, title, 0),
      setPinned(sessionId, pinned) {
        const { changes } = q.setSessionPinned.run({ sessionId, pinned: pinned ? 1 : 0 })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      archive: (sessionId) => updateSession(sessionId, null, 1),
      unarchive(sessionId) {
        const { changes } = q.unarchiveSession.run({ sessionId, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setModel(sessionId, model) {
        const { changes } = q.setSessionModel.run({ sessionId, ...model, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setThinkingLevel(sessionId, thinkingLevel) {
        const { changes } = q.setSessionThinkingLevel.run({ sessionId, thinkingLevel, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      setKind(sessionId, kind) {
        const { changes } = q.setSessionKind.run({ sessionId, kind, at: now() })
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        return toSession(q.sessionById.get(sessionId)!)
      },
      touch: (sessionId) => updateSession(sessionId, null, 0),
    },

    providers: {
      list: () => q.providers.all().map(toProvider),
      get(providerId) {
        const row = q.providerById.get(providerId)
        return row && toProvider(row)
      },
      replaceAll: (configs) => replaceProviders(configs),
    },

    events: {
      append: (events) => append(events),
      readAfter(sessionId, afterSeq, limit) {
        const max = limit === undefined ? -1 : Math.max(0, limit)
        return toPersistedEvents(q.readAfter.all(sessionId, afterSeq, max))
      },
      readTypes(sessionId, types, limit) {
        if (types.length === 0 || (limit !== undefined && limit <= 0)) return []
        const max = limit === undefined ? -1 : limit
        return toPersistedEvents(readTypesStatement(types.length).all(sessionId, ...types, max))
      },
      readTurn: (sessionId, completedSeq) =>
        toPersistedEvents(q.readTurn.all(sessionId, completedSeq, sessionId, completedSeq)),
      maxSeq,
    },

    changes: {
      create: (input) => createChange(input),
      get: getChange,
      list(sessionId) {
        const hunks = new Map<string, HunkRow[]>()
        for (const row of q.hunksBySession.all(sessionId)) {
          const list = hunks.get(row.change_id) ?? []
          list.push(row)
          hunks.set(row.change_id, list)
        }
        return q.changesBySession
          .all(sessionId)
          .map((row) => toFileChange(row, hunks.get(row.change_id) ?? []))
      },
      setStatus: (changeId, status) => setChangeStatus(changeId, status),
      setHunkStatus: (changeId, hunkIndex, status) => setOneHunkStatus(changeId, hunkIndex, status),
    },

    skillPrefs: {
      get(scope, source, name) {
        const row = q.skillPref.get(scope, source, name)
        return row && toSkillPref(row)
      },
      list: (scope) => q.skillPrefsByScope.all(scope).map(toSkillPref),
      set(pref) {
        q.upsertSkillPref.run({
          scope: pref.scope,
          source: pref.source,
          name: pref.name,
          enabled: pref.enabled ? 1 : 0,
          pinned: pref.pinned ? 1 : 0,
        })
        return toSkillPref(q.skillPref.get(pref.scope, pref.source, pref.name)!)
      },
      delete(scope, source, name) {
        q.deleteSkillPref.run(scope, source, name)
      },
    },

    mcpServers: {
      list: () => q.mcpServers.all().map(toMcpServer),
      get(serverId) {
        const row = q.mcpServerById.get(serverId)
        return row && toMcpServer(row)
      },
      create(input) {
        if (q.mcpServerById.get(input.serverId)) {
          throw new StorageError(StorageErrorCode.Conflict, { serverId: input.serverId })
        }
        q.insertMcpServer.run({
          serverId: input.serverId,
          name: input.name,
          kind: input.kind,
          command: input.command ?? null,
          args: JSON.stringify(input.args ?? []),
          cwd: input.cwd ?? null,
          url: input.url ?? null,
          auth: input.auth ?? 'none',
          headerName: input.headerName ?? null,
          credentialRef: input.credentialRef ?? null,
          env: JSON.stringify(input.env ?? []),
          enabled: input.enabled === false ? 0 : 1,
          at: now(),
        })
        return toMcpServer(q.mcpServerById.get(input.serverId)!)
      },
      update(serverId, patch) {
        const current = q.mcpServerById.get(serverId)
        if (!current) throw new StorageError(StorageErrorCode.NotFound, { serverId })
        const next = toMcpServer(current)
        q.updateMcpServer.run({
          serverId,
          name: patch.name ?? next.name,
          kind: patch.kind ?? next.kind,
          command: patch.command === undefined ? (next.command ?? null) : patch.command,
          args: JSON.stringify(patch.args ?? next.args),
          cwd: patch.cwd === undefined ? (next.cwd ?? null) : patch.cwd,
          url: patch.url === undefined ? (next.url ?? null) : patch.url,
          auth: patch.auth ?? next.auth,
          headerName: patch.headerName === undefined ? (next.headerName ?? null) : patch.headerName,
          credentialRef:
            patch.credentialRef === undefined ? (next.credentialRef ?? null) : patch.credentialRef,
          env: JSON.stringify(patch.env ?? next.env),
          enabled: (patch.enabled ?? next.enabled) ? 1 : 0,
          at: now(),
        })
        return toMcpServer(q.mcpServerById.get(serverId)!)
      },
      remove(serverId) {
        const { changes } = q.deleteMcpServer.run(serverId)
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { serverId })
        q.deleteMcpToolPrefs.run(serverId)
      },
    },

    mcpToolPrefs: {
      get(serverId, name) {
        const row = q.mcpToolPref.get(serverId, name)
        return row && toMcpToolPref(row)
      },
      list: (serverId) => q.mcpToolPrefs.all(serverId).map(toMcpToolPref),
      set(pref) {
        if (!q.mcpServerById.get(pref.serverId)) {
          throw new StorageError(StorageErrorCode.NotFound, { serverId: pref.serverId })
        }
        q.upsertMcpToolPref.run(pref)
        return toMcpToolPref(q.mcpToolPref.get(pref.serverId, pref.name)!)
      },
      deleteForServer(serverId) {
        q.deleteMcpToolPrefs.run(serverId)
      },
    },

    agents: {
      list: () => q.agents.all().map(toAgent),
      get(agentId) {
        const row = q.agentById.get(agentId)
        return row && toAgent(row)
      },
      create(input) {
        if (q.agentById.get(input.agentId)) {
          throw new StorageError(StorageErrorCode.Conflict, { agentId: input.agentId })
        }
        q.insertAgent.run({
          agentId: input.agentId,
          source: input.source,
          draft: input.draft === undefined ? null : JSON.stringify(input.draft),
          at: now(),
        })
        return toAgent(q.agentById.get(input.agentId)!)
      },
      saveDraft(agentId, draft) {
        if (!q.agentById.get(agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
        q.setAgentDraft.run({ agentId, draft: JSON.stringify(draft), at: now() })
        return toAgent(q.agentById.get(agentId)!)
      },
      clearDraft(agentId) {
        if (!q.agentById.get(agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
        q.setAgentDraft.run({ agentId, draft: null, at: now() })
        return toAgent(q.agentById.get(agentId)!)
      },
      setArchived(agentId, archived) {
        if (!q.agentById.get(agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
        q.setAgentArchived.run({ agentId, archived: archived ? 1 : 0, at: now() })
        return toAgent(q.agentById.get(agentId)!)
      },
      remove(agentId) {
        q.deleteAgentVersions.run(agentId)
        if (q.deleteAgent.run(agentId).changes === 0) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
      },
      versions: (agentId) => q.agentVersions.all(agentId).map(toAgentVersion),
      version(agentId, version) {
        const row = q.agentVersion.get(agentId, version)
        return row && toAgentVersion(row)
      },
      addVersion(input) {
        if (!q.agentById.get(input.agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId: input.agentId })
        }
        if (q.agentVersion.get(input.agentId, input.version)) {
          throw new StorageError(StorageErrorCode.Conflict, {
            agentId: input.agentId,
            version: input.version,
          })
        }
        q.insertAgentVersion.run({
          agentId: input.agentId,
          version: input.version,
          definition: JSON.stringify(input.definition),
          at: now(),
        })
        return toAgentVersion(q.agentVersion.get(input.agentId, input.version)!)
      },
    },

    teams: {
      list: () => q.teams.all().map(toAgentTeam),
      get(teamId) {
        const row = q.teamById.get(teamId)
        return row && toAgentTeam(row)
      },
      create(input) {
        if (q.teamById.get(input.teamId)) {
          throw new StorageError(StorageErrorCode.Conflict, { teamId: input.teamId })
        }
        q.insertTeam.run({
          teamId: input.teamId,
          draft: input.draft === undefined ? null : JSON.stringify(input.draft),
          at: now(),
        })
        return toAgentTeam(q.teamById.get(input.teamId)!)
      },
      saveDraft(teamId, draft) {
        if (!q.teamById.get(teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
        q.setTeamDraft.run({ teamId, draft: JSON.stringify(draft), at: now() })
        return toAgentTeam(q.teamById.get(teamId)!)
      },
      clearDraft(teamId) {
        if (!q.teamById.get(teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
        q.setTeamDraft.run({ teamId, draft: null, at: now() })
        return toAgentTeam(q.teamById.get(teamId)!)
      },
      setArchived(teamId, archived) {
        if (!q.teamById.get(teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
        q.setTeamArchived.run({ teamId, archived: archived ? 1 : 0, at: now() })
        return toAgentTeam(q.teamById.get(teamId)!)
      },
      remove(teamId) {
        q.deleteTeamVersions.run(teamId)
        if (q.deleteTeam.run(teamId).changes === 0) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
      },
      versions: (teamId) => q.teamVersions.all(teamId).map(toAgentTeamVersion),
      version(teamId, version) {
        const row = q.teamVersion.get(teamId, version)
        return row && toAgentTeamVersion(row)
      },
      addVersion(input) {
        if (!q.teamById.get(input.teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId: input.teamId })
        }
        if (q.teamVersion.get(input.teamId, input.version)) {
          throw new StorageError(StorageErrorCode.Conflict, {
            teamId: input.teamId,
            version: input.version,
          })
        }
        q.insertTeamVersion.run({
          teamId: input.teamId,
          version: input.version,
          definition: JSON.stringify(input.definition),
          at: now(),
        })
        return toAgentTeamVersion(q.teamVersion.get(input.teamId, input.version)!)
      },
    },

    permissionRules: {
      add: (input) => addRule(input),
      get(ruleId) {
        const row = q.ruleById.get(ruleId)
        return row && toPermissionRule(row)
      },
      list: (listOptions = {}) =>
        q.rules
          .all({
            projectId: listOptions.projectId ?? null,
            sessionId: listOptions.sessionId ?? null,
          })
          .map(toPermissionRule),
      delete(ruleId) {
        const { changes } = q.deleteRule.run(ruleId)
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { ruleId })
      },
    },

    memories: {
      propose: (input) => proposeMemory(input),
      create: (input) => createMemory(input),
      get(memoryId) {
        const row = q.memoryById.get(memoryId)
        return row && toMemoryEntry(row)
      },
      list: (listOptions = {}) =>
        q.memories
          .all({
            projectId: listOptions.projectId ?? null,
            sessionId: listOptions.sessionId ?? null,
            status: listOptions.status ?? null,
          })
          .map(toMemoryEntry),
      search: (searchOptions) => searchMemories(searchOptions),
      touchUsage: (memoryIds, at) => touchMemoryUsage(memoryIds, at),
      listAll: (allOptions = {}) =>
        q.allMemories
          .all({
            scope: allOptions.scope ?? null,
            status: allOptions.status ?? null,
          })
          .map(toMemoryEntry),
      confirm(memoryId) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        if (row.status === 'active') return toMemoryEntry(row)
        q.setMemoryStatus.run('active', now(), memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      update(memoryId, content) {
        if (!q.memoryById.get(memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        }
        checkMemoryContent(content)
        q.setMemoryContent.run(content, now(), memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      pin(memoryId, pinned) {
        if (!q.memoryById.get(memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        }
        q.setMemoryPinned.run(pinned ? 1 : 0, memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      setImportance(memoryId, importance) {
        if (!q.memoryById.get(memoryId)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        }
        checkMemoryImportance(importance)
        q.setMemoryImportance.run(importance, memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      supersede(memoryId, supersededBy) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        if (!q.memoryById.get(supersededBy)) {
          throw new StorageError(StorageErrorCode.NotFound, { memoryId: supersededBy })
        }
        if (row.superseded_by !== null) return toMemoryEntry(row)
        q.setMemorySuperseded.run(supersededBy, memoryId)
        return toMemoryEntry(q.memoryById.get(memoryId)!)
      },
      delete(memoryId) {
        const row = q.memoryById.get(memoryId)
        if (!row) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
        q.deleteMemory.run(memoryId)
        return toMemoryEntry(row)
      },
    },

    runSnapshots: {
      add: (input) => addRunSnapshot(input),
      list: (runId, limit = 20) => q.runSnapshotsByRun.all(runId, limit).map(toRunSnapshot),
    },

    changeSets: {
      create: (input) => createChangeSet(input),
      get: (changeSetId) => {
        const row = q.changeSetById.get(changeSetId)
        return row && toChangeSet(row)
      },
      listBySession: (sessionId) => q.changeSetsBySession.all(sessionId).map(toChangeSet),
      setStatus(changeSetId, status) {
        requireChangeSet(changeSetId)
        q.setChangeSetStatus.run({ changeSetId, status, at: now() })
        return toChangeSet(q.changeSetById.get(changeSetId)!)
      },
      setCheckpointCommit(changeSetId, commit) {
        requireChangeSet(changeSetId)
        q.setChangeSetCheckpoint.run({ changeSetId, commit })
        return toChangeSet(q.changeSetById.get(changeSetId)!)
      },
      addFile: (input) => addChangeSetFile(input),
      listFiles: (changeSetId) => q.changeSetFiles.all(changeSetId).map(toChangeSetFile),
      setFileStatus(changeSetId, path, status) {
        requireChangeSet(changeSetId)
        if (!q.changeSetFile.get(changeSetId, path)) {
          throw new StorageError(StorageErrorCode.NotFound, { changeSetId, path })
        }
        q.setChangeSetFileStatus.run({ changeSetId, path, status })
        return toChangeSetFile(q.changeSetFile.get(changeSetId, path)!)
      },
    },

    commands: {
      create(record) {
        if (!db.prepare('SELECT 1 FROM sessions WHERE session_id = ?').get(record.sessionId)) {
          throw new StorageError(StorageErrorCode.NotFound, { sessionId: record.sessionId })
        }
        if (
          db.prepare('SELECT 1 FROM background_commands WHERE command_id = ?').get(record.commandId)
        ) {
          throw new StorageError(StorageErrorCode.Conflict, { commandId: record.commandId })
        }
        db.prepare(
          `INSERT INTO background_commands
          (command_id, session_id, run_id, command, cwd, started_at, ended_at, exit_code, status)
          VALUES (@commandId, @sessionId, @runId, @command, @cwd, @startedAt, @endedAt, @exitCode, @status)`,
        ).run({ ...record, endedAt: record.endedAt ?? null, exitCode: record.exitCode ?? null })
        return record
      },
      get: backgroundCommand,
      list() {
        const ids = db
          .prepare<[], { command_id: string }>(
            'SELECT command_id FROM background_commands ORDER BY started_at DESC, rowid DESC',
          )
          .all()
        return ids.map(({ command_id }) => backgroundCommand(command_id)!)
      },
      finish(commandId, status, exitCode, endedAt) {
        const result = db
          .prepare(
            `UPDATE background_commands SET status = ?, exit_code = ?, ended_at = ?
          WHERE command_id = ?`,
          )
          .run(status, exitCode, endedAt, commandId)
        if (result.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { commandId })
        return backgroundCommand(commandId)!
      },
      saveOutput(commandId, output) {
        const result = db
          .prepare('UPDATE background_commands SET output = ? WHERE command_id = ?')
          .run(JSON.stringify(output), commandId)
        if (result.changes === 0) throw new StorageError(StorageErrorCode.NotFound, { commandId })
      },
      output(commandId) {
        const row = db
          .prepare<[string], { output: string | null }>(
            'SELECT output FROM background_commands WHERE command_id = ?',
          )
          .get(commandId)
        return row?.output ? (JSON.parse(row.output) as BackgroundCommandOutput) : undefined
      },
    },

    autoFix: {
      paused: () => {
        const row = db
          .prepare<[], { paused: number }>('SELECT paused FROM auto_fix_state WHERE id = 1')
          .get()
        return row?.paused === 1
      },
      setPaused(paused) {
        db.prepare(
          `INSERT INTO auto_fix_state (id, paused) VALUES (1, ?)
           ON CONFLICT(id) DO UPDATE SET paused = excluded.paused`,
        ).run(paused ? 1 : 0)
      },
      dismissals: {
        list: () =>
          db
            .prepare<[], { key: string; dismissed_at: number }>(
              'SELECT key, dismissed_at FROM auto_fix_dismissals ORDER BY dismissed_at, key',
            )
            .all()
            .map((row): AutoFixDismissalRecord => ({
              key: row.key,
              dismissedAt: row.dismissed_at,
            })),
        has: (key) =>
          db.prepare('SELECT 1 FROM auto_fix_dismissals WHERE key = ?').get(key) !== undefined,
        add(key) {
          db.prepare(
            `INSERT INTO auto_fix_dismissals (key, dismissed_at) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET dismissed_at = excluded.dismissed_at`,
          ).run(key, now())
        },
        remove(key) {
          db.prepare('DELETE FROM auto_fix_dismissals WHERE key = ?').run(key)
        },
      },
      watches: {
        list: () =>
          db
            .prepare<[], WatchRow>(
              'SELECT * FROM pull_request_watches ORDER BY created_at, watch_id',
            )
            .all()
            .map(toWatch),
        get: watchById,
        findByPullRequest: watchByPullRequest,
        findByBranch: watchByBranch,
        create(input: CreateWatchInput) {
          if (
            watchById(input.watchId) ||
            (input.prNumber !== undefined && watchByPullRequest(input.repo, input.prNumber)) ||
            (input.branch !== undefined && watchByBranch(input.projectPath, input.branch))
          ) {
            throw new StorageError(StorageErrorCode.Conflict, {
              watchId: input.watchId,
              repo: input.repo,
              ...(input.prNumber === undefined ? {} : { prNumber: input.prNumber }),
              ...(input.branch === undefined ? {} : { branch: input.branch }),
            })
          }
          db.prepare(
            `INSERT INTO pull_request_watches
               (watch_id, repo, pr_number, branch, base_branch, verify_command, forge, remote_host,
                project_path, triggers, max_attempts, enabled, attempts, created_at)
             VALUES (@watchId, @repo, @prNumber, @branch, @baseBranch, @verifyCommand, @forge,
                @remoteHost, @projectPath, @triggers, @maxAttempts, 1, 0, @at)`,
          ).run({
            watchId: input.watchId,
            repo: input.repo,
            prNumber: input.prNumber ?? null,
            branch: input.branch ?? null,
            baseBranch: input.baseBranch ?? null,
            verifyCommand: input.verifyCommand ?? null,
            forge: input.forge ?? null,
            remoteHost: input.remoteHost ?? null,
            projectPath: input.projectPath,
            triggers: JSON.stringify(input.triggers),
            maxAttempts: input.maxAttempts,
            at: now(),
          })
          return watchById(input.watchId)!
        },
        update(watchId, patch: UpdateWatchInput) {
          if (!watchById(watchId)) throw new StorageError(StorageErrorCode.NotFound, { watchId })
          const signatureChanged = patch.lastSignature !== undefined
          const verifyCommandChanged = patch.verifyCommand !== undefined
          const postMergeShaChanged = patch.postMergeSha !== undefined
          db.prepare(
            `UPDATE pull_request_watches SET
               pr_number = coalesce(@prNumber, pr_number),
               branch = coalesce(@branch, branch),
               base_branch = coalesce(@baseBranch, base_branch),
               verify_command = CASE WHEN @verifyCommandChanged = 1 THEN @verifyCommand
                 ELSE verify_command END,
               forge = coalesce(@forge, forge),
               remote_host = coalesce(@remoteHost, remote_host),
               enabled = coalesce(@enabled, enabled),
               triggers = coalesce(@triggers, triggers),
               max_attempts = coalesce(@maxAttempts, max_attempts),
               attempts = coalesce(@attempts, attempts),
               last_signature = CASE WHEN @signatureChanged = 1 THEN @lastSignature
                 ELSE last_signature END,
               last_comment_id = coalesce(@lastCommentId, last_comment_id),
               last_evaluated_at = coalesce(@lastEvaluatedAt, last_evaluated_at),
               post_merge_sha = CASE WHEN @postMergeShaChanged = 1 THEN @postMergeSha
                 ELSE post_merge_sha END
             WHERE watch_id = @watchId`,
          ).run({
            watchId,
            prNumber: patch.prNumber ?? null,
            branch: patch.branch ?? null,
            baseBranch: patch.baseBranch ?? null,
            verifyCommandChanged: verifyCommandChanged ? 1 : 0,
            verifyCommand: patch.verifyCommand ?? null,
            forge: patch.forge ?? null,
            remoteHost: patch.remoteHost ?? null,
            enabled: patch.enabled === undefined ? null : patch.enabled ? 1 : 0,
            triggers: patch.triggers === undefined ? null : JSON.stringify(patch.triggers),
            maxAttempts: patch.maxAttempts ?? null,
            attempts: patch.attempts ?? null,
            signatureChanged: signatureChanged ? 1 : 0,
            lastSignature: patch.lastSignature ?? null,
            lastCommentId: patch.lastCommentId ?? null,
            lastEvaluatedAt: patch.lastEvaluatedAt ?? null,
            postMergeShaChanged: postMergeShaChanged ? 1 : 0,
            postMergeSha: patch.postMergeSha ?? null,
          })
          return watchById(watchId)!
        },
        remove(watchId) {
          if (!watchById(watchId)) throw new StorageError(StorageErrorCode.NotFound, { watchId })
          db.transaction(() => {
            db.prepare('DELETE FROM auto_fix_jobs WHERE watch_id = ?').run(watchId)
            db.prepare('DELETE FROM pull_request_watches WHERE watch_id = ?').run(watchId)
          })()
        },
      },

      jobs: {
        create(input: CreateAutoFixJobInput) {
          if (
            !db.prepare('SELECT 1 FROM pull_request_watches WHERE watch_id = ?').get(input.watchId)
          ) {
            throw new StorageError(StorageErrorCode.NotFound, { watchId: input.watchId })
          }
          if (db.prepare('SELECT 1 FROM auto_fix_jobs WHERE job_id = ?').get(input.jobId)) {
            throw new StorageError(StorageErrorCode.Conflict, { jobId: input.jobId })
          }
          db.prepare(
            `INSERT INTO auto_fix_jobs
               (job_id, watch_id, session_id, trigger, signature, status, attempt,
                created_at, updated_at)
             VALUES (@jobId, @watchId, @sessionId, @trigger, @signature, @status, @attempt, @at, @at)`,
          ).run({ ...input, sessionId: input.sessionId ?? null, at: now() })
          return autoFixJobById(input.jobId)!
        },
        update(jobId, patch: UpdateAutoFixJobInput) {
          if (!autoFixJobById(jobId)) throw new StorageError(StorageErrorCode.NotFound, { jobId })
          const detailChanged = patch.detail !== undefined
          db.prepare(
            `UPDATE auto_fix_jobs SET
               status = coalesce(@status, status),
               session_id = coalesce(@sessionId, session_id),
               detail = CASE WHEN @detailChanged = 1 THEN @detail ELSE detail END,
               updated_at = @at
             WHERE job_id = @jobId`,
          ).run({
            jobId,
            status: patch.status ?? null,
            sessionId: patch.sessionId ?? null,
            detailChanged: detailChanged ? 1 : 0,
            detail: patch.detail ?? null,
            at: now(),
          })
          return autoFixJobById(jobId)!
        },
        get: autoFixJobById,
        getBySession(sessionId) {
          const row = db
            .prepare<[string], AutoFixJobRow>(
              'SELECT * FROM auto_fix_jobs WHERE session_id = ? ORDER BY created_at DESC LIMIT 1',
            )
            .get(sessionId)
          return row && toAutoFixJob(row)
        },
        list(options = {}) {
          return db
            .prepare<{ watchId: string | null; limit: number }, AutoFixJobRow>(
              `SELECT * FROM auto_fix_jobs
               WHERE (@watchId IS NULL OR watch_id = @watchId)
               ORDER BY created_at DESC, job_id DESC
               LIMIT @limit`,
            )
            .all({ watchId: options.watchId ?? null, limit: options.limit ?? 100 })
            .map(toAutoFixJob)
        },
        activeForWatch(watchId) {
          const row = db
            .prepare<[string], AutoFixJobRow>(
              `SELECT * FROM auto_fix_jobs
               WHERE watch_id = ? AND status IN ('queued', 'running')
               ORDER BY created_at DESC LIMIT 1`,
            )
            .get(watchId)
          return row && toAutoFixJob(row)
        },
        interruptActive() {
          const result = db
            .prepare(
              `UPDATE auto_fix_jobs SET status = 'failed', detail = 'interrupted',
                 updated_at = ?
               WHERE status IN ('queued', 'running')`,
            )
            .run(now())
          return result.changes
        },
      },
    },

    scheduledTasks: {
      list: () =>
        db
          .prepare<[], ScheduledTaskRow>(
            'SELECT * FROM scheduled_tasks ORDER BY created_at DESC, task_id DESC',
          )
          .all()
          .map(toScheduledTask),
      get: scheduledTaskById,
      nextDue() {
        const row = db
          .prepare<[], ScheduledTaskRow>(
            `SELECT * FROM scheduled_tasks
             WHERE enabled = 1 AND next_run_at IS NOT NULL
             ORDER BY next_run_at ASC, task_id ASC
             LIMIT 1`,
          )
          .get()
        return row && toScheduledTask(row)
      },
      create(input: CreateScheduledTaskInput) {
        if (scheduledTaskById(input.taskId)) {
          throw new StorageError(StorageErrorCode.Conflict, { taskId: input.taskId })
        }
        const at = now()
        db.prepare(
          `INSERT INTO scheduled_tasks
             (task_id, title, project_path, prompt, agent_id, agent_version,
              model_provider_id, model_id, permission_mode, schedule_kind, schedule_expr,
              enabled, next_run_at, run_count, created_at, updated_at)
           VALUES (@taskId, @title, @projectPath, @prompt, @agentId, @agentVersion,
              @modelProviderId, @modelId, @permissionMode, @scheduleKind, @scheduleExpr,
              @enabled, @nextRunAt, 0, @at, @at)`,
        ).run({
          taskId: input.taskId,
          title: input.title,
          projectPath: input.projectPath,
          prompt: input.prompt,
          agentId: input.agent?.id ?? null,
          agentVersion: input.agent?.version ?? null,
          modelProviderId: input.model?.providerId ?? null,
          modelId: input.model?.modelId ?? null,
          permissionMode: input.permissionMode,
          scheduleKind: input.spec.kind,
          scheduleExpr: input.spec.kind === 'cron' ? input.spec.expression : String(input.spec.at),
          enabled: input.enabled ? 1 : 0,
          nextRunAt: input.nextRunAt ?? null,
          at,
        })
        return scheduledTaskById(input.taskId)!
      },
      update(taskId: string, patch: UpdateScheduledTaskInput) {
        if (!scheduledTaskById(taskId)) {
          throw new StorageError(StorageErrorCode.NotFound, { taskId })
        }
        const agentChanged = patch.agent !== undefined
        const modelChanged = patch.model !== undefined
        const specChanged = patch.spec !== undefined
        const nextRunAtChanged = patch.nextRunAt !== undefined
        db.prepare(
          `UPDATE scheduled_tasks SET
             title = coalesce(@title, title),
             project_path = coalesce(@projectPath, project_path),
             prompt = coalesce(@prompt, prompt),
             agent_id = CASE WHEN @agentChanged = 1 THEN @agentId ELSE agent_id END,
             agent_version = CASE WHEN @agentChanged = 1 THEN @agentVersion
               ELSE agent_version END,
             model_provider_id = CASE WHEN @modelChanged = 1 THEN @modelProviderId
               ELSE model_provider_id END,
             model_id = CASE WHEN @modelChanged = 1 THEN @modelId ELSE model_id END,
             permission_mode = coalesce(@permissionMode, permission_mode),
             schedule_kind = CASE WHEN @specChanged = 1 THEN @scheduleKind
               ELSE schedule_kind END,
             schedule_expr = CASE WHEN @specChanged = 1 THEN @scheduleExpr
               ELSE schedule_expr END,
             enabled = coalesce(@enabled, enabled),
             next_run_at = CASE WHEN @nextRunAtChanged = 1 THEN @nextRunAt
               ELSE next_run_at END,
             last_run_at = coalesce(@lastRunAt, last_run_at),
             last_status = coalesce(@lastStatus, last_status),
             last_session_id = coalesce(@lastSessionId, last_session_id),
             run_count = coalesce(@runCount, run_count),
             updated_at = @at
           WHERE task_id = @taskId`,
        ).run({
          taskId,
          title: patch.title ?? null,
          projectPath: patch.projectPath ?? null,
          prompt: patch.prompt ?? null,
          agentChanged: agentChanged ? 1 : 0,
          agentId: patch.agent?.id ?? null,
          agentVersion: patch.agent?.version ?? null,
          modelChanged: modelChanged ? 1 : 0,
          modelProviderId: patch.model?.providerId ?? null,
          modelId: patch.model?.modelId ?? null,
          permissionMode: patch.permissionMode ?? null,
          specChanged: specChanged ? 1 : 0,
          scheduleKind: patch.spec?.kind ?? null,
          scheduleExpr:
            patch.spec === undefined
              ? null
              : patch.spec.kind === 'cron'
                ? patch.spec.expression
                : String(patch.spec.at),
          enabled: patch.enabled === undefined ? null : patch.enabled ? 1 : 0,
          nextRunAtChanged: nextRunAtChanged ? 1 : 0,
          nextRunAt: patch.nextRunAt ?? null,
          lastRunAt: patch.lastRunAt ?? null,
          lastStatus: patch.lastStatus ?? null,
          lastSessionId: patch.lastSessionId ?? null,
          runCount: patch.runCount ?? null,
          at: now(),
        })
        return scheduledTaskById(taskId)!
      },
      remove(taskId: string) {
        if (!scheduledTaskById(taskId)) {
          throw new StorageError(StorageErrorCode.NotFound, { taskId })
        }
        db.transaction(() => {
          db.prepare('DELETE FROM scheduled_task_runs WHERE task_id = ?').run(taskId)
          db.prepare('DELETE FROM scheduled_tasks WHERE task_id = ?').run(taskId)
        })()
      },
      runs: {
        create(input: CreateScheduledTaskRunInput) {
          if (!scheduledTaskById(input.taskId)) {
            throw new StorageError(StorageErrorCode.NotFound, { taskId: input.taskId })
          }
          if (scheduledTaskRunById(input.runId)) {
            throw new StorageError(StorageErrorCode.Conflict, { runId: input.runId })
          }
          db.prepare(
            `INSERT INTO scheduled_task_runs
               (run_id, task_id, scheduled_for, session_id, status, detail, started_at, finished_at)
             VALUES (@runId, @taskId, @scheduledFor, @sessionId, @status, @detail, @startedAt,
               @finishedAt)`,
          ).run({
            runId: input.runId,
            taskId: input.taskId,
            scheduledFor: input.scheduledFor,
            sessionId: input.sessionId ?? null,
            status: input.status,
            detail: input.detail ?? null,
            startedAt: now(),
            finishedAt: input.finishedAt ?? null,
          })
          return scheduledTaskRunById(input.runId)!
        },
        update(runId: string, patch: UpdateScheduledTaskRunInput) {
          if (!scheduledTaskRunById(runId)) {
            throw new StorageError(StorageErrorCode.NotFound, { runId })
          }
          const detailChanged = patch.detail !== undefined
          db.prepare(
            `UPDATE scheduled_task_runs SET
               status = coalesce(@status, status),
               session_id = coalesce(@sessionId, session_id),
               detail = CASE WHEN @detailChanged = 1 THEN @detail ELSE detail END,
               finished_at = coalesce(@finishedAt, finished_at)
             WHERE run_id = @runId`,
          ).run({
            runId,
            status: patch.status ?? null,
            sessionId: patch.sessionId ?? null,
            detailChanged: detailChanged ? 1 : 0,
            detail: patch.detail ?? null,
            finishedAt: patch.finishedAt ?? null,
          })
          return scheduledTaskRunById(runId)!
        },
        get: scheduledTaskRunById,
        list(taskId: string, limit = 20) {
          return db
            .prepare<{ taskId: string; limit: number }, ScheduledTaskRunRow>(
              `SELECT * FROM scheduled_task_runs
               WHERE task_id = @taskId
               ORDER BY started_at DESC, run_id DESC
               LIMIT @limit`,
            )
            .all({ taskId, limit: Math.max(0, limit) })
            .map(toScheduledTaskRun)
        },
        activeForTask(taskId: string) {
          const row = db
            .prepare<[string], ScheduledTaskRunRow>(
              `SELECT * FROM scheduled_task_runs
               WHERE task_id = ? AND status = 'running'
               ORDER BY started_at DESC LIMIT 1`,
            )
            .get(taskId)
          return row && toScheduledTaskRun(row)
        },
        countRunning() {
          const row = db
            .prepare<[], { count: number }>(
              "SELECT COUNT(*) AS count FROM scheduled_task_runs WHERE status = 'running'",
            )
            .get()
          return row?.count ?? 0
        },
        interruptRunning() {
          const result = db
            .prepare(
              `UPDATE scheduled_task_runs
               SET status = 'error', detail = coalesce(detail, 'interrupted'), finished_at = @at
               WHERE status = 'running'`,
            )
            .run({ at: now() })
          return result.changes
        },
      },
    },

    transaction: <T>(fn: () => T): T => db.transaction(fn)(),

    backup(file) {
      // VACUUM INTO 只接受字面量文件名；转义单引号，避免路径里的引号改变 SQL。
      db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
    },

    close() {
      db.close()
    },
  }
}
