/** 定时任务存储类型（ADR-0053，M11-06 从 types.ts 拆出）。 */
import type { AgentDefinitionRef, ModelRef, PermissionMode } from '@cairn/protocol'

// ---------- 定时任务（ADR-0053） ----------

export type ScheduledTaskStatus =
  'running' | 'completed' | 'failed' | 'aborted' | 'skipped' | 'error'

/** 计划：Cron 表达式或一次性绝对时间（epoch 毫秒）。 */
export type ScheduledTaskSpec =
  | { readonly kind: 'cron'; readonly expression: string }
  | { readonly kind: 'once'; readonly at: number }

export interface ScheduledTaskRecord {
  readonly taskId: string
  readonly title: string
  readonly projectPath: string
  readonly prompt: string
  readonly agent?: AgentDefinitionRef
  readonly model?: ModelRef
  readonly permissionMode: PermissionMode
  readonly spec: ScheduledTaskSpec
  readonly enabled: boolean
  readonly worktree?: boolean
  /** 下次触发时间；停用时省略。 */
  readonly nextRunAt?: number
  readonly lastRunAt?: number
  readonly lastStatus?: ScheduledTaskStatus
  readonly lastSessionId?: string
  readonly runCount: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateScheduledTaskInput {
  readonly taskId: string
  readonly title: string
  readonly projectPath: string
  readonly prompt: string
  readonly agent?: AgentDefinitionRef
  readonly model?: ModelRef
  readonly permissionMode: PermissionMode
  readonly spec: ScheduledTaskSpec
  readonly enabled: boolean
  readonly worktree?: boolean
  readonly nextRunAt?: number
}

export interface UpdateScheduledTaskInput {
  readonly title?: string
  readonly projectPath?: string
  readonly prompt?: string
  /** `null` 清除。 */
  readonly agent?: AgentDefinitionRef | null
  readonly model?: ModelRef | null
  readonly permissionMode?: PermissionMode
  readonly spec?: ScheduledTaskSpec
  readonly enabled?: boolean
  readonly worktree?: boolean
  /** `null` 清除下次运行时间。 */
  readonly nextRunAt?: number | null
  readonly lastRunAt?: number
  readonly lastStatus?: ScheduledTaskStatus
  readonly lastSessionId?: string
  readonly runCount?: number
}

export interface ScheduledTaskRunRecord {
  readonly runId: string
  readonly taskId: string
  /** 本次对应的计划时间；手动运行等于触发时间。 */
  readonly scheduledFor: number
  readonly sessionId?: string
  readonly status: ScheduledTaskStatus
  readonly detail?: string
  readonly startedAt: number
  readonly finishedAt?: number
}

export interface CreateScheduledTaskRunInput {
  readonly runId: string
  readonly taskId: string
  readonly scheduledFor: number
  readonly sessionId?: string
  readonly status: ScheduledTaskStatus
  readonly detail?: string
  readonly finishedAt?: number
}

export interface UpdateScheduledTaskRunInput {
  readonly status?: ScheduledTaskStatus
  readonly sessionId?: string
  /** `null` 清除说明。 */
  readonly detail?: string | null
  readonly finishedAt?: number
}

export interface ScheduledTaskStore {
  /** 按创建时间倒序。 */
  list(): ScheduledTaskRecord[]
  get(taskId: string): ScheduledTaskRecord | undefined
  /** 启用且设置了下次运行时间的任务中最早的一个；调度器据此设置定时器。 */
  nextDue(): ScheduledTaskRecord | undefined
  /** id 重复时报 `storage.conflict`。 */
  create(input: CreateScheduledTaskInput): ScheduledTaskRecord
  /** 不存在时报 `storage.not_found`。 */
  update(taskId: string, patch: UpdateScheduledTaskInput): ScheduledTaskRecord
  /** 同时删除运行记录；不存在时报 `storage.not_found`。 */
  remove(taskId: string): void
  readonly runs: {
    create(input: CreateScheduledTaskRunInput): ScheduledTaskRunRecord
    /** 不存在时报 `storage.not_found`。 */
    update(runId: string, patch: UpdateScheduledTaskRunInput): ScheduledTaskRunRecord
    get(runId: string): ScheduledTaskRunRecord | undefined
    /** 新的在前。 */
    list(taskId: string, limit?: number): ScheduledTaskRunRecord[]
    /** 该任务仍在运行的最新记录。 */
    activeForTask(taskId: string): ScheduledTaskRunRecord | undefined
    /** 全部运行中的记录数（用于全局并发上限）。 */
    countRunning(): number
    /** 应用启动时把上次遗留的运行中记录标记为失败，返回处理数量。 */
    interruptRunning(): number
  }
}
