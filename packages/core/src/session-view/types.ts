import type {
  AgentDefinitionRef,
  ArtifactSource,
  CheckpointReason,
  ContentPart,
  ErrorInfo,
  EventPayload,
  GoalEndReason,
  GoalEvidence,
  GoalPauseReason,
  GoalVerdict,
  HookDecision,
  HookEvent,
  HookScope,
  MemoryScope,
  ModelRef,
  PlanDocument,
  PlanStepStatus,
  PromptAgent,
  PromptSession,
  PromptSkill,
  ReasoningEffort,
  ReasoningPart,
  ResolvedMention,
  RunAgentRef,
  RunLimits,
  RunMode,
  RunState,
  SandboxExecution,
  SessionTeamBinding,
  TaskListSource,
  TokenUsage,
  ToolCall,
  ToolDisplay,
  ToolOutputChunk as ProtocolToolOutputChunk,
} from '@cairn/protocol'

/** 会话基本信息（来自 `session.created` / `session.renamed` / `session.model.changed`）。 */
export interface SessionInfo {
  readonly projectId: string
  readonly projectPath: string
  readonly workspacePath: string
  readonly title: string
  /** 会话使用的模型（下一轮起）；M1-04a 之前创建、没有记录模型的会话为 undefined。 */
  readonly model: ModelRef | undefined
  /** 本会话的思考强度（下一轮起）；没有设置时用模型配置里的默认值。 */
  readonly thinkingLevel: ReasoningEffort | undefined
  /** 绑定的团队模板（多 Agent 协作 §15）；普通 Agent 会话为 undefined。 */
  readonly team: SessionTeamBinding | undefined
  readonly createdAt: number
}

/** 一次团队绑定的变化（`session.team.changed`）；`team` 为 undefined 表示回到普通 Agent。 */
export interface TeamChangeView {
  readonly seq: number
  readonly team: SessionTeamBinding | undefined
}

export interface MessageMeta {
  readonly messageId: string
  readonly runId: string
  readonly turnId: string | undefined
  readonly seq: number
  readonly ts: number
}

export interface UserMessageView extends MessageMeta {
  readonly role: 'user'
  readonly content: readonly ContentPart[]
  /** 自动续轮消息的来源（ADR-0047）；省略或 `user` 是用户自己发送的。 */
  readonly origin?: 'user' | 'goal' | 'plan'
  /** `origin === 'goal'` 时指向目标。 */
  readonly goalId?: string
  /** 用 `@` 引用的文件与文件夹（ADR-0037）。展开的内容只给模型，不在这里。 */
  readonly mentions: readonly ResolvedMention[]
  /** `/技能名` 指定的技能。展开的正文只给模型，不在这里。 */
  readonly skills: readonly PromptSkill[]
  /** `@Agent名` 要求委派的 Agent。 */
  readonly agents: readonly PromptAgent[]
  /** `@会话名` 点名的目标会话（跨会话消息）。 */
  readonly sessions?: readonly PromptSession[]
}

export interface AssistantMessageView extends MessageMeta {
  readonly role: 'assistant'
  readonly content: readonly ContentPart[]
  readonly reasoning: ReasoningPart | undefined
  readonly toolCalls: readonly ToolCall[]
  readonly model: ModelRef
  /** 被停止或出错打断的部分回复。 */
  readonly incomplete: boolean
}

export type MessageView = UserMessageView | AssistantMessageView

/** 正在流式输出、尚未完成的助手消息（只来自增量事件，不落库）。 */
export interface LiveMessageView {
  readonly messageId: string
  readonly runId: string
  readonly turnId: string | undefined
  readonly text: string
  readonly reasoning: string
  /** 已合并的最后一条增量的 seq，用于丢弃重复或迟到的增量。 */
  readonly lastDeltaSeq: number
  readonly startedAt: number
}

export type ToolCallStatus = 'requested' | 'running' | 'completed' | 'failed' | 'cancelled'

/** 一次工具调用（来自 `tool.*` 持久化事件）。 */
export interface ToolCallView {
  readonly toolCallId: string
  readonly runId: string
  readonly turnId: string | undefined
  readonly name: string
  readonly input: unknown
  readonly status: ToolCallStatus
  readonly requestedAt: number
  /** 交给模型的输出（`tool.completed`）。 */
  readonly output: readonly ContentPart[] | undefined
  /** 只给界面显示的结果（`tool.completed.display`，M2-06）。 */
  readonly display: ToolDisplay | undefined
  /** 命令实际使用的沙箱（M5-04/M5-05）：来自 `tool.started`，旧事件为 undefined。 */
  readonly sandbox: SandboxExecution | undefined
  readonly truncated: boolean
  readonly error: ErrorInfo | undefined
  readonly cancelReason: EventPayload<'tool.cancelled'>['reason'] | undefined
  readonly durationMs: number | undefined
}

export type ToolOutputChunk = Readonly<ProtocolToolOutputChunk>

/** 执行中的工具的实时输出（只来自 `tool.output.delta`，不落库）。 */
export interface LiveToolOutputView {
  readonly toolCallId: string
  readonly runId: string
  /** 相邻的同一输出流合并为一段。 */
  readonly chunks: readonly ToolOutputChunk[]
  /** 超过上限后从开头丢弃的字符数。 */
  readonly omittedChars: number
  readonly lastDeltaSeq: number
}

/** 每个工具调用保留的实时输出上限（字符数）；完整结果以 `tool.completed` 为准。 */
export const MAX_LIVE_TOOL_OUTPUT_CHARS = 64 * 1024

export type StepStatus = 'running' | 'completed'

export interface StepView {
  readonly stepId: string
  readonly model: ModelRef
  readonly status: StepStatus
  readonly startedAt: number
  readonly finishReason: 'stop' | 'tool_calls' | 'length' | 'aborted' | 'error' | undefined
  readonly durationMs: number | undefined
}

export type TurnStatus = 'running' | 'completed' | 'aborted' | 'failed'

export interface TurnView {
  readonly turnId: string
  readonly status: TurnStatus
  readonly startedAt: number
  readonly endedAt: number | undefined
  /** 本轮已开始的步骤数。 */
  readonly stepCount: number
  /** 当前（或最后一个）步骤。 */
  readonly step: StepView | undefined
  readonly durationMs: number | undefined
  readonly abortReason: 'user' | 'shutdown' | 'superseded' | undefined
  readonly error: ErrorInfo | undefined
  readonly retryable: boolean | undefined
  /** 本轮触发的限额（`turn.limit_reached`）；轮次随后仍以失败或完成结束。 */
  readonly limitReached: { readonly limit: keyof RunLimits; readonly value: number } | undefined
  /**
   * 模型请求失败、正在等待重试（`model.retry`，M1-14a）；下一步开始或本轮结束时清除。
   * `at` 为事件时间，界面据此与 `delayMs` 显示剩余等待。
   */
  readonly retry: RetryView | undefined
  /** 本轮结束事件（`turn.completed` 等）的 seq，供分叉选取 `upToSeq`。 */
  readonly endSeq?: number | undefined
}

export interface RetryView {
  readonly attempt: number
  readonly maxRetries: number
  readonly delayMs: number
  readonly error: ErrorInfo
  readonly at: number
}

export interface RunView {
  readonly runId: string
  readonly parentRunId: string | undefined
  readonly agent: RunAgentRef
  readonly model: ModelRef
  readonly mode: RunMode
  readonly limits: RunLimits
  readonly state: RunState
  readonly createdAt: number
  /** `run.created` 的 seq；用来判断运行是否创建于某次回退之后。旧快照可能没有。 */
  readonly seq?: number
  /** 最近一轮；尚未开始时为 `undefined`。 */
  readonly turn: TurnView | undefined
  readonly usage: TokenUsage
}

/**
 * 父运行发起的一次委派（`run.delegated`，M4-02）；完成状态来自 `run.child.completed`。
 * 子运行没有发出该事件就中止、中断、失败或被释放时（宿主崩溃、用户停止、关闭会话），
 * 归约会按对应结局补齐 `completed`。
 */
export interface DelegationView {
  readonly childRunId: string
  readonly parentRunId: string
  readonly agent: AgentDefinitionRef
  readonly task: string
  readonly workspace: 'shared' | 'isolated' | 'auto' | undefined
  readonly workspacePath: string | undefined
  readonly turnId: string | undefined
  readonly createdAt: number
  readonly completed:
    | {
        readonly status: 'completed' | 'failed' | 'aborted' | 'needs_input' | 'limit_reached'
        readonly summary: string | undefined
        readonly usage: TokenUsage | undefined
        readonly changeSetId: string | undefined
        readonly issues: readonly string[] | undefined
      }
    | undefined
}

/** 一条等待用户确认的记忆提议（`memory.proposed`，M7-03）；确认或忽略后从视图里移除。 */
export interface MemoryProposalView {
  readonly memoryId: string
  readonly scope: MemoryScope
  readonly content: string
  readonly sourceAgentId: string | undefined
  /** 提议它的运行；界面用它把提议归到对应的轮次。 */
  readonly runId: string
  readonly createdAt: number
  /** 为 true 时不在聊天输入框上方弹窗，仅在记忆面板中待审批。 */
  readonly silent?: boolean
}

/** 审查循环的一轮（`team.review.round`，M7-07）。 */
export interface ReviewRoundView {
  readonly round: number
  readonly makerRunId: string
  readonly checkerRunId: string
  readonly verdict: 'pass' | 'revise'
  readonly feedback?: string
}

/**
 * 一段审查循环（M7-07）：`rounds` 记录每轮的 maker / checker，`status` 在
 * `team.review.completed` 后出现。界面按 `turnId` 把它挂到对应的轮次。
 */
export interface ReviewLoopView {
  readonly reviewId: string
  readonly runId: string
  readonly turnId: string | undefined
  readonly seq: number
  readonly rounds: readonly ReviewRoundView[]
  readonly status: 'passed' | 'exhausted' | 'failed' | 'stopped' | 'limit_reached' | undefined
  readonly summary: string | undefined
}

/** pipeline 的一个阶段（`team.pipeline.stage`，M7-08）。 */
export interface PipelineStageView {
  readonly stage: string
  readonly agentRunId: string
  readonly status: 'completed' | 'failed' | 'aborted' | 'needs_input' | 'limit_reached'
  readonly summary?: string
}

/**
 * 一条流水线（M7-08）：阶段按完成顺序记录，`status` / `skipped` 在
 * `team.pipeline.completed` 后出现。界面按 `turnId` 把它挂到对应的轮次。
 */
export interface PipelineView {
  readonly pipelineId: string
  readonly runId: string
  readonly turnId: string | undefined
  readonly seq: number
  readonly stages: readonly PipelineStageView[]
  readonly status: 'completed' | 'failed' | 'stopped' | 'limit_reached' | undefined
  readonly skipped: readonly string[]
  readonly summary: string | undefined
}

/** 会话的一个检查点（`checkpoint.created`，M2-08 的检查点分隔线与历史菜单）。 */
export interface CheckpointView {
  readonly checkpointId: string
  readonly reason: CheckpointReason
  readonly seq: number
  readonly runId: string
  /** 创建时所在的轮次；恢复前创建的检查点没有。 */
  readonly turnId: string | undefined
  readonly createdAt: number
  /** 因超过大小上限而没有纳入检查点的文件（P1-6）。 */
  readonly skippedLarge: readonly string[]
  /** 落在嵌套 Git 仓库里、因而没有纳入检查点的目录（P1-6）。 */
  readonly nestedRepos: readonly string[]
  /** `git add` 等步骤的非致命警告（P1-6）。 */
  readonly warnings: string
}

/** 一次恢复（`checkpoint.restored`）。 */
export interface RestoreView {
  readonly checkpointId: string
  readonly seq: number
  readonly ts: number
}

/** 会话产物写入投影（`artifact.written`，ADR-0059）：同一路径保留最新一次写入元信息。 */
export interface ArtifactRecordView {
  readonly path: string
  readonly size: number
  readonly mimeType: string
  readonly sha256: string
  readonly source: ArtifactSource
  readonly runId: string
  readonly turnId?: string
  readonly toolCallId?: string
  readonly updatedAt: number
  readonly seq: number
}

/** 计划里的一步（M3-05）。状态从 `pending` 起，由 `plan.step.updated` 推进。 */
export interface PlanStepView {
  readonly id: string
  readonly title: string
  readonly status: PlanStepStatus
  readonly note?: string
}

export type PlanCardStatus = 'proposed' | 'approved' | 'rejected'

/** 一份计划（`plan.proposed` 起）。步骤标题在批准时可能被用户改过。 */
export interface PlanView {
  readonly planId: string
  readonly content: PlanDocument
  readonly steps: readonly PlanStepView[]
  readonly status: PlanCardStatus
  readonly feedback?: string
  readonly seq: number
  readonly runId: string
  readonly turnId?: string
}

/** 一次目标判定（`goal.evaluated`）。`turnId` 取事件信封，界面按它挂到轮次。 */
export interface GoalEvaluationView {
  readonly turnId: string | undefined
  readonly verdict: GoalVerdict
  readonly reason: string
  readonly evidence: readonly GoalEvidence[]
  readonly model: ModelRef
  readonly seq: number
  readonly at: number
}

/** 影响目标状态的生命周期事件；回退时按 seq 过滤后重放。 */
export interface GoalLifecycleView {
  readonly seq: number
  readonly at: number
  readonly kind: 'created' | 'paused' | 'resumed' | 'ended'
  readonly reason?: GoalPauseReason | GoalEndReason
  readonly detail?: string
  readonly turns?: number
  readonly durationMs?: number
  /** 结束时已报告的累计 token；旧事件没有。回退后用量会变少，结束状态保留这里的数。 */
  readonly tokens?: number
}

export type GoalStatus = 'active' | 'paused' | 'ended'

/** 条件更新历史；首条是 `goal.created`，回退时按 seq 过滤后重算 `condition`。 */
export interface GoalConditionUpdateView {
  readonly seq: number
  readonly condition: string
}

/** 会话里的一次目标（ADR-0047）。一个会话最多一个未结束目标。 */
export interface GoalView {
  readonly goalId: string
  readonly condition: string
  /**
   * 条件变更轨迹（含创建时的初始条件）。不进 lifecycle，以免进行中的判定因改条件被作废。
   */
  readonly conditionUpdates: readonly GoalConditionUpdateView[]
  readonly status: GoalStatus
  /** `goal.created` 的 seq。 */
  readonly seq: number
  readonly createdAt: number
  /** 目标第一条用户消息的 seq；编辑到它时目标不再代表用户意图。 */
  readonly initialMessageSeq: number | undefined
  /** 已结束的活动区间之和；结束时取 `goal.ended.durationMs`。 */
  readonly activeMs: number
  /** 活动时当前区间的起点。 */
  readonly activeSince: number | undefined
  /** 目标 `active` 时开始的根运行轮次；回退时按 `turnId` 过滤。 */
  readonly turnIds: readonly string[]
  readonly evaluations: readonly GoalEvaluationView[]
  readonly lifecycle: readonly GoalLifecycleView[]
  readonly pauseReason: GoalPauseReason | undefined
  readonly pauseDetail: string | undefined
  readonly endReason: GoalEndReason | undefined
  readonly endDetail: string | undefined
  readonly endedAt: number | undefined
  /** 结果卡挂在哪个轮次。 */
  readonly endedTurnId: string | undefined
}

export interface SessionView {
  readonly sessionId: string
  /** 已归约的最后一条持久化事件的 seq；0 表示尚未处理任何事件（seq 从 1 开始）。 */
  readonly lastSeq: number
  /** 收到 `session.created` 之前为 `undefined`。 */
  readonly info: SessionInfo | undefined
  readonly archived: boolean
  /** 最近一次宿主崩溃；之后开始新一轮时清除。 */
  readonly crash: ErrorInfo | undefined
  readonly runs: Readonly<Record<string, RunView>>
  /** 按创建顺序排列的运行 id。 */
  readonly runOrder: readonly string[]
  /** 按 seq 顺序的消息；同一 `messageId` 只出现一次。 */
  readonly messages: readonly MessageView[]
  /** 进行中的消息，按 messageId 索引；界面显示在 `messages` 之后。 */
  readonly live: Readonly<Record<string, LiveMessageView>>
  /** 工具调用，按 toolCallId 索引。 */
  readonly tools: Readonly<Record<string, ToolCallView>>
  /** 执行中的工具的实时输出，按 toolCallId 索引。 */
  readonly liveToolOutput: Readonly<Record<string, LiveToolOutputView>>
  /** 会话累计用量（只统计 `usage.reported`，不重复计入 `step.completed.usage`）。 */
  readonly usage: TokenUsage
  /** 各轮的用量（M2-03，界面在轮次操作中显示 token 数），按 turnId 索引；没有 turnId 的用量不计入。 */
  readonly usageByTurn: Readonly<Record<string, TokenUsage>>
  /**
   * 上下文占用（M2-04，输入框的圆环）：最近一次主模型 `usage.reported` 的输入 + 输出 token 数，
   * 即下一次请求大约要带上的上下文；还没有用量时为 undefined。后台补全用量（`auxiliary`，M3-01）
   * 计入 `usage`，不更新这里。
   */
  readonly contextTokens: number | undefined
  /** 已完成轮次的 `turn.completed` 事件 seq，按 turnId 索引（M15-05 分叉 upToSeq）。 */
  readonly turnEndSeqs: Readonly<Record<string, number>>
  /** 检查点，按创建顺序（M2-08）。 */
  readonly checkpoints: readonly CheckpointView[]
  /** 恢复，按发生顺序（M2-08）。 */
  readonly restores: readonly RestoreView[]
  /**
   * 最近一轮读到的项目说明（M3-02）。这一轮没读到时不出现，顶栏的标记随之消失。
   */
  readonly agentsMd?: { readonly lines: number; readonly truncated: boolean }
  /**
   * 最近一次成功的上下文压缩（M3-03）。原始消息仍在 `messages` 里；界面在这条事件的 seq 处画分隔线。
   */
  readonly compaction?: { readonly summary: string; readonly seq: number }
  /**
   * 摘要失败、丢掉工具输出后的那一次提示（M3-03）。只记第一次。
   */
  readonly toolOutputOmitted?: { readonly seq: number }
  /**
   * 团队绑定的变化（M7-09），按 seq 顺序；界面只在下一条消息上方显示最后一条，
   * 连续的相同绑定合并不重复记录。开场前的绑定没有“切换”含义，不显示。
   */
  readonly teamChanges?: readonly TeamChangeView[]
  /**
   * 最新的会话要点（M3-04）。只来自 `session.brief.updated`，不放进 `messages`。
   * 后面的轮次不会清掉它；空内容表示用户把它清空了。
   */
  readonly brief?: { readonly content: string; readonly editedBy: 'agent' | 'user' }
  /** 会话里的计划，按提出顺序（M3-05）。 */
  readonly plans: readonly PlanView[]
  /** 会话里的待办列表，按创建顺序（ADR-0038）。 */
  readonly taskLists: readonly TaskListView[]
  /** 目标模式（ADR-0047），按 goalId 索引。 */
  readonly goals: Readonly<Record<string, GoalView>>
  /** 目标的创建顺序；视图只保留最近 20 个。 */
  readonly goalOrder: readonly string[]
  /** 最近创建、仍在视图里的目标。 */
  readonly latestGoalId: string | undefined
  /** 最近创建、仍未结束的目标；最多一个。 */
  readonly openGoalId: string | undefined
  /** 父运行发起的子任务，按发生顺序（M4-05）。 */
  readonly delegations: readonly DelegationView[]
  /** 等待用户确认的记忆提议（M7-03），按提议顺序；确认、忽略或删除后移除。 */
  readonly memoryProposals: readonly MemoryProposalView[]
  readonly reviewLoops: readonly ReviewLoopView[]
  /** 会话里执行过的流水线（M7-08），按发生顺序。 */
  readonly pipelineRuns: readonly PipelineView[]
  /** 由事件记录的会话产物元信息（ADR-0059）；有写入后出现，按路径去重保留最新项。 */
  readonly artifacts?: readonly ArtifactRecordView[]
  /** 生命周期 Hook 执行记录（M14 H-01），按开始顺序记录，供时间线与检查器展示。 */
  readonly hookExecutions?: readonly HookExecutionView[]
}

/** 一次生命周期 Hook 的执行视图（`hook.started` / `hook.finished` 归约）。 */
export interface HookExecutionView {
  readonly hookExecutionId: string
  readonly hookId: string
  readonly eventName: HookEvent
  readonly scope: HookScope
  readonly status: 'running' | HookDecision
  readonly durationMs?: number
  readonly exitCode?: number
  readonly reasonSummary?: string
  readonly toolCallId?: string
  readonly toolName?: string
  readonly limitReached?: boolean
  readonly seq: number
  readonly runId: string
  readonly turnId?: string
}

/** 待办列表里的一项（ADR-0038）。状态从 `pending` 起，由 `tasklist.item.updated` 推进。 */
export interface TaskItemView {
  readonly itemId: string
  readonly title: string
  readonly status: PlanStepStatus
  readonly note?: string
}

/** 会话里的一份待办列表（`tasklist.created` 起）。计划批准创建的那份带 `planId`。 */
export interface TaskListView {
  readonly listId: string
  readonly title: string
  readonly source: TaskListSource
  readonly planId?: string
  readonly items: readonly TaskItemView[]
  /** 已关闭的列表不再接受更新，也不出现在浮动进度卡上。 */
  readonly closed: boolean
  readonly seq: number
  readonly runId: string
  readonly turnId?: string
}
