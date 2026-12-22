/**
 * 会话存储类型（从 `types.ts` 拆出，避免主类型文件超过文件大小门禁）。
 *
 * 业务代码仍从 `@cairn/storage` 入口使用。
 */
import type { ModelRef, ReasoningEffort } from '@cairn/protocol'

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
  /** 独立工作区已被自动回收（快照保存在项目影子仓库），再次打开会话时恢复。 */
  readonly workspaceReclaimed?: boolean
  /** 空闲时自动处理跨会话请求（ADR-0067）；默认关闭。 */
  readonly autoHandleInbox: boolean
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
  /** 会话分支血缘（M15-05）：父会话删除时 `forkedFromSessionId` 置空，保留序号。 */
  readonly forkedFromSessionId?: string
  readonly forkedFromSeq?: number
  readonly forkedFromTurnId?: string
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
  readonly forkedFromSessionId?: string
  readonly forkedFromSeq?: number
  readonly forkedFromTurnId?: string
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
  /** 记下独立工作区的回收/恢复状态；不改变 `updatedAt`、标题、归档与置顶。 */
  setWorkspaceReclaimed(sessionId: string, reclaimed: boolean): SessionRecord
  /** 开启 / 关闭自动处理跨会话请求（ADR-0067）。不存在时报 `storage.not_found`。 */
  setAutoHandleInbox(sessionId: string, enabled: boolean): SessionRecord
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
