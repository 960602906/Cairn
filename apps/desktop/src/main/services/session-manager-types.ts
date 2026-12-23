/**
 * 会话管理器的公开类型与错误码（从 `session-manager.ts` 拆出，便于命令与目标模块共用）。
 */
import type { CompactionBudget, GoalView, TranscriptLocale } from '@cairn/core'
import type {
  AgentDefinition,
  AgentDefinitionRef,
  ContentPart,
  ModelRef,
  PlanDocument,
  PromptMode,
  RunAgentRef,
  RunMode,
  SessionTeamBinding,
  TokenUsage,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { SessionEventService } from './event-service.js'
import type { HostHandle, HostInit, HostSupervisor } from './host-supervisor.js'
import type { SessionCommands } from './renderer-gateway.js'
import { EventTypes } from '@cairn/protocol'

export const SessionErrorCode = {
  NotFound: 'storage.not_found',
  Busy: 'run.busy',
  /** 管理器已关闭（应用正在退出）。 */
  Closed: EventTypes.RUN_DISPOSED,
  InvalidParams: 'rpc.invalid_params',
  /** 创建会话时指定的模型没有配置。 */
  UnknownModel: 'session.unknown_model',
  /** 工作区路径不是已登记项目，也没有经过主进程的目录对话框（P1-2）。 */
  UntrustedPath: 'session.untrusted_path',
  /** 计划不是待审状态（不存在、已批准或已拒绝）。 */
  PlanNotPending: 'plan.not_pending',
  UnknownStep: 'plan.unknown_step',
  /** 会话要用的 Agent 不存在，或还没有发布过。 */
  AgentNotFound: 'agent.not_found',
  /** 团队模板不可用：没有已发布版本、已归档，或主控 Agent 还没有发布。 */
  TeamUnavailable: 'team.unavailable',
  /** 只有已归档的会话能彻底删除。 */
  NotArchived: 'session.not_archived',
  /** 只有定时任务生成的会话能转为普通会话。 */
  NotScheduled: 'session.not_scheduled',
  /** 会话已有未结束的目标（ADR-0047）。 */
  GoalExists: 'goal.exists',
  /** 没有可暂停 / 恢复 / 清除的目标。 */
  GoalNotFound: 'goal.not_found',
  /** 试运行、历史自动修复或已归档的会话不能使用目标。 */
  GoalUnavailable: 'goal.not_available',
  /** 存在待审计划；先批准或取消计划，再设置 / 恢复目标。 */
  GoalPlanPending: 'goal.plan_pending',
} as const

/** 新运行使用的配置。 */
export type RunDefaults = Pick<HostInit, 'agent' | 'model' | 'mode' | 'limits'>

/** 会话可用的团队模板：写进会话的展示信息与运行使用的主控引用。 */
export interface SessionTeamResolution {
  readonly team: SessionTeamBinding
  readonly coordinator: AgentDefinitionRef
}

export interface SessionManagerOptions {
  readonly storage: Pick<Storage, 'projects' | 'sessions' | 'sessionViewSnapshots'>
  readonly events: Pick<SessionEventService, 'publish' | 'readAfter' | 'readTypes' | 'subscribe'>
  readonly supervisor: HostSupervisor
  /** 新运行的配置；会话记录了模型时，用会话的模型。 */
  readonly runDefaults: RunDefaults
  /** 已配置的模型（M1-04a）：新会话默认使用 `defaultModel()`，指定的模型须已配置。省略表示不检查。 */
  readonly models?: {
    defaultModel(): ModelRef | undefined
    has(model: ModelRef): boolean
  }
  /**
   * 按引用取已发布的 Agent 定义（M3-11，Agent 服务）。省略时一律用 `runDefaults`；给出时用于固定
   * 模型与限额，以及 `session.setAgent` 的校验。
   */
  readonly resolveAgent?: (agent: RunAgentRef) => AgentDefinition | undefined
  /**
   * 按会话取合并了团队模板的 Agent 定义（M7-09）；用于输入框的委派候选，让模板的委派覆盖
   * 与运行时一致。省略时退回 `resolveAgent`。
   */
  readonly resolveSessionAgent?: (
    sessionId: string,
    agent: RunAgentRef,
  ) => AgentDefinition | undefined
  /**
   * 按 id 取会话可用的团队模板（M7-09）：已发布、未归档，且主控 Agent 已发布。省略时
   * `session.setTeam` 一律拒绝；每次运行合并协作说明时由 `applySessionTeam` 读取最新版本。
   */
  readonly resolveTeam?: (teamId: string) => SessionTeamResolution | undefined
  /**
   * 按 id 取模板主控合并后的定义（M7-09）：新对话页还没创建会话时，`@Agent` 候选要按所选
   * 团队主控的委派名单计算。省略时团队选择不提供候选。
   */
  readonly resolveTeamAgent?: (teamId: string) => AgentDefinition | undefined
  /** 会话是否暂时不接受输入（如正在撤销改动，M1-08b），此时输入报 `run.busy`。 */
  readonly isLocked?: (sessionId: string) => boolean
  /** 同时存在的宿主上限，默认 3。 */
  readonly maxConcurrent?: number
  /** 宿主空闲多久后回收，默认 5 分钟。 */
  readonly idleTimeoutMs?: number
  /** 压缩时总结更早的对话（M3-03）。没有时，手动压缩只在历史超限且能丢掉工具输出时生效。 */
  readonly summarize?: (sessionId: string, transcript: string) => Promise<string | undefined>
  /** 这个会话的压缩预算。省略时用一个很大的窗口，手动压缩仍会总结更早的轮次。 */
  readonly contextBudget?: (sessionId: string) => CompactionBudget
  /**
   * 当前有未决审批 / 未回答提问的会话（会话列表的「待审批」「待回答」标记用）。
   * 来自主进程内存里的审批与提问服务；省略时只按运行状态推断审批。
   */
  readonly pendingApprovals?: () => readonly string[]
  readonly pendingQuestions?: () => readonly string[]
  /** 会话被彻底删除：目标服务据此清空内存里的判定状态。 */
  readonly onSessionDeleted?: (sessionId: string) => void
  readonly createId?: () => string
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
  /**
   * 读取 blob（ADR-0052）：发给宿主前把图片片段的内容填进 `ContentPart.data`。
   * 省略或读不到时图片以文字占位发给模型，不影响这一轮。
   */
  readonly readBlob?: (hash: string) => Promise<Uint8Array | undefined>
  /** 导出对话的标题语言；省略时用中文。 */
  readonly transcriptLocale?: () => TranscriptLocale
  /** 导出对话时选择保存位置；省略时按用户取消处理（测试）。 */
  readonly showSaveDialog?: (defaultName: string) => Promise<string | undefined>
  /** 写入导出文件；测试可替换。 */
  readonly writeFile?: (path: string, text: string) => void
  /** 计划批准时导出只读 `plan.md` 快照到会话产物目录（ADR-0059）。 */
  readonly exportPlanSnapshot?: (
    sessionId: string,
    content: PlanDocument,
  ) => { readonly path: string; readonly size: number; readonly sha256: string } | undefined
  /** 为新建会话创建隔离 worktree（`session.create` 传入 `worktree: true` 时调用）。 */
  readonly createIsolatedWorkspace?: (input: {
    readonly sessionId: string
    readonly projectId: string
    readonly projectPath: string
  }) => Promise<{ readonly workspacePath: string }>
}

type Sync<F> = F extends (params: infer P) => infer R
  ? (params: P) => Exclude<R, Promise<unknown>>
  : never

/** 创建、列表与输入是同步的（数据库接口同步，宿主在后台启动）。 */
export interface SessionManager extends SessionCommands {
  readonly create: Sync<SessionCommands['create']>
  /** 创建隔离 worktree 会话（`worktree: true` 时异步创建工作区并初始化会话）。 */
  createIsolated(params: Parameters<SessionCommands['create']>[0]): Promise<{ sessionId: string }>
  /** 内部入口（ADR-0053）：以无人值守方式发起定时任务的首轮 Prompt。 */
  promptScheduled(
    sessionId: string,
    text: string,
    agent?: AgentDefinitionRef,
  ): { messageId: string }
  readonly list: Sync<SessionCommands['list']>
  readonly prompt: Sync<SessionCommands['prompt']>
  readonly rename: Sync<SessionCommands['rename']>
  readonly setPinned: Sync<SessionCommands['setPinned']>
  readonly transcript: Sync<SessionCommands['transcript']>
  /** 保存对话框是异步的。 */
  readonly exportTranscript: SessionCommands['exportTranscript']
  readonly searchText: Sync<SessionCommands['searchText']>
  readonly archive: Sync<SessionCommands['archive']>
  readonly setModel: Sync<SessionCommands['setModel']>
  readonly setAgent: SessionCommands['setAgent']
  readonly setTeam: SessionCommands['setTeam']
  /** 目标命令（ADR-0047）。 */
  readonly setGoal: SessionCommands['setGoal']
  readonly pauseGoal: SessionCommands['pauseGoal']
  readonly resumeGoal: SessionCommands['resumeGoal']
  readonly clearGoal: SessionCommands['clearGoal']
  readonly updateGoalCondition: SessionCommands['updateGoalCondition']
  /** 自动续轮的内部入口：会话忙或目标已不是 active 时返回 undefined，绝不 steer。 */
  promptGoal(
    sessionId: string,
    input: { readonly text: string; readonly goalId: string },
  ): { messageId: string } | undefined
  /** 会话空闲、未归档且目标 active 时才能自动续轮。 */
  canAutoContinue(sessionId: string): boolean
  /** 当前会话投影里的目标（未结束优先，否则最近结束的那个）。 */
  goalView(sessionId: string): GoalView | undefined
  /** 目标所有轮次的累计 token（输入 + 输出，含判定补全）；没有目标时为 0。 */
  goalUsage(sessionId: string): TokenUsage
  /** 每会话一条串行队列：目标命令、事件处理与判定结果落库共用。 */
  withGoalLock<T>(sessionId: string, fn: () => T | Promise<T>): Promise<T>
  /**
   * 项目从列表移除时调用：暂停该项目下仍未结束的目标，并停止运行中的会话；会话本身保留。
   * 调用方可以不等；单个会话失败只交给 `onError`，不阻塞其余会话。
   */
  stopProjectSessions(projectId: string): Promise<void>
  /** 会话是否正在运行：排队、宿主启动中，或运行处于活动状态（撤销改动前检查，M1-08b）。 */
  isBusy(sessionId: string): boolean
  /** 启动时调用：把仍处于运行中的运行标记为中断，返回标记的运行数。 */
  recoverInterrupted(): number
  /** 有宿主（启动中或运行中）的会话。 */
  activeSessions(): string[]
  /** 排队等待宿主的会话，按先后顺序。 */
  queuedSessions(): string[]
  /**
   * 让运行中的宿主重新读取权限规则（M1-11b）：审批时新增了规则、切换了权限模式之后调用。
   * 给出 `sessionIds` 时只通知这些会话。失败交给 `onError`。
   */
  refreshPermissions(sessionIds?: readonly string[]): void
  refreshHooks(sessionIds?: readonly string[]): void
  /**
   * 宿主启动时拿到的工具清单过期了（M3-09：MCP 服务连上、断开或停用）。空闲的宿主马上停止，
   * 忙着的等这一轮结束再停；下一次输入重新启动宿主，拿到新的清单。
   */
  refreshTools(): void
  /**
   * 团队模板发布了新版本（M7-09）：绑定了它的会话在空闲时停掉宿主，下一次输入按新版本
   * 重建协作说明；正在进行的轮次等结束后再停。
   */
  refreshTeam(teamId: string): void
  /** 应用退出时调用：清空队列、停止所有宿主并等待退出。之后的输入报 `run.disposed`。 */
  shutdown(): Promise<void>
}

export interface PendingPrompt {
  readonly runId: string
  readonly messageId: string
  readonly content: ContentPart[]
  /** 这一轮的工作方式。省略的旧调用按正常模式。 */
  readonly mode: PromptMode
  readonly history: HostInit['history']
  readonly run: RunDefaults
  /** 继续已有的运行时为其当前状态。 */
  readonly resume: HostInit['resume']
  readonly workspacePath: string
}

export interface Slot {
  handle: HostHandle | undefined
  /** 宿主启动时使用的模型。 */
  readonly model: ModelRef
  /** 宿主启动时使用的运行模式；用户接管定时任务会话时需要重启为交互模式。 */
  readonly mode: RunMode
  /** 已发送输入、尚未收到 `turn.started`。 */
  awaitingTurn: boolean
  /** 启动期间用户停止了排队的输入。 */
  cancelled: boolean
  idleTimer: ReturnType<typeof setTimeout> | undefined
  /** 工具清单已过期：空闲后立即停止宿主，不等空闲超时。 */
  stale?: boolean
  /** 宿主退出（或启动失败）后 resolve。 */
  readonly gone: Promise<void>
}

/** Prompt 参数（IPC `session.prompt`）。 */
export type PromptParams = Parameters<SessionCommands['prompt']>[0]

/** 内部 Prompt 入口的附加标志（定时任务、目标续轮、回退、计划批准）。 */
export interface RunPromptFlags {
  readonly rewind?: 'edit' | 'regenerate'
  readonly goalId?: string
  readonly allowScheduled?: boolean
  readonly unattended?: boolean
  readonly agent?: RunAgentRef
  readonly planKickoff?: boolean
}

/** 内部 Prompt 入口：目标续轮可能因会话忙返回 undefined，其余调用一定有结果。 */
export interface RunPrompt {
  (params: PromptParams): { messageId: string }
  (
    params: PromptParams,
    flags: RunPromptFlags & { goalId: string },
  ): { messageId: string } | undefined
  (params: PromptParams, flags?: RunPromptFlags): { messageId: string } | undefined
}
