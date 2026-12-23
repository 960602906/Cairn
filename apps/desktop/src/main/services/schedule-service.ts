/**
 * 定时任务服务（ADR-0053）：应用运行期间在主进程里按计划发起无人值守会话。
 *
 * - 只为最早到期的启用任务设置一个定时器；每次触发、创建、编辑、启停与启动后都从当前
 *   时间重算 `next_run_at`，避免休眠、时钟回拨与重启造成漂移或重复。
 * - 到点后新建普通会话（与手动新建的会话一样可以继续追问），以无人值守方式发送任务的
 *   预设 Prompt；同一任务重叠时跳过，全局并发有上限。
 * - 一次性任务触发后自动停用；应用关闭期间不补跑。
 * - 不依赖 Electron：存储、会话、事件、时钟与定时器全部注入，便于单测。
 */
import { randomUUID } from 'node:crypto'
import {
  CronError,
  nextCronOccurrence,
  nextCronOccurrences,
  systemCronClock,
  type CronClock,
} from '@cairn/core'
import {
  RpcError,
  SCHEDULE_MAX_TASKS,
  ScheduleErrorCode,
  type EventEnvelope,
  type PermissionMode,
  type SchedulePreview,
  type ScheduleSpec,
  type ScheduledTask,
  type ScheduledTaskCreate,
  type ScheduledTaskUpdate,
  EventTypes,
} from '@cairn/protocol'
import type {
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  ScheduledTaskStatus,
  Storage,
} from '@cairn/storage'
import type { SessionEventService } from './event-service.js'
import type { SessionManager } from './session-manager.js'

/** `setTimeout` 的最大延迟（约 24.8 天）；更远的任务分段重新设置。 */
export const MAX_TIMER_MS = 2_147_483_647

/** 全局同时运行的定时任务上限，避免占满会话宿主名额。 */
export const DEFAULT_MAX_CONCURRENT = 2

/** 运行记录里保留的最近条数（界面展示用）。 */
const RECENT_RUNS = 5

export type ScheduleTimerHandle = unknown

export interface ScheduleServiceOptions {
  readonly storage: Pick<Storage, 'scheduledTasks' | 'projects'>
  readonly sessions: Pick<SessionManager, 'create' | 'promptScheduled' | 'isBusy'> &
    Partial<Pick<SessionManager, 'createIsolated'>>
  readonly events: Pick<SessionEventService, 'subscribe'>
  readonly now?: () => number
  readonly setTimer?: (fn: () => void, ms: number) => ScheduleTimerHandle
  readonly clearTimer?: (handle: ScheduleTimerHandle) => void
  readonly createId?: () => string
  /** 全局同时运行的定时任务上限，默认 2。 */
  readonly maxConcurrent?: number
  /** 任务总数上限，默认 `SCHEDULE_MAX_TASKS`。 */
  readonly maxTasks?: number
  /** Cron 计算使用的时间适配器；默认系统本地时区。 */
  readonly clock?: CronClock
  readonly onRunFinished?: (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => void
  readonly onChange?: () => void
  readonly onError?: (error: unknown) => void
}

export interface ScheduleService {
  /** 启动调度：清理上次遗留的运行记录、重算所有任务并设置定时器。 */
  start(): void
  /** 停止调度；之后不再触发。应用退出时调用。 */
  stop(): void
  /** 任务列表（附带最近运行记录）。 */
  list(): ScheduledTask[]
  create(input: ScheduledTaskCreate): ScheduledTask
  update(input: ScheduledTaskUpdate): ScheduledTask
  remove(taskId: string): Record<string, never>
  setEnabled(taskId: string, enabled: boolean): ScheduledTask
  /** 立即触发一次；不改变下一次计划时间。 */
  runNow(taskId: string): { sessionId?: string } | Promise<{ sessionId?: string }>
  /** 校验计划并返回未来 3 次触发时间。 */
  preview(spec: ScheduleSpec): SchedulePreview
  /** 订阅任务或运行状态变化；返回取消订阅的函数。 */
  subscribe(listener: () => void): () => void
  /** 该会话对应的任务仍在运行时的权限模式；供启动宿主时按会话应用预设。 */
  permissionPresetFor(sessionId: string): PermissionMode | undefined
  /** 该会话是否由定时任务创建（进程内记忆）：用于跳过重复通知与后台摘要。 */
  isTaskSession(sessionId: string): boolean
  /** 项目从列表移除后停用其定时任务，避免反复触发失败。 */
  disableTasksForProject(projectPath: string): void
  /** 系统从休眠恢复后重新检查已到期的任务。 */
  wake(): void
}

function detailOf(error: unknown): string {
  if (error instanceof RpcError) return `${error.code}`.slice(0, 500)
  if (error instanceof CronError) return `${error.code}: ${error.message}`.slice(0, 500)
  if (error instanceof Error) return error.message.slice(0, 500)
  return String(error).slice(0, 500)
}

function cronRpcError(error: unknown): RpcError {
  if (error instanceof CronError) {
    return new RpcError(ScheduleErrorCode.InvalidSpec, {
      reason: error.code,
      ...(error.field === undefined ? {} : { field: error.field }),
    })
  }
  return new RpcError(ScheduleErrorCode.InvalidSpec, { reason: 'unknown' })
}

interface NextPlan {
  readonly nextRunAt: number | null
  /** 省略表示不改启用状态。 */
  readonly enabled?: boolean
}

export function createScheduleService(options: ScheduleServiceOptions): ScheduleService {
  const {
    storage,
    sessions,
    events,
    now = Date.now,
    createId = randomUUID,
    clock = systemCronClock,
  } = options
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer =
    options.clearTimer ??
    ((handle: ScheduleTimerHandle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)
  const maxTasks = Math.max(1, options.maxTasks ?? SCHEDULE_MAX_TASKS)

  let started = false
  let closed = false
  let timer: ScheduleTimerHandle | undefined
  let unsubscribe: (() => void) | undefined

  /** 触发创建的会话 → 任务；用于把轮次结束映射回运行记录。 */
  const sessionTask = new Map<string, string>()
  /** 触发创建的会话 → 任务的权限模式；启动宿主时按会话读取，轮次结束后释放。 */
  const sessionPermission = new Map<string, PermissionMode>()
  /** 定时任务创建的会话（进程内记忆）；用户之后继续追问也仍算任务会话。 */
  const taskSessions = new Set<string>()
  /** 正在异步创建独立 worktree 的任务，防止重叠触发。 */
  const pendingWorktreeTasks = new Set<string>()
  /** 任务或运行状态变化的订阅者（界面推送）。 */
  const changeListeners = new Set<() => void>()

  const notifyChange = (): void => {
    for (const listener of changeListeners) {
      try {
        listener()
      } catch (error) {
        options.onError?.(error)
      }
    }
    try {
      options.onChange?.()
    } catch (error) {
      options.onError?.(error)
    }
  }

  const notifyRunFinished = (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord): void => {
    try {
      options.onRunFinished?.(run, task)
    } catch (error) {
      options.onError?.(error)
    }
  }

  const toView = (task: ScheduledTaskRecord): ScheduledTask => ({
    ...task,
    recentRuns: storage.scheduledTasks.runs.list(task.taskId, RECENT_RUNS),
  })

  function requireTask(taskId: string): ScheduledTaskRecord {
    const task = storage.scheduledTasks.get(taskId)
    if (!task) throw new RpcError(ScheduleErrorCode.NotFound, { taskId })
    return task
  }

  function requireProject(projectPath: string): void {
    const project = storage.projects.getByPath(projectPath)
    if (project === undefined || project.removedAt !== undefined) {
      throw new RpcError(ScheduleErrorCode.UntrustedProject, { projectPath })
    }
  }

  /** 校验计划并返回下一次触发时间；一次性时间必须在未来。 */
  function validateAndNext(spec: ScheduleSpec, from: number): number {
    if (spec.kind === 'once') {
      if (spec.at <= from) throw new RpcError(ScheduleErrorCode.PastOnce, { at: spec.at })
      return spec.at
    }
    try {
      return nextCronOccurrence(spec.expression, new Date(from), clock).getTime()
    } catch (error) {
      throw cronRpcError(error)
    }
  }

  /** 从 `from` 起安排下一次；一次性任务过期或被触发后停用。 */
  function planNext(task: ScheduledTaskRecord, from: number): NextPlan {
    if (!task.enabled) return { nextRunAt: null }
    if (task.spec.kind === 'once') {
      return task.spec.at > from ? { nextRunAt: task.spec.at } : { nextRunAt: null, enabled: false }
    }
    const next = nextCronOccurrence(task.spec.expression, new Date(from), clock)
    return { nextRunAt: next.getTime() }
  }

  /** 只更新调度时间，不触发。 */
  function reschedule(taskId: string): void {
    const task = storage.scheduledTasks.get(taskId)
    if (!task) return
    try {
      const plan = planNext(task, now())
      storage.scheduledTasks.update(taskId, {
        nextRunAt: plan.nextRunAt,
        ...(plan.enabled === undefined ? {} : { enabled: plan.enabled }),
      })
    } catch (error) {
      // 计划损坏（例如数据库里的表达式无效）：停用并记录，不让调度器卡住。
      try {
        storage.scheduledTasks.update(taskId, {
          enabled: false,
          nextRunAt: null,
          lastStatus: 'error',
        })
      } catch (inner) {
        options.onError?.(inner)
      }
      options.onError?.(error)
    }
  }

  function recordSkipped(
    task: ScheduledTaskRecord,
    scheduledFor: number,
    reason: 'overlap' | 'concurrency' | 'expired' | 'missed',
  ): void {
    try {
      storage.scheduledTasks.runs.create({
        runId: createId(),
        taskId: task.taskId,
        scheduledFor,
        status: 'skipped',
        detail: reason,
      })
      storage.scheduledTasks.update(task.taskId, { lastStatus: 'skipped' })
      notifyChange()
    } catch (error) {
      options.onError?.(error)
    }
  }

  function recordTriggerError(
    task: ScheduledTaskRecord,
    scheduledFor: number,
    error: unknown,
  ): void {
    try {
      const run = storage.scheduledTasks.runs.create({
        runId: createId(),
        taskId: task.taskId,
        scheduledFor,
        status: 'error',
        detail: detailOf(error),
        finishedAt: now(),
      })
      const updated = storage.scheduledTasks.update(task.taskId, {
        lastRunAt: now(),
        lastStatus: 'error',
      })
      notifyChange()
      notifyRunFinished(run, updated)
    } catch (inner) {
      options.onError?.(inner)
    }
    options.onError?.(error)
  }

  function isOverlapping(task: ScheduledTaskRecord): boolean {
    if (pendingWorktreeTasks.has(task.taskId)) return true
    if (storage.scheduledTasks.runs.activeForTask(task.taskId) !== undefined) return true
    return task.lastSessionId !== undefined && sessions.isBusy(task.lastSessionId)
  }

  function launchSessionRun(
    task: ScheduledTaskRecord,
    scheduledFor: number,
    sessionId: string,
  ): { sessionId: string; retryDeferredAfterSlot: boolean } {
    sessionPermission.set(sessionId, task.permissionMode)
    sessionTask.set(sessionId, task.taskId)
    taskSessions.add(sessionId)
    const run = storage.scheduledTasks.runs.create({
      runId: createId(),
      taskId: task.taskId,
      scheduledFor,
      sessionId,
      status: 'running',
    })
    try {
      sessions.promptScheduled(sessionId, task.prompt, task.agent)
    } catch (error) {
      storage.scheduledTasks.runs.update(run.runId, {
        status: 'error',
        detail: detailOf(error),
        finishedAt: now(),
      })
      sessionTask.delete(sessionId)
      sessionPermission.delete(sessionId)
      const current = storage.scheduledTasks.get(task.taskId) ?? task
      const updated = storage.scheduledTasks.update(task.taskId, {
        lastRunAt: now(),
        lastStatus: 'error',
        lastSessionId: sessionId,
        runCount: current.runCount + 1,
      })
      notifyChange()
      notifyRunFinished(run, updated)
      options.onError?.(error)
      return { sessionId, retryDeferredAfterSlot: true }
    }
    const current = storage.scheduledTasks.get(task.taskId) ?? task
    storage.scheduledTasks.update(task.taskId, {
      lastRunAt: now(),
      lastStatus: 'running',
      lastSessionId: sessionId,
      runCount: current.runCount + 1,
    })
    notifyChange()
    return { sessionId, retryDeferredAfterSlot: false }
  }

  async function triggerWorktree(
    task: ScheduledTaskRecord,
    scheduledFor: number,
  ): Promise<{ sessionId?: string }> {
    pendingWorktreeTasks.add(task.taskId)
    let retryDeferredAfterSlot = false
    try {
      if (!sessions.createIsolated) {
        throw new RpcError('run.unsupported')
      }
      const { sessionId } = await sessions.createIsolated({
        projectPath: task.projectPath,
        title: task.title,
        worktree: true,
        ...(task.model === undefined ? {} : { model: task.model }),
      })
      if (closed) return {}
      const launched = launchSessionRun(task, scheduledFor, sessionId)
      retryDeferredAfterSlot = launched.retryDeferredAfterSlot
      return { sessionId: launched.sessionId }
    } catch (error) {
      if (!closed) recordTriggerError(task, scheduledFor, error)
      return {}
    } finally {
      pendingWorktreeTasks.delete(task.taskId)
      if (retryDeferredAfterSlot) tryFireDeferredDue()
    }
  }

  function trigger(
    task: ScheduledTaskRecord,
    scheduledFor: number,
    manual: boolean,
  ): { sessionId?: string; concurrencyDeferred?: boolean } {
    let advanceSchedule = true
    let retryDeferredAfterSlot = false
    try {
      if (isOverlapping(task)) {
        recordSkipped(task, scheduledFor, 'overlap')
        return {}
      }
      if (storage.scheduledTasks.runs.countRunning() + pendingWorktreeTasks.size >= maxConcurrent) {
        // 全局并发已满：保留本次 `next_run_at`，等空位后再试，不记为已消费的跳过。
        advanceSchedule = false
        return { concurrencyDeferred: true }
      }
      if (task.worktree) {
        void triggerWorktree(task, scheduledFor)
        return {}
      }
      let sessionId: string
      try {
        sessionId = sessions.create({
          projectPath: task.projectPath,
          title: task.title,
          ...(task.model === undefined ? {} : { model: task.model }),
        }).sessionId
      } catch (error) {
        recordTriggerError(task, scheduledFor, error)
        return {}
      }
      const launched = launchSessionRun(task, scheduledFor, sessionId)
      retryDeferredAfterSlot = launched.retryDeferredAfterSlot
      return { sessionId: launched.sessionId }
    } finally {
      if (!manual && advanceSchedule) reschedule(task.taskId)
      if (retryDeferredAfterSlot) tryFireDeferredDue()
    }
  }

  function arm(): void {
    if (timer !== undefined) {
      clearTimer(timer)
      timer = undefined
    }
    if (!started || closed) return
    const due = storage.scheduledTasks.nextDue()
    if (due === undefined || due.nextRunAt === undefined) return
    const delay = Math.max(0, due.nextRunAt - now())
    // 到期任务因全局并发推迟时不要用 0ms 定时器空转；等运行结束或 wake() 再 fire()。
    if (delay === 0 && storage.scheduledTasks.runs.countRunning() >= maxConcurrent) return
    timer = setTimer(
      () => {
        timer = undefined
        fire()
      },
      Math.min(delay, MAX_TIMER_MS),
    )
  }

  /** 全局并发释放后，若仍有到期任务则再试（在 reschedule 之后调用）。 */
  function tryFireDeferredDue(): void {
    if (!started || closed) return
    const due = storage.scheduledTasks.nextDue()
    if (due === undefined || due.nextRunAt === undefined || due.nextRunAt > now()) return
    if (storage.scheduledTasks.runs.countRunning() >= maxConcurrent) return
    fire()
  }

  function fire(): void {
    if (!started || closed) return
    try {
      // 一次处理所有已到期的任务；`reschedule` 会把下一次推到未来，正常不会循环。
      for (let guard = 0; guard < 100; guard += 1) {
        const due = storage.scheduledTasks.nextDue()
        if (due === undefined || due.nextRunAt === undefined) break
        if (due.nextRunAt > now()) break
        const result = trigger(due, due.nextRunAt, false)
        if (result.concurrencyDeferred) break
      }
    } catch (error) {
      options.onError?.(error)
    } finally {
      arm()
    }
  }

  function handleEvents(sessionId: string, batch: readonly EventEnvelope[]): void {
    const taskId = sessionTask.get(sessionId)
    if (taskId === undefined) return
    try {
      for (const event of batch) {
        // 只看根运行：委派子运行的结束不结束整个定时任务。
        if (event.parentRunId !== undefined) continue
        let status: ScheduledTaskStatus
        let detail: string | undefined
        switch (event.type) {
          case EventTypes.TURN_COMPLETED:
            status = 'completed'
            break
          case EventTypes.TURN_FAILED:
            status = 'failed'
            detail = event.payload.error.code
            break
          case EventTypes.TURN_ABORTED:
            status = 'aborted'
            detail = event.payload.reason
            break
          case EventTypes.TURN_LIMIT_REACHED:
            status = 'failed'
            detail = `limit:${event.payload.limit}`
            break
          case EventTypes.SESSION_CRASHED:
            status = 'error'
            detail = event.payload.error.code
            break
          default:
            continue
        }
        const task = storage.scheduledTasks.get(taskId)
        if (!task) {
          sessionTask.delete(sessionId)
          sessionPermission.delete(sessionId)
          return
        }
        const run = storage.scheduledTasks.runs.activeForTask(taskId)
        if (run === undefined || run.sessionId !== sessionId) continue
        const updated = storage.scheduledTasks.runs.update(run.runId, {
          status,
          ...(detail === undefined ? {} : { detail }),
          finishedAt: now(),
        })
        const nextTask = storage.scheduledTasks.update(taskId, { lastStatus: status })
        sessionTask.delete(sessionId)
        sessionPermission.delete(sessionId)
        notifyChange()
        notifyRunFinished(updated, nextTask)
        tryFireDeferredDue()
        return
      }
    } catch (error) {
      options.onError?.(error)
    }
  }

  function disableTasksForProject(projectPath: string): void {
    let changed = false
    for (const task of storage.scheduledTasks.list()) {
      if (task.projectPath !== projectPath || !task.enabled) continue
      storage.scheduledTasks.update(task.taskId, { enabled: false, nextRunAt: null })
      changed = true
    }
    if (changed) {
      notifyChange()
      arm()
    }
  }

  return {
    start() {
      if (started || closed) return
      started = true
      try {
        storage.scheduledTasks.runs.interruptRunning()
      } catch (error) {
        options.onError?.(error)
      }
      for (const task of storage.scheduledTasks.list()) {
        try {
          // 上次退出时还在运行的任务：运行记录已由 interruptRunning 标为 error，
          // 任务自身的状态也要同步，避免界面一直显示“运行中”。
          const interrupted = task.lastStatus === 'running'
          if (!task.enabled) {
            if (task.nextRunAt !== undefined || interrupted) {
              storage.scheduledTasks.update(task.taskId, {
                nextRunAt: null,
                ...(interrupted ? { lastStatus: 'error' } : {}),
              })
            }
            continue
          }
          const startedAt = now()
          const plan = planNext(task, startedAt)
          const missedCronAt =
            task.spec.kind === 'cron' && task.nextRunAt !== undefined && task.nextRunAt <= startedAt
              ? task.nextRunAt
              : undefined
          // 应用关闭期间错过的一次性任务：先留一条“已跳过”记录，再停用（ADR-0053）。
          if (task.spec.kind === 'once' && task.spec.at <= startedAt) {
            recordSkipped(task, task.spec.at, 'expired')
          } else if (missedCronAt !== undefined) {
            // 不补跑无人值守任务，记录最近一次错过的触发点，让用户可以在设置页手动重跑。
            recordSkipped(task, missedCronAt, 'missed')
          }
          storage.scheduledTasks.update(task.taskId, {
            nextRunAt: plan.nextRunAt,
            ...(plan.enabled === undefined ? {} : { enabled: plan.enabled }),
            ...(interrupted ? { lastStatus: 'error' } : {}),
          })
        } catch (error) {
          try {
            storage.scheduledTasks.update(task.taskId, {
              enabled: false,
              nextRunAt: null,
              lastStatus: 'error',
            })
          } catch (inner) {
            options.onError?.(inner)
          }
          options.onError?.(error)
        }
      }
      unsubscribe = events.subscribe(handleEvents)
      arm()
      notifyChange()
    },

    stop() {
      if (closed) return
      closed = true
      started = false
      if (timer !== undefined) {
        clearTimer(timer)
        timer = undefined
      }
      unsubscribe?.()
      unsubscribe = undefined
      sessionTask.clear()
      sessionPermission.clear()
      taskSessions.clear()
    },

    list() {
      return storage.scheduledTasks.list().map(toView)
    },

    create(input) {
      if (closed) throw new RpcError(ScheduleErrorCode.Closed)
      if (storage.scheduledTasks.list().length >= maxTasks) {
        throw new RpcError(ScheduleErrorCode.TooMany, { max: maxTasks })
      }
      requireProject(input.projectPath)
      const nextRunAt =
        !input.enabled && input.spec.kind === 'once'
          ? undefined
          : validateAndNext(input.spec, now())
      const taskId = createId()
      const created = storage.scheduledTasks.create({
        taskId,
        title: input.title,
        projectPath: input.projectPath,
        prompt: input.prompt,
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        ...(input.model === undefined ? {} : { model: input.model }),
        permissionMode: input.permissionMode,
        spec: input.spec,
        enabled: input.enabled,
        ...(input.worktree ? { worktree: true } : {}),
        ...(input.enabled && nextRunAt !== undefined ? { nextRunAt } : {}),
      })
      notifyChange()
      arm()
      return toView(created)
    },

    update(input) {
      if (closed) throw new RpcError(ScheduleErrorCode.Closed)
      requireTask(input.taskId)
      requireProject(input.projectPath)
      const nextRunAt =
        !input.enabled && input.spec.kind === 'once' ? null : validateAndNext(input.spec, now())
      const updated = storage.scheduledTasks.update(input.taskId, {
        title: input.title,
        projectPath: input.projectPath,
        prompt: input.prompt,
        agent: input.agent ?? null,
        model: input.model ?? null,
        permissionMode: input.permissionMode,
        spec: input.spec,
        enabled: input.enabled,
        ...(input.worktree === undefined ? {} : { worktree: input.worktree }),
        nextRunAt: input.enabled ? nextRunAt : null,
      })
      notifyChange()
      arm()
      return toView(updated)
    },

    remove(taskId) {
      if (closed) throw new RpcError(ScheduleErrorCode.Closed)
      requireTask(taskId)
      storage.scheduledTasks.remove(taskId)
      notifyChange()
      arm()
      return {}
    },

    setEnabled(taskId, enabled) {
      if (closed) throw new RpcError(ScheduleErrorCode.Closed)
      const task = requireTask(taskId)
      const nextRunAt = enabled ? validateAndNext(task.spec, now()) : null
      const updated = storage.scheduledTasks.update(taskId, { enabled, nextRunAt })
      notifyChange()
      arm()
      return toView(updated)
    },

    runNow(taskId) {
      if (closed) throw new RpcError(ScheduleErrorCode.Closed)
      const task = requireTask(taskId)
      if (task.worktree) {
        if (isOverlapping(task)) {
          recordSkipped(task, now(), 'overlap')
          return {}
        }
        if (
          storage.scheduledTasks.runs.countRunning() + pendingWorktreeTasks.size >=
          maxConcurrent
        ) {
          return {}
        }
        return triggerWorktree(task, now())
      }
      return trigger(task, now(), true)
    },

    preview(spec) {
      const from = now()
      if (spec.kind === 'once') {
        if (spec.at <= from) throw new RpcError(ScheduleErrorCode.PastOnce, { at: spec.at })
        return { runs: [spec.at] }
      }
      try {
        return {
          runs: nextCronOccurrences(spec.expression, new Date(from), 3, clock).map((date) =>
            date.getTime(),
          ),
        }
      } catch (error) {
        throw cronRpcError(error)
      }
    },

    subscribe(listener) {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },

    permissionPresetFor(sessionId) {
      return sessionPermission.get(sessionId)
    },

    isTaskSession(sessionId) {
      return taskSessions.has(sessionId)
    },

    disableTasksForProject,

    wake() {
      if (!started || closed) return
      fire()
    },
  }
}
