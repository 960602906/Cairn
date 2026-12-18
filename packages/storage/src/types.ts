/**
 * 存储接口（ADR-0006，架构 §14）。业务代码只通过这些接口访问数据，不写 SQL。
 *
 * 接口是同步的：只有主进程写入数据库，所选引擎 better-sqlite3 是同步 API（S4，M0-08），
 * 同步接口让 `transaction` 与 `EventStore.append` 的原子性简单可靠。
 */
import type { RunSnapshotStore } from './run-snapshot-types.js'
import type { SessionViewSnapshotStore } from './session-view-snapshot-types.js'
import type { FileChangeStore } from './file-change-types.js'
import type { ScheduledTaskStore } from './scheduled-task-types.js'
import type { PermissionRuleStore, ProviderStore } from './provider-permission-types.js'
import type {
  ChangeSetFileKind,
  ChangeSetFileStatus,
  ChangeSetStatus,
  MemoryScope,
  MemorySource,
  MemoryProposalKind,
  ModelRef,
  PersistedEvent,
  ReasoningEffort,
  RunState,
  SessionMessageKind,
  SessionMessageStatus,
  SessionTeamBinding,
  SkillSource,
} from '@cairn/protocol'
import type { AgentSource } from '@cairn/protocol'
import type { BackgroundCommand, BackgroundCommandOutput } from '@cairn/protocol'
import type { McpServerStore, McpToolPrefStore } from './mcp-types.js'

export * from './mcp-types.js'

export const StorageErrorCode = {
  /** 记录不存在。 */
  NotFound: 'storage.not_found',
  /** 主键或唯一约束冲突（如重复的 id、项目路径）。 */
  Conflict: 'storage.conflict',
  /** 追加的事件 seq 不大于会话当前最大 seq（重复或倒退）。 */
  SeqConflict: 'storage.seq_conflict',
  /** 事件不能落库（实时增量事件，或所属会话不存在）。 */
  InvalidEvent: 'storage.invalid_event',
  /** 数据库 schema 版本高于应用支持的版本（用户降级了应用），拒绝打开。 */
  SchemaTooNew: 'storage.schema_too_new',
  /** 迁移失败；数据库已恢复到迁移前的状态。 */
  MigrationFailed: 'storage.migration_failed',
  /** 已应用的迁移内容与当前应用不一致（已发布的迁移被改写），拒绝打开（P2-8）。 */
  MigrationMismatch: 'storage.migration_mismatch',
  /** 数据库文件损坏或非有效 SQLite 文件（M12-03）。 */
  DatabaseCorrupt: 'storage.database_corrupt',
  /** 记录的内容不一致，不能保存（如权限规则的范围与归属不符）。 */
  InvalidRecord: 'storage.invalid_record',
} as const
export type StorageErrorCode = (typeof StorageErrorCode)[keyof typeof StorageErrorCode]

export class StorageError extends Error {
  readonly code: StorageErrorCode
  readonly params: Readonly<Record<string, string | number>>

  constructor(
    code: StorageErrorCode,
    params: Record<string, string | number> = {},
    cause?: unknown,
  ) {
    super(`${code} ${JSON.stringify(params)}`, cause === undefined ? undefined : { cause })
    this.name = 'StorageError'
    this.code = code
    this.params = params
  }
}

// ---------- 项目 ----------

export interface ProjectRecord {
  readonly projectId: string
  readonly name: string
  /** 用户项目的绝对路径，唯一。 */
  readonly path: string
  readonly createdAt: number
  /** 每轮开始时是否读取 `AGENTS.md`（M3-02）。新建的项目默认读取。 */
  readonly readAgentsMd: boolean
  /** 是否启用项目内 Skills（M3-02 只保存，M3-07 起生效）。新建的项目默认关闭。 */
  readonly enableProjectSkills: boolean
  /** 置顶时间；未置顶时不出现。 */
  readonly pinnedAt?: number
  /** 归档时间；未归档时不出现。 */
  readonly archivedAt?: number
  /** 从列表移除的时间（M3-02）。还在列表中时不出现。 */
  readonly removedAt?: number
}

export interface UpdateProjectInput {
  readonly name?: string
  readonly readAgentsMd?: boolean
  readonly enableProjectSkills?: boolean
  readonly pinned?: boolean
  readonly archived?: boolean
}

export interface CreateProjectInput {
  readonly projectId: string
  readonly name: string
  readonly path: string
}

export interface ProjectStore {
  /** 路径已存在时报 `storage.conflict`（含已从列表移除的项目）。 */
  create(input: CreateProjectInput): ProjectRecord
  /** 含已从列表移除的项目，会话仍要能找到它。 */
  get(projectId: string): ProjectRecord | undefined
  getByPath(path: string): ProjectRecord | undefined
  /** 按创建时间倒序，不含已从列表移除的。 */
  list(): ProjectRecord[]
  /** 项目不存在或已移除时报 `storage.not_found`。 */
  update(projectId: string, patch: UpdateProjectInput): ProjectRecord
  /** 从列表移除（不删目录、不删会话）。已经移除或不存在时报 `storage.not_found`。 */
  remove(projectId: string): ProjectRecord
  /** 重新放回列表。不存在时报 `storage.not_found`。 */
  restore(projectId: string): ProjectRecord
}

// ---------- 会话 ----------

export type SessionKind = 'normal' | 'trial' | 'auto-fix' | 'scheduled'

export interface SessionRecord {
  readonly sessionId: string
  readonly projectId: string
  readonly projectPath: string
  /** agent 实际工作的目录；第一版与 projectPath 相同（架构 §14.3）。 */
  readonly workspacePath: string
  readonly title: string
  readonly archived: boolean
  /** 置顶：在列表里排到同组最前（桌面手感）。 */
  readonly pinned: boolean
  /** 普通会话、遗留试运行、历史自动修复或定时任务会话。 */
  readonly kind: SessionKind
  /** 遗留试运行引用的 Agent；普通会话没有。 */
  readonly trialAgentId?: string
  /** 遗留试运行使用的草稿内容哈希；普通会话没有。 */
  readonly trialDraftHash?: string
  /** 遗留团队试运行引用的模板（M7-09）；普通会话没有。 */
  readonly trialTeamId?: string
  /** 遗留团队试运行草稿哈希（M7-09）。 */
  readonly trialTeamDraftHash?: string
  /** 会话使用的模型（M1-04a）；之前创建的会话没有。 */
  readonly model?: ModelRef
  /** 本会话的思考强度覆盖（下一轮生效）；没有时用模型配置里的默认值。 */
  readonly thinkingLevel?: ReasoningEffort
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateSessionInput {
  readonly sessionId: string
  readonly projectId: string
  readonly workspacePath: string
  readonly title: string
  /** 省略时为普通会话。 */
  readonly kind?: SessionKind
  readonly trialAgentId?: string
  readonly trialDraftHash?: string
  readonly trialTeamId?: string
  readonly trialTeamDraftHash?: string
  readonly model?: ModelRef
}

export interface ListSessionsOptions {
  readonly projectId?: string
  readonly includeArchived?: boolean
  /** 默认排除遗留试运行会话；仅兼容读取旧数据时显式包含。 */
  readonly includeTrial?: boolean
  /** 默认排除历史自动修复会话；仅兼容读取旧数据时显式包含。 */
  readonly includeAutoFix?: boolean
}

/** 全文搜索命中：会话 id 与命中附近的正文片段。 */
export interface SessionSearchHit {
  readonly sessionId: string
  readonly snippet: string
}

export interface SessionSearchOptions {
  /** 最多返回多少个会话，默认 100。 */
  readonly limit?: number
  /** 是否包含已归档的会话，默认否。 */
  readonly includeArchived?: boolean
}

export interface SessionStore {
  /** 项目不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。 */
  create(input: CreateSessionInput): SessionRecord
  get(sessionId: string): SessionRecord | undefined
  /** 按 `updatedAt` 倒序；默认不含已归档与试运行会话。 */
  list(options?: ListSessionsOptions): SessionRecord[]
  /**
   * 在用户与助手的消息正文里搜索（不区分大小写，多个词都要出现），每个会话最多一条结果。
   * 顺序与 `list()` 一致（置顶优先、最近更新在前）。
   */
  searchText(query: string, options?: SessionSearchOptions): SessionSearchHit[]
  /** 删除会话及其事件、改动、快照与权限规则；不存在时报 `storage.not_found`。 */
  remove(sessionId: string): void
  rename(sessionId: string, title: string): SessionRecord
  /** 置顶 / 取消置顶；不改变 `updatedAt`，避免置顶本身把会话当成“刚用过”。 */
  setPinned(sessionId: string, pinned: boolean): SessionRecord
  archive(sessionId: string): SessionRecord
  /** 取消归档：会话重新出现在默认列表里。不存在时报 `storage.not_found`。 */
  unarchive(sessionId: string): SessionRecord
  /** 更换会话使用的模型（M2-04），下一轮生效。 */
  setModel(sessionId: string, model: ModelRef): SessionRecord
  /** 设定会话的思考强度，下一轮生效。不存在时报 `storage.not_found`。 */
  setThinkingLevel(sessionId: string, thinkingLevel: ReasoningEffort): SessionRecord
  /** 设定会话类型（定时任务会话转为普通会话）。不存在时报 `storage.not_found`。 */
  setKind(sessionId: string, kind: SessionKind): SessionRecord
  /** 更新 `updatedAt`（有新事件时由主进程调用）。 */
  touch(sessionId: string): SessionRecord
}

// ---------- 跨会话消息（ADR-0067） ----------

export interface SessionMessageRecord {
  readonly messageId: string
  readonly fromSessionId: string
  readonly toSessionId: string
  readonly replyToMessageId?: string
  readonly kind: SessionMessageKind
  readonly title?: string
  readonly content: string
  readonly status: SessionMessageStatus
  readonly createdAt: number
  readonly readAt?: number
}

export interface CreateSessionMessageInput {
  readonly messageId: string
  readonly fromSessionId: string
  readonly toSessionId: string
  readonly replyToMessageId?: string
  readonly kind: SessionMessageKind
  readonly title?: string
  readonly content: string
}

export interface ListSessionMessagesOptions {
  readonly status?: SessionMessageStatus
  readonly limit?: number
}

export interface SessionMessageStore {
  /** 发送方或接收方不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。 */
  create(input: CreateSessionMessageInput): SessionMessageRecord
  get(messageId: string): SessionMessageRecord | undefined
  /** 接收方会话的收件箱，按创建顺序（最早在前）。 */
  listInbox(sessionId: string, options?: ListSessionMessagesOptions): SessionMessageRecord[]
  /** 发送方会话的发件记录，按创建时间倒序（最近在前）。 */
  listSent(sessionId: string, options?: ListSessionMessagesOptions): SessionMessageRecord[]
  /** 标记为已读；已经已读时原样返回。不存在时报 `storage.not_found`。 */
  markRead(messageId: string): SessionMessageRecord
}

// ---------- 模型提供方与权限规则 ----------

export type {
  AddPermissionRuleInput,
  ListPermissionRulesOptions,
  PermissionRuleRecord,
  PermissionRuleStore,
  ProviderStore,
} from './provider-permission-types.js'

// ---------- 记忆（M7-01，ADR-0019） ----------

export type MemoryStatus = 'proposed' | 'active'

/**
 * 一条记忆条目。范围与归属一一对应：`session` 有 `session_id`，`project` 有 `project_id`，
 * `global` 两者都没有。`proposed` 条目要等用户确认后才变 `active`，不进入模型请求（M7-02）。
 *
 * M10-01：`importance`（0～1）、`pinned`、`useCount`、`lastUsedAt` 参与注入排序；
 * `supersededBy` 指向取代它的新条目，被取代的条目不再进入查询与注入；`source` 记录来源。
 */
export interface MemoryEntryRecord {
  readonly memoryId: string
  readonly scope: MemoryScope
  readonly sessionId?: string
  readonly projectId?: string
  readonly content: string
  readonly status: MemoryStatus
  /** 提议或写入这条记忆的运行与 Agent；由调用方给出，M7-03 起使用。 */
  readonly sourceRunId?: string
  readonly sourceAgentId?: string
  /** 重要性 0～1，默认 0.5（M10-01）。 */
  readonly importance: number
  /** 钉选条目在裁剪与衰减时优先保留（M10-01）。 */
  readonly pinned: boolean
  /** 进入上下文或 `recall` 命中的次数（M10-01；M10-03 起累计）。 */
  readonly useCount: number
  /** 最近一次进入上下文的时间；从未使用时不出现。 */
  readonly lastUsedAt?: number
  /** 取代这条记忆的新条目 id；有值时不再查询与注入。 */
  readonly supersededBy?: string
  readonly correctsMemoryId?: string
  readonly proposalKind?: MemoryProposalKind
  /** 来源：`remember` / `extract` / `user` / `compaction_extract`（M10-01）。 */
  readonly source: MemorySource
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ProposeMemoryInput {
  readonly memoryId: string
  readonly scope: MemoryScope
  /** 必填且不能为空。 */
  readonly content: string
  /** `session` 范围必填，其他范围不能给出。 */
  readonly sessionId?: string
  /** `project` 范围必填，其他范围不能给出。 */
  readonly projectId?: string
  readonly sourceRunId?: string
  readonly sourceAgentId?: string
  /** 0～1；省略时为默认值 0.5。 */
  readonly importance?: number
  /** 省略时为 `remember`。 */
  readonly source?: MemorySource
  readonly correctsMemoryId?: string
  readonly proposalKind?: MemoryProposalKind
}

export interface MemoryRejectionKey {
  readonly scope: MemoryScope
  readonly sessionId?: string
  readonly projectId?: string
  readonly contentHash: string
}

/** 用户直接创建（M10-01）：直接生效（`active`），来源默认 `user`。 */
export interface CreateMemoryInput {
  readonly memoryId: string
  readonly scope: MemoryScope
  /** 必填且不能为空。 */
  readonly content: string
  readonly sessionId?: string
  readonly projectId?: string
  /** 0～1；省略时为默认值 0.5。 */
  readonly importance?: number
  /** 省略时为 `user`。 */
  readonly source?: MemorySource
}

/** 管理界面用的筛选（M7-04）：跨项目列出全部条目，不做范围隔离。被取代的条目不出现。 */
export interface ListAllMemoryOptions {
  readonly scope?: MemoryScope
  readonly status?: MemoryStatus
}

export interface ListMemoryOptions {
  /** 同时列出这个项目的记忆。 */
  readonly projectId?: string
  /** 同时列出这个会话的记忆。 */
  readonly sessionId?: string
  /** 只列出这个状态；省略时列出全部。 */
  readonly status?: MemoryStatus
}

/**
 * 记忆检索（M10-03）：按当前用户消息查相关的 `active` 条目。查询层同样带范围隔离：
 * 给出哪个项目/会话就只能读到哪一份记忆；`scopes` 再按 Agent 声明收窄。
 */
export interface SearchMemoryOptions {
  /** 用户消息或 `recall` 工具的查询；空白查询返回空数组。 */
  readonly query: string
  readonly sessionId?: string
  readonly projectId?: string
  /** 只查这些范围；省略时按归属查会话、项目与全局。 */
  readonly scopes?: readonly MemoryScope[]
  /** 最多返回多少条，默认 5，上限 50。 */
  readonly limit?: number
}

/**
 * 记忆存储。查询按范围隔离：给出哪个项目/会话就只能读到哪一份记忆，跨项目的条目在查询层就不可达。
 * 被取代（`supersededBy` 有值）的条目不进入 `list` / `listAll`，也不会被注入。
 * 删除是硬删除；调用方负责写 `memory.deleted` 事件（M7-03）。
 */
export interface MemoryVectorRecord {
  readonly memoryId: string
  readonly model: string
  readonly dims: number
  readonly vector: readonly number[]
  readonly updatedAt: number
}

export interface MemoryStore {
  /**
   * 写入一条 `proposed` 条目。范围与归属不符、或内容为空时报 `storage.invalid_record`；
   * 项目或会话不存在时报 `storage.not_found`；id 重复时报 `storage.conflict`。
   */
  propose(input: ProposeMemoryInput): MemoryEntryRecord
  /**
   * 用户直接创建一条 `active` 条目（M10-01）。校验与 `propose` 相同；来源默认 `user`。
   */
  create(input: CreateMemoryInput): MemoryEntryRecord
  get(memoryId: string): MemoryEntryRecord | undefined
  /** 全局，加上给出的项目与会话的条目；不含被取代的条目。按会话、项目、全局排列，同一范围内按创建顺序。 */
  list(options?: ListMemoryOptions): MemoryEntryRecord[]
  /**
   * 按查询检索相关的 `active` 条目（M10-03）：SQLite 走 FTS5 trigram，短查询与内存实现走子串匹配；
   * 多词查询为「任一词项命中」再按相关度排序，不要求每个词都出现在正文里；
   * 只返回当前会话/项目与全局的条目，`proposed` 与被取代的条目不参与。结果按相关度、钉选与重要性排序。
   */
  search(options: SearchMemoryOptions): MemoryEntryRecord[]
  /**
   * 记录这些条目被注入或 `recall` 命中（M10-03）：`useCount` 加一，`lastUsedAt` 设为 `at`。
   * 不存在的 id 忽略；不改变 `updatedAt`。
   */
  touchUsage(memoryIds: readonly string[], at: number): void
  /**
   * 列出全部条目（M7-04 管理界面）：不按项目或会话隔离，可按范围与状态筛选；不含被取代的条目。
   * 只给用户的管理界面使用；Agent 读取一律走 `list`。
   */
  listAll(options?: ListAllMemoryOptions): MemoryEntryRecord[]
  /** `proposed` → `active`；已经是 `active` 时原样返回。不存在时报 `storage.not_found`。 */
  confirm(memoryId: string): MemoryEntryRecord
  /** 编辑内容并更新 `updatedAt`。内容为空时报 `storage.invalid_record`，不存在时报 `storage.not_found`。 */
  update(memoryId: string, content: string): MemoryEntryRecord
  /** 钉选或取消钉选（M10-01）；不存在时报 `storage.not_found`。不改变 `updatedAt`。 */
  pin(memoryId: string, pinned: boolean): MemoryEntryRecord
  /**
   * 调整重要性（M10-04 衰减）：必须在 0～1 之间，不存在时报 `storage.not_found`。
   * 不改变 `updatedAt`，避免衰减把条目伪装成“最近更新”。
   */
  setImportance(memoryId: string, importance: number): MemoryEntryRecord
  /**
   * 把旧条目标记为被新条目取代（M10-01）：旧条 `supersededBy` 指向新条，之后不再查询与注入。
   * 旧条或新条不存在时报 `storage.not_found`；已取代的条目再次取代时原样返回。
   */
  supersede(memoryId: string, supersededBy: string): MemoryEntryRecord
  /**
   * 撤销「被新条目取代」标记：凡 `supersededBy` 指向给定 id 的条目恢复为未取代。
   * 用于用户拒绝更正提议时，把已立即下线的旧进度说明恢复为可注入（M11 陈旧进度）。
   */
  clearSupersessionBy(supersededByMemoryId: string): void
  /** 硬删除并返回被删除的条目。不存在时报 `storage.not_found`。 */
  delete(memoryId: string): MemoryEntryRecord
  /** 用户拒绝提议后记录正文指纹，避免自动提取再次提议相同内容。 */
  recordRejection(key: MemoryRejectionKey, at: number): void
  isRejected(key: MemoryRejectionKey): boolean
  /** 本地记忆嵌入向量存储（ADR-0062 §3）。 */
  getVector(memoryId: string): MemoryVectorRecord | undefined
  upsertVector(record: Omit<MemoryVectorRecord, 'updatedAt'>): MemoryVectorRecord
  deleteVector(memoryId: string): void
  countVectors(model: string): { readonly indexed: number; readonly total: number }
  listUnindexedMemoryIds(model: string, limit?: number): readonly string[]
}

// ---------- 事件 ----------

/** 会话列表头需要的轻量事件字段；用 SQL json_extract 读取，避免解析完整 payload。 */
export interface SessionListHeadEvent {
  readonly sessionId: string
  readonly seq: number
  readonly type: string
  readonly runId: string
  readonly parentRunId?: string
  readonly team?: SessionTeamBinding
  readonly to?: RunState
}

export interface EventStore {
  /**
   * 在一个事务中追加事件，全部成功或全部不写入。
   * 每个会话的 seq 必须严格递增（大于当前 `maxSeq`），允许有空缺：实时增量事件与持久化事件
   * 共用同一个 seq 计数器（M0-06c 约定），增量不落库，因此留下空缺。实时增量事件不能落库。
   */
  append(events: readonly PersistedEvent[]): void
  /** 返回 `afterSeq` 之后的事件，按 seq 升序；`limit` 限制条数。 */
  readAfter(sessionId: string, afterSeq: number, limit?: number): PersistedEvent[]
  /**
   * 返回该会话中类型在 `types` 里的事件，按 seq 升序；`limit` 限制条数。
   * 供列表状态、团队绑定等只需要少数事件类型的轻量场景使用，避免重放全部历史（P1-4）。
   */
  readTypes(sessionId: string, types: readonly string[], limit?: number): PersistedEvent[]
  /**
   * 批量版 `readTypes`：一次查询多个会话的指定类型事件，返回按 session_id、seq 升序的结果。
   * 可选实现；列表等批量场景用它消除 N+1 查询，不支持时调用方回退逐会话读取。
   */
  readTypesForSessions?(sessionIds: readonly string[], types: readonly string[]): PersistedEvent[]
  /** 批量读取会话列表头需要的事件字段（不解析完整 payload）。 */
  readSessionListHeads?(
    sessionIds: readonly string[],
    types: readonly string[],
  ): SessionListHeadEvent[]
  /**
   * 读取以 `completedSeq` 结束的一轮：从上一个根轮次终止事件（completed/failed/aborted）之后
   * 到该 seq，含这一轮的用户消息、工具调用与子运行事件。供后台服务增量处理最近一轮（M3-01/M3-04/M10-02）。
   */
  readTurn(sessionId: string, completedSeq: number): PersistedEvent[]
  /** 会话没有事件时为 0。 */
  maxSeq(sessionId: string): number
  /** 数据库中的事件总数（诊断包用）。 */
  count(): number
}

// ---------- 文件改动 ----------

export type {
  CreateFileChangeInput,
  FileChangeRecord,
  FileChangeStore,
  HunkRecord,
} from './file-change-types.js'

// ---------- 技能开关 ----------

/** 一份技能的启用与固定加载（M3-07）。没有记录时按启用、不固定。 */
export interface SkillPref {
  /** `global`，或项目 id。 */
  readonly scope: string
  readonly source: SkillSource
  readonly name: string
  readonly enabled: boolean
  readonly pinned: boolean
}

export interface SkillPrefStore {
  get(scope: string, source: SkillSource, name: string): SkillPref | undefined
  /** 某一范围里的全部记录。 */
  list(scope: string): SkillPref[]
  /** 写入或覆盖。 */
  set(pref: SkillPref): SkillPref
  /** 没有记录时什么也不做。 */
  delete(scope: string, source: SkillSource, name: string): void
}

// ---------- Agent 定义（M3-11） ----------

/**
 * 一条 Agent 记录。`source` 为 `user` / `imported`；内置 Agent 由代码提供，不落库。
 * `draft` 是 `AgentDraft` 的 JSON（未解析，读取方负责 zod 校验）。
 */
export interface AgentRecord {
  readonly agentId: string
  readonly source: AgentSource
  readonly archived: boolean
  readonly draft?: unknown
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateAgentInput {
  readonly agentId: string
  readonly source: AgentSource
  readonly draft?: unknown
}

/** 一个已发布的 Agent 版本。`definition` 是 `AgentDefinition` 的 JSON。 */
export interface AgentVersionRecord {
  readonly agentId: string
  readonly version: number
  readonly definition: unknown
  readonly publishedAt: number
}

export interface AddAgentVersionInput {
  readonly agentId: string
  readonly version: number
  readonly definition: unknown
}

export interface AgentStore {
  get(agentId: string): AgentRecord | undefined
  list(): AgentRecord[]
  /** id 重复时报 `storage.conflict`。 */
  create(input: CreateAgentInput): AgentRecord
  /** 写入或覆盖草稿；不存在时报 `storage.not_found`。 */
  saveDraft(agentId: string, draft: unknown): AgentRecord
  /** 发布后清掉草稿；不存在时报 `storage.not_found`。 */
  clearDraft(agentId: string): AgentRecord
  setArchived(agentId: string, archived: boolean): AgentRecord
  /** 连同已发布版本一起删除；不存在时报 `storage.not_found`。 */
  remove(agentId: string): void
  /** 按版本号升序。 */
  versions(agentId: string): AgentVersionRecord[]
  version(agentId: string, version: number): AgentVersionRecord | undefined
  /** 版本号重复时报 `storage.conflict`。 */
  addVersion(input: AddAgentVersionInput): AgentVersionRecord
}

// ---------- 团队模板（M7-06） ----------

/**
 * 一条团队模板记录。`draft` 是 `TeamDraft` 的 JSON（未解析，读取方负责 zod 校验）。
 * 与 Agent 一样，草稿与已发布版本分开保存。
 */
export interface AgentTeamRecord {
  readonly teamId: string
  readonly archived: boolean
  readonly draft?: unknown
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateAgentTeamInput {
  readonly teamId: string
  readonly draft?: unknown
}

/** 一个已发布的团队模板版本。`definition` 是 `AgentTeam` 的 JSON。 */
export interface AgentTeamVersionRecord {
  readonly teamId: string
  readonly version: number
  readonly definition: unknown
  readonly publishedAt: number
}

export interface AddAgentTeamVersionInput {
  readonly teamId: string
  readonly version: number
  readonly definition: unknown
}

export interface AgentTeamStore {
  get(teamId: string): AgentTeamRecord | undefined
  list(): AgentTeamRecord[]
  /** id 重复时报 `storage.conflict`。 */
  create(input: CreateAgentTeamInput): AgentTeamRecord
  /** 写入或覆盖草稿；不存在时报 `storage.not_found`。 */
  saveDraft(teamId: string, draft: unknown): AgentTeamRecord
  /** 发布后清掉草稿；不存在时报 `storage.not_found`。 */
  clearDraft(teamId: string): AgentTeamRecord
  setArchived(teamId: string, archived: boolean): AgentTeamRecord
  /** 连同已发布版本一起删除；不存在时报 `storage.not_found`。 */
  remove(teamId: string): void
  /** 按版本号升序。 */
  versions(teamId: string): AgentTeamVersionRecord[]
  version(teamId: string, version: number): AgentTeamVersionRecord | undefined
  /** 版本号重复时报 `storage.conflict`。 */
  addVersion(input: AddAgentTeamVersionInput): AgentTeamVersionRecord
}

// ---------- 运行快照（M4-04） ----------

export type {
  AddRunSnapshotInput,
  RunSnapshotRecord,
  RunSnapshotStore,
} from './run-snapshot-types.js'

// ---------- 会话投影快照（ADR-0064） ----------

export type {
  SaveSessionViewSnapshotInput,
  SessionViewSnapshotRecord,
  SessionViewSnapshotStore,
} from './session-view-snapshot-types.js'

// ---------- 改动集（M4-09） ----------

/**
 * 一个改动集（M4-09，ADR-0031）：一次隔离工作区中的委派产生的文件级改动。
 * `baseCommit` 是隔离工作区创建时的基线提交，`gitDir` 是保存该提交的影子仓库，
 * `workspacePath` 是隔离目录；合并到主工作区后 `checkpointCommit` 指向合并前的检查点。
 */
export interface ChangeSetRecord {
  readonly changeSetId: string
  readonly sessionId: string
  /** 产生改动的子运行。 */
  readonly runId: string
  /** 发起委派的运行；事件与界面按它归属。 */
  readonly parentRunId?: string
  readonly baseCommit: string
  /** 基线快照的创建时间；旧数据没有这个字段。 */
  readonly baseCreatedAt?: number
  readonly gitDir: string
  readonly workspacePath: string
  readonly status: ChangeSetStatus
  readonly createdAt: number
  readonly mergedAt?: number
  readonly checkpointCommit?: string
}

export interface CreateChangeSetInput {
  readonly changeSetId: string
  readonly sessionId: string
  readonly runId: string
  readonly parentRunId?: string
  readonly baseCommit: string
  readonly baseCreatedAt?: number
  readonly gitDir: string
  readonly workspacePath: string
}

/**
 * 改动集中的一个文件。`patch` 是文本文件的 unified diff；二进制与超大文件没有。
 * `baseHash` 是基线内容的 blob 哈希（新增文件没有），`contentHash` 是子运行版本的 blob 哈希
 * （删除的文件没有）。哈希指向主进程的 blob 存储。
 */
export interface ChangeSetFileRecord {
  readonly changeSetId: string
  readonly path: string
  readonly status: ChangeSetFileStatus
  readonly kind: ChangeSetFileKind
  readonly added: number
  readonly removed: number
  readonly patch?: string
  readonly binary: boolean
  readonly large: boolean
  readonly baseHash?: string
  readonly contentHash?: string
}

export interface AddChangeSetFileInput {
  readonly changeSetId: string
  readonly path: string
  readonly kind: ChangeSetFileKind
  readonly added: number
  readonly removed: number
  readonly patch?: string
  readonly binary: boolean
  readonly large: boolean
  readonly baseHash?: string
  readonly contentHash?: string
}

export interface ChangeSetStore {
  /** 会话不存在时报 `storage.not_found`，id 重复时报 `storage.conflict`。状态为 `pending`。 */
  create(input: CreateChangeSetInput): ChangeSetRecord
  get(changeSetId: string): ChangeSetRecord | undefined
  /** 会话的改动集，按创建顺序。 */
  listBySession(sessionId: string): ChangeSetRecord[]
  /** 不存在时报 `storage.not_found`。合并时同时记录 `mergedAt`。 */
  setStatus(changeSetId: string, status: ChangeSetStatus): ChangeSetRecord
  /** 记录合并前的检查点；不存在时报 `storage.not_found`。 */
  setCheckpointCommit(changeSetId: string, commit: string): ChangeSetRecord
  /** 改动集不存在、或同一路径重复时报 `storage.conflict`。状态为 `pending`。 */
  addFile(input: AddChangeSetFileInput): ChangeSetFileRecord
  /** 按路径升序。 */
  listFiles(changeSetId: string): ChangeSetFileRecord[]
  /** 改动集或文件不存在时报 `storage.not_found`。 */
  setFileStatus(changeSetId: string, path: string, status: ChangeSetFileStatus): ChangeSetFileRecord
}

// ---------- 定时任务（ADR-0053） ----------

export type {
  CreateScheduledTaskInput,
  CreateScheduledTaskRunInput,
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  ScheduledTaskSpec,
  ScheduledTaskStatus,
  ScheduledTaskStore,
  UpdateScheduledTaskInput,
  UpdateScheduledTaskRunInput,
} from './scheduled-task-types.js'

// ---------- 汇总 ----------

export interface BackgroundCommandStore {
  create(record: BackgroundCommand): BackgroundCommand
  get(commandId: string): BackgroundCommand | undefined
  list(): BackgroundCommand[]
  finish(
    commandId: string,
    status: BackgroundCommand['status'],
    exitCode: number | null,
    endedAt: number,
  ): BackgroundCommand
  saveOutput(commandId: string, output: BackgroundCommandOutput): void
  output(commandId: string): BackgroundCommandOutput | undefined
}

// ---------- 会话列表头投影 ----------

/** 列表头投影的干净状态（不含脏标记）。 */
export interface SessionListHeadState {
  readonly sessionId: string
  readonly crash: boolean
  readonly team?: SessionTeamBinding
  readonly rootState?: RunState
}

/** 列表头投影记录；`dirty` 为 true 时字段可能过期，调用方必须用事件重建。 */
export interface SessionListHeadRecord extends SessionListHeadState {
  readonly dirty: boolean
}

/**
 * 会话列表头投影（M12-07）：`events.append` 标脏，`session.list` 读投影；
 * 脏或缺失的会话由调用方用事件重建后 `writeClean` 写回。投影只是缓存，可随时删除重建。
 */
export interface SessionListHeadStore {
  /** 返回每个请求的会话一条记录；缺失的行按 `dirty: true` 返回。 */
  read(sessionIds: readonly string[]): SessionListHeadRecord[]
  /** 写回重建后的干净状态（`dirty = 0`）。 */
  writeClean(heads: readonly SessionListHeadState[]): void
}

export interface Storage {
  readonly projects: ProjectStore
  readonly sessions: SessionStore
  /** 跨会话消息信箱（ADR-0067）。 */
  readonly messages: SessionMessageStore
  readonly providers: ProviderStore
  readonly events: EventStore
  /** 会话列表头投影（M12-07）。 */
  readonly sessionListHeads: SessionListHeadStore
  readonly changes: FileChangeStore
  readonly permissionRules: PermissionRuleStore
  readonly memories: MemoryStore
  readonly skillPrefs: SkillPrefStore
  readonly mcpServers: McpServerStore
  readonly mcpToolPrefs: McpToolPrefStore
  readonly agents: AgentStore
  readonly teams: AgentTeamStore
  readonly runSnapshots: RunSnapshotStore
  /** 会话投影快照（ADR-0064）。 */
  readonly sessionViewSnapshots: SessionViewSnapshotStore
  readonly changeSets: ChangeSetStore
  readonly commands: BackgroundCommandStore
  /** 定时任务与运行记录（ADR-0053）。 */
  readonly scheduledTasks: ScheduledTaskStore
  /** 已应用的迁移列表（诊断包用）；内存实现为空。 */
  schemaMigrations(): readonly { readonly version: number; readonly name: string }[]
  /** 在一个事务中执行 `fn`；抛错时其中的所有写入回滚，错误原样抛出。可以嵌套。 */
  transaction<T>(fn: () => T): T
  /**
   * 把数据库的一致快照写入新文件（SQLite `VACUUM INTO`）。目标文件必须不存在；
   * 用于自动更新前的数据备份（M5-06，ADR-0036）。
   */
  backup(file: string): void
  close(): void
}

export interface StorageOptions {
  /** 时间来源，默认 `Date.now`。 */
  readonly now?: () => number
}
