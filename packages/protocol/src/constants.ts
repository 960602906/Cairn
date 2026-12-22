/**
 * 协议常量表（零 Zod 依赖）：集中维护跨进程事件名与核心状态/范围枚举。
 *
 * 单独成文件以保证渲染进程首屏与轻量模块引入时不会连带加载 `zod` 与完整 schema；
 * 与 `events.ts`、`memory.ts`、`change-sets.ts` 等处 schema 的一致性由 TypeScript 类型检查
 * 与 `packages/protocol/src/events.test.ts` 共同保证。
 */

/** 所有会话与运行事件的类型名（与 `events.ts` 中的 `payloadSchemas` 一一对应）。 */
export const EventTypes = {
  // 会话
  SESSION_CREATED: 'session.created',
  SESSION_FORKED: 'session.forked',
  SESSION_RENAMED: 'session.renamed',
  SESSION_MODEL_CHANGED: 'session.model.changed',
  SESSION_TEAM_CHANGED: 'session.team.changed',
  SESSION_CRASHED: 'session.crashed',
  SESSION_ARCHIVED: 'session.archived',
  SESSION_UNARCHIVED: 'session.unarchived',
  SESSION_THINKING_LEVEL_CHANGED: 'session.thinkingLevel.changed',
  SESSION_BRIEF_UPDATED: 'session.brief.updated',
  SESSION_MESSAGE_SENT: 'session.message.sent',
  SESSION_MESSAGE_RECEIVED: 'session.message.received',
  SESSION_MESSAGE_READ: 'session.message.read',

  // 运行
  RUN_CREATED: 'run.created',
  RUN_STATE_CHANGED: 'run.state.changed',
  RUN_DISPOSED: 'run.disposed',
  RUN_DELEGATED: 'run.delegated',
  RUN_CHILD_COMPLETED: 'run.child.completed',

  // 步骤与轮次
  STEP_STARTED: 'step.started',
  STEP_COMPLETED: 'step.completed',
  TURN_STARTED: 'turn.started',
  TURN_COMPLETED: 'turn.completed',
  TURN_ABORTED: 'turn.aborted',
  TURN_FAILED: 'turn.failed',
  TURN_LIMIT_REACHED: 'turn.limit_reached',

  // 消息与对话
  MESSAGE_USER: 'message.user',
  MESSAGE_ASSISTANT_DELTA: 'message.assistant.delta',
  MESSAGE_REASONING_DELTA: 'message.reasoning.delta',
  MESSAGE_ASSISTANT_COMPLETED: 'message.assistant.completed',
  CONVERSATION_REWOUND: 'conversation.rewound',

  // 工具与审批
  TOOL_REQUESTED: 'tool.requested',
  TOOL_STARTED: 'tool.started',
  TOOL_OUTPUT_DELTA: 'tool.output.delta',
  TOOL_COMPLETED: 'tool.completed',
  TOOL_FAILED: 'tool.failed',
  TOOL_CANCELLED: 'tool.cancelled',
  APPROVAL_REQUESTED: 'approval.requested',
  APPROVAL_RESOLVED: 'approval.resolved',
  APPROVAL_CLASSIFIED: 'approval.classified',
  SANDBOX_NETWORK_BLOCKED: 'sandbox.network.blocked',

  // 文件、检查点、产物与改动集
  FILE_CHANGED: 'file.changed',
  CHECKPOINT_CREATED: 'checkpoint.created',
  CHECKPOINT_RESTORED: 'checkpoint.restored',
  ARTIFACT_WRITTEN: 'artifact.written',
  CHANGESET_CREATED: 'changeset.created',
  CHANGESET_APPLIED: 'changeset.applied',
  CHANGESET_REJECTED: 'changeset.rejected',
  CHANGESET_CONFLICT: 'changeset.conflict',

  // 用量、上下文与模型
  USAGE_REPORTED: 'usage.reported',
  CONTEXT_COMPACTED: 'context.compacted',
  MODEL_FALLBACK: 'model.fallback',
  MODEL_RETRY: 'model.retry',

  // 后台命令
  COMMAND_STARTED: 'command.started',
  COMMAND_OUTPUT_DELTA: 'command.output.delta',
  COMMAND_EXITED: 'command.exited',
  COMMAND_STOPPED: 'command.stopped',

  // 计划与任务清单
  PLAN_PROPOSED: 'plan.proposed',
  PLAN_APPROVED: 'plan.approved',
  PLAN_REJECTED: 'plan.rejected',
  PLAN_STEPS_REVISED: 'plan.steps.revised',
  PLAN_STEP_UPDATED: 'plan.step.updated',
  TASKLIST_CREATED: 'tasklist.created',
  TASKLIST_ITEMS_REVISED: 'tasklist.items.revised',
  TASKLIST_ITEM_UPDATED: 'tasklist.item.updated',
  TASKLIST_CLOSED: 'tasklist.closed',

  // 目标
  GOAL_CREATED: 'goal.created',
  GOAL_PAUSED: 'goal.paused',
  GOAL_RESUMED: 'goal.resumed',
  GOAL_CONDITION_UPDATED: 'goal.condition_updated',
  GOAL_EVALUATED: 'goal.evaluated',
  GOAL_ENDED: 'goal.ended',

  // 记忆
  MEMORY_PROPOSED: 'memory.proposed',
  MEMORY_ACCEPTED: 'memory.accepted',
  MEMORY_REJECTED: 'memory.rejected',
  MEMORY_DELETED: 'memory.deleted',
  MEMORY_MERGED: 'memory.merged',

  // 团队协作
  TEAM_REVIEW_ROUND: 'team.review.round',
  TEAM_REVIEW_COMPLETED: 'team.review.completed',
  TEAM_PIPELINE_STAGE: 'team.pipeline.stage',
  TEAM_PIPELINE_COMPLETED: 'team.pipeline.completed',

  // 生命周期 Hooks（M14 H-01）
  HOOK_STARTED: 'hook.started',
  HOOK_FINISHED: 'hook.finished',
} as const

export type EventTypeValue = (typeof EventTypes)[keyof typeof EventTypes]

/** 运行状态常量（对应 `RUN_STATES` / `RunState`）。 */
export const RunStates = {
  IDLE: 'idle',
  THINKING: 'thinking',
  TOOLING: 'tooling',
  AWAITING_APPROVAL: 'awaiting_approval',
  AWAITING_CHILDREN: 'awaiting_children',
  COMPLETED: 'completed',
  ABORTING: 'aborting',
  FAILED: 'failed',
  INTERRUPTED: 'interrupted',
  DISPOSED: 'disposed',
} as const

/** 运行模式常量（对应 `RunMode`）。 */
export const RunModes = {
  INTERACTIVE: 'interactive',
  UNATTENDED: 'unattended',
} as const

/** 会话列表状态常量（对应 `SessionStatus`）。 */
export const SessionStatuses = {
  IDLE: 'idle',
  RUNNING: 'running',
  WAITING_APPROVAL: 'waiting_approval',
  WAITING_INPUT: 'waiting_input',
  FAILED: 'failed',
  INTERRUPTED: 'interrupted',
  CRASHED: 'crashed',
  ARCHIVED: 'archived',
} as const

/** 记忆条目状态常量（对应 `MemoryStatus`）。 */
export const MemoryStatuses = {
  PROPOSED: 'proposed',
  ACTIVE: 'active',
} as const

/** 记忆作用域常量（对应 `MemoryScope`）。 */
export const MemoryScopes = {
  SESSION: 'session',
  PROJECT: 'project',
  GLOBAL: 'global',
} as const

/** 记忆条目来源常量（对应 `MemorySource`）。 */
export const MemorySources = {
  REMEMBER: 'remember',
  EXTRACT: 'extract',
  USER: 'user',
  COMPACTION_EXTRACT: 'compaction_extract',
} as const

/** 记忆提议动作常量（对应 `MemoryProposalKind`）。 */
export const MemoryProposalKinds = {
  CREATE: 'create',
  CORRECT: 'correct',
  FORGET: 'forget',
} as const

/** 改动集整体状态常量（对应 `ChangeSetStatus`）。 */
export const ChangeSetStatuses = {
  PENDING: 'pending',
  APPLIED: 'applied',
  REJECTED: 'rejected',
} as const

/** 改动集中单文件状态常量（对应 `ChangeSetFileStatus`）。 */
export const ChangeSetFileStatuses = {
  PENDING: 'pending',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  CONFLICT: 'conflict',
  MANUAL: 'manual',
} as const

/** 改动集冲突处理方式常量（对应 `ChangeSetConflictResolution`；`PENDING` 仅用于事件）。 */
export const ChangeSetConflictResolutions = {
  PENDING: 'pending',
  KEEP_MAIN: 'keep-main',
  /** 旧客户端的请求仍会被明确拒绝，不再写入主工作区。 */
  TAKE_CHILD: 'take-child',
  /** 在原改动集上继续合并：写入会话工作区里重新编辑后的版本。 */
  CONTINUE: 'continue',
  MANUAL: 'manual',
} as const

/** 改动集错误码（ADR-0031）。 */
export const ChangeSetErrorCode = {
  /** 会话或改动集不存在，或改动集不属于该会话。 */
  NotFound: 'changeset.not_found',
  /** 改动集已经合并或拒绝，不能再改。 */
  NotPending: 'changeset.not_pending',
  /** 基线或子运行版本的内容在 blob 存储中找不到。 */
  BlobMissing: 'changeset.blob_missing',
  /** 读取隔离工作区、基线提交或写主工作区失败。 */
  Failed: 'changeset.failed',
  /** 会话正在运行或正在撤销 / 恢复，暂不能合并。 */
  Busy: 'run.busy',
  /** 接口收到不再支持的冲突处理方式（例如 `take-child`）。 */
  UnsupportedResolution: 'changeset.unsupported_resolution',
  /** 目标文件当前不是冲突状态。 */
  NotConflict: 'changeset.not_conflict',
  /** 继续合并前，会话尚未通过 read_main_file 读取该冲突文件。 */
  ConflictNotRead: 'changeset.conflict_not_read',
  /** 会话读取之后主目录又被改过，继续合并被拒绝。 */
  MainChanged: 'changeset.main_changed',
  /** 会话工作区内容尚未重新编辑或不存在。 */
  NotResolved: 'changeset.not_resolved',
} as const

/** 改动集文件变化类型常量（对应 `ChangeSetFileKind`）。 */
export const ChangeSetFileKinds = {
  ADDED: 'added',
  MODIFIED: 'modified',
  REMOVED: 'removed',
} as const

/** 跨会话消息种类常量（对应 `SessionMessageKind`）。 */
export const SessionMessageKinds = {
  NOTE: 'note',
  REQUEST: 'request',
} as const

/** 跨会话消息状态常量（对应 `SessionMessageStatus`）。 */
export const SessionMessageStatuses = {
  UNREAD: 'unread',
  READ: 'read',
} as const

/** 跨会话消息错误码（ADR-0067）。 */
export const SessionMessageErrorCode = {
  /** 消息或发送方会话不存在。 */
  NotFound: 'session_message.not_found',
  /** 目标会话不存在或已归档。 */
  TargetNotFound: 'session_message.target_not_found',
  /** 两个会话不属于同一项目。 */
  CrossProject: 'session_message.cross_project',
  /** 不能给自己发消息。 */
  SelfSend: 'session_message.self_send',
} as const

/** 主工作区文件读取错误码（ADR-0067 §6，`host.mainFile.read`）。 */
export const MainFileErrorCode = {
  NotFound: 'main_file.not_found',
  IsDirectory: 'main_file.is_directory',
  OutsideWorkspace: 'main_file.outside_workspace',
  Binary: 'main_file.binary',
  NotConflict: 'main_file.not_conflict',
  Unreadable: 'main_file.unreadable',
} as const

/** 网页工具错误码（M13-01，`host.web.fetch` / `host.web.search`）。 */
export const WebErrorCode = {
  InvalidUrl: 'web.invalid_url',
  BlockedUrl: 'web.blocked_url',
  FetchFailed: 'web.fetch_failed',
  Timeout: 'web.timeout',
  TooLarge: 'web.too_large',
  UnsupportedContent: 'web.unsupported_content',
  SearchNotConfigured: 'web.search_not_configured',
  SearchFailed: 'web.search_failed',
} as const

/** 计划步骤与任务清单条目的共享状态常量（对应 `PlanStepStatus` / `TaskItemUpdateStatus`）。 */
export const StepStatuses = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  DONE: 'done',
  SKIPPED: 'skipped',
} as const

/** 权限模式常量（对应 `PermissionMode`）。 */
export const PermissionModes = {
  READ_ONLY: 'read-only',
  ASK: 'ask',
  SMART_AUTO: 'smart-auto',
  AUTO: 'auto',
  FULL_ACCESS: 'full-access',
} as const

/** 审批决定常量（对应 `ApprovalDecision`）。 */
export const ApprovalDecisions = {
  ALLOW_ONCE: 'allow_once',
  ALLOW_SESSION: 'allow_session',
  ALLOW_PROJECT: 'allow_project',
  DENY: 'deny',
} as const
