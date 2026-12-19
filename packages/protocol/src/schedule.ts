/**
 * 定时任务（ADR-0053）：任务定义、计划、运行记录与输入校验。
 *
 * 任务定义与运行记录是配置数据，放在独立表；一次触发的会话过程仍以事件日志为准。
 * 这里只定义主进程与界面之间的只读/输入结构，不包含调度实现。
 */
import { z } from 'zod'
import { AgentDefinitionRef, Id, ModelRef, Timestamp } from './common.js'
import { PermissionMode } from './permissions.js'

/** 任务标题长度上限。 */
export const SCHEDULE_TITLE_MAX = 200
/** 预设 Prompt 长度上限；超过会挤占上下文，也避免把超长文本写进数据库。 */
export const SCHEDULE_PROMPT_MAX = 20_000
/** Cron 表达式长度上限（5 段，正常远小于此值）。 */
export const SCHEDULE_CRON_MAX = 200
/** 单个任务允许的定时任务总数上限。 */
export const SCHEDULE_MAX_TASKS = 200
/** 列表里每个任务最多附带多少条最近运行记录。 */
export const SCHEDULE_RECENT_RUNS = 5

const AbsolutePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => /^([A-Za-z]:[\\/]|\\\\|\/)/.test(value), {
    message: 'projectPath must be absolute',
  })

/** 计划：5 段 Cron 表达式，或一次性绝对时间。 */
export const ScheduleSpec = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cron'),
    expression: z.string().trim().min(1).max(SCHEDULE_CRON_MAX),
  }),
  z.object({
    kind: z.literal('once'),
    /** epoch 毫秒。 */
    at: Timestamp,
  }),
])
export type ScheduleSpec = z.infer<typeof ScheduleSpec>

/** 运行状态：跳过（重叠）与执行错误分开记录。 */
export const ScheduleRunStatus = z.enum([
  'running',
  'completed',
  'failed',
  'aborted',
  'skipped',
  'error',
])
export type ScheduleRunStatus = z.infer<typeof ScheduleRunStatus>

/** 一次触发（含跳过与失败）的记录。 */
export const ScheduleRun = z.object({
  runId: Id,
  taskId: Id,
  /** 本次对应的计划时间；手动运行等于触发时间。 */
  scheduledFor: Timestamp,
  /** 触发创建的会话；跳过或创建前失败时省略。 */
  sessionId: Id.optional(),
  status: ScheduleRunStatus,
  /** 失败或跳过原因，已脱敏。 */
  detail: z.string().optional(),
  startedAt: Timestamp,
  finishedAt: Timestamp.optional(),
})
export type ScheduleRun = z.infer<typeof ScheduleRun>

/** 界面看到的任务。 */
export const ScheduledTask = z.object({
  taskId: Id,
  title: z.string(),
  projectPath: z.string(),
  prompt: z.string(),
  /** 省略时使用运行默认 Agent。 */
  agent: AgentDefinitionRef.optional(),
  /** 省略时使用项目/设置默认模型。 */
  model: ModelRef.optional(),
  permissionMode: PermissionMode,
  spec: ScheduleSpec,
  enabled: z.boolean(),
  /** 是否在独立 Git worktree 中执行（默认关闭，保持向后兼容）。 */
  worktree: z.boolean().optional(),
  /** 下次触发时间；停用时省略。 */
  nextRunAt: Timestamp.optional(),
  lastRunAt: Timestamp.optional(),
  lastStatus: ScheduleRunStatus.optional(),
  lastSessionId: Id.optional(),
  runCount: z.number().int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** 最近几次运行，按开始时间倒序；列表接口附带。 */
  recentRuns: z.array(ScheduleRun).max(SCHEDULE_RECENT_RUNS).optional(),
})
export type ScheduledTask = z.infer<typeof ScheduledTask>

/** 创建任务。 */
export const ScheduledTaskCreate = z.object({
  title: z.string().trim().min(1).max(SCHEDULE_TITLE_MAX),
  projectPath: AbsolutePath,
  prompt: z.string().trim().min(1).max(SCHEDULE_PROMPT_MAX),
  spec: ScheduleSpec,
  /** 无人值守权限模式；默认只读。 */
  permissionMode: PermissionMode.default('read-only'),
  agent: AgentDefinitionRef.optional(),
  model: ModelRef.optional(),
  /** 创建后是否立即启用；默认启用。 */
  enabled: z.boolean().default(true),
  /** 是否在独立 Git worktree 中执行；省略时在主工作区运行。 */
  worktree: z.boolean().optional(),
})
export type ScheduledTaskCreate = z.infer<typeof ScheduledTaskCreate>

/** 编辑任务（整份更新；启停另有 `schedule.setEnabled`）。 */
export const ScheduledTaskUpdate = ScheduledTaskCreate.extend({ taskId: Id })
export type ScheduledTaskUpdate = z.infer<typeof ScheduledTaskUpdate>

/** 计划预览输入：与任务相同的计划结构，用于创建/编辑时显示未来几次。 */
export const SchedulePreviewInput = z.object({ spec: ScheduleSpec })
export type SchedulePreviewInput = z.infer<typeof SchedulePreviewInput>

export const SchedulePreview = z.object({
  /** 未来触发时间（epoch 毫秒），按时间升序。 */
  runs: z.array(Timestamp),
})
export type SchedulePreview = z.infer<typeof SchedulePreview>

/** 定时任务错误码（界面按当前语言翻译）。 */
export const ScheduleErrorCode = {
  NotFound: 'schedule.not_found',
  /** 计划无法解析或永远不会触发。 */
  InvalidSpec: 'schedule.invalid_spec',
  /** 一次性时间已经过去。 */
  PastOnce: 'schedule.past_once',
  /** 项目路径不是已登记项目，也未经过主进程确认。 */
  UntrustedProject: 'schedule.untrusted_project',
  /** 任务数量达到上限。 */
  TooMany: 'schedule.too_many',
  /** 服务已关闭（应用正在退出）。 */
  Closed: 'schedule.closed',
  /** 无人值守或定时会话中不允许从聊天修改任务。 */
  ChatForbidden: 'schedule.chat_forbidden',
  /** 完全访问权限需要用户明确确认。 */
  FullAccessConfirmRequired: 'schedule.full_access_confirm_required',
} as const
export type ScheduleErrorCode = (typeof ScheduleErrorCode)[keyof typeof ScheduleErrorCode]
