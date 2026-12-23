import { describe, expect, it, vi, type Mock } from 'vitest'
import { CronError, CronErrorCode, type CronClock } from '@cairn/core'
import { RpcError, type EventEnvelope, type ScheduledTaskCreate } from '@cairn/protocol'
import { createMemoryStorage, type Storage } from '@cairn/storage'
import {
  DEFAULT_MAX_CONCURRENT,
  MAX_TIMER_MS,
  createScheduleService,
  type ScheduleService,
  type ScheduleTimerHandle,
} from './schedule-service.js'
import type { SessionManager } from './session-manager.js'

type SessionsDeps = Pick<SessionManager, 'create' | 'promptScheduled' | 'isBusy'>

/** 按依赖签名声明 mock，避免 `vi.fn()` 退化成 `Mock<Procedure | Constructable>` 而不可赋值。 */
type MockSessions = { readonly [K in keyof SessionsDeps]: Mock<SessionsDeps[K]> }

const utc: CronClock = {
  parts: (at) => ({
    year: at.getUTCFullYear(),
    month: at.getUTCMonth() + 1,
    day: at.getUTCDate(),
    hour: at.getUTCHours(),
    minute: at.getUTCMinutes(),
  }),
  instant: (parts) =>
    new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0)),
}

const at = (iso: string) => Date.parse(iso)

interface Harness {
  readonly storage: Storage
  readonly service: ScheduleService
  readonly sessions: MockSessions
  readonly timers: { fn: () => void; ms: number }[]
  readonly changes: ReturnType<typeof vi.fn>
  readonly finished: ReturnType<typeof vi.fn>
  readonly errors: ReturnType<typeof vi.fn>
  readonly now: { value: number }
  readonly listener: {
    current: ((sessionId: string, events: readonly EventEnvelope[]) => void) | undefined
  }
  fireLatest(): void
}

function harness(
  options: {
    maxConcurrent?: number
    maxTasks?: number
    onChange?: () => void
    onRunFinished?: (run: unknown, task: unknown) => void
    onError?: (error: unknown) => void
    clock?: CronClock
  } = {},
): Harness {
  const now = { value: at('2026-12-01T08:00:00Z') }
  const storage = createMemoryStorage({ now: () => now.value })
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
  let sessionCounter = 0
  let idCounter = 0
  const sessions: MockSessions = {
    create: vi.fn(() => ({ sessionId: `s${++sessionCounter}` })),
    promptScheduled: vi.fn(() => ({ messageId: 'm1' })),
    isBusy: vi.fn(() => false),
  }
  const timers: { fn: () => void; ms: number }[] = []
  const listener: Harness['listener'] = { current: undefined }
  const changes = vi.fn()
  const finished = vi.fn()
  const errors = vi.fn()
  const service = createScheduleService({
    storage,
    sessions,
    events: {
      subscribe: (fn) => {
        listener.current = fn
        return () => {
          listener.current = undefined
        }
      },
    },
    now: () => now.value,
    setTimer: (fn, ms) => {
      const handle = { fn, ms }
      timers.push(handle)
      return handle
    },
    clearTimer: (_handle: ScheduleTimerHandle) => {},
    createId: () => `id${++idCounter}`,
    clock: options.clock ?? utc,
    ...(options.maxConcurrent === undefined ? {} : { maxConcurrent: options.maxConcurrent }),
    ...(options.maxTasks === undefined ? {} : { maxTasks: options.maxTasks }),
    onChange: options.onChange ?? changes,
    onRunFinished: options.onRunFinished ?? finished,
    onError: options.onError ?? errors,
  })
  return {
    storage,
    service,
    sessions,
    timers,
    changes,
    finished,
    errors,
    now,
    listener,
    fireLatest() {
      const timer = timers[timers.length - 1]
      if (!timer) throw new Error('没有定时器')
      timer.fn()
    },
  }
}

function cronTask(overrides: Partial<ScheduledTaskCreate> = {}): ScheduledTaskCreate {
  return {
    title: '每日整理',
    projectPath: '/work/demo',
    prompt: '整理昨天的提交',
    spec: { kind: 'cron', expression: '0 9 * * *' },
    permissionMode: 'read-only',
    enabled: true,
    ...overrides,
  }
}

function doneEvent(): EventEnvelope {
  return { type: 'turn.completed', parentRunId: undefined, payload: { durationMs: 1 } } as never
}

function failedEvent(): EventEnvelope {
  return {
    type: 'turn.failed',
    parentRunId: undefined,
    payload: { error: { code: 'boom' } },
  } as never
}

describe('createScheduleService', () => {
  it('创建时校验项目并计算下次触发时间', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    expect(task.nextRunAt).toBe(at('2026-12-01T09:00:00Z'))
    expect(h.storage.scheduledTasks.get(task.taskId)?.spec).toEqual({
      kind: 'cron',
      expression: '0 9 * * *',
    })
  })

  it('拒绝未登记项目、过去的一次性时间与非法 Cron', () => {
    const h = harness()
    expect(() => h.service.create(cronTask({ projectPath: '/nowhere' }))).toThrow(
      expect.objectContaining({ code: 'schedule.untrusted_project' }),
    )
    expect(() =>
      h.service.create(cronTask({ spec: { kind: 'once', at: at('2026-12-01T07:00:00Z') } })),
    ).toThrow(expect.objectContaining({ code: 'schedule.past_once' }))
    expect(() =>
      h.service.create(cronTask({ spec: { kind: 'cron', expression: '60 * * * *' } })),
    ).toThrow(expect.objectContaining({ code: 'schedule.invalid_spec' }))
  })

  it('start 计算最早任务并设置定时器', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    const timer = h.timers[h.timers.length - 1]
    expect(timer?.ms).toBe(60 * 60 * 1000)
    expect(h.storage.scheduledTasks.get(task.taskId)?.nextRunAt).toBe(at('2026-12-01T09:00:00Z'))
  })

  it('超过 setTimeout 上限的远任务分段等待', () => {
    const h = harness()
    const far = h.now.value + 30 * 24 * 60 * 60 * 1000
    h.service.create(cronTask({ spec: { kind: 'once', at: far } }))
    h.service.start()
    expect(h.timers[h.timers.length - 1]?.ms).toBe(MAX_TIMER_MS)

    // 第一段定时器到点但任务还没到期：重新计算剩余时间。
    h.now.value += MAX_TIMER_MS
    h.fireLatest()
    expect(h.timers).toHaveLength(2)
    expect(h.timers[1]?.ms).toBe(far - h.now.value)
  })

  it('一次触发处理多个同时到期的任务', () => {
    const h = harness({ maxConcurrent: 2 })
    h.service.create(cronTask({ title: 'A' }))
    h.service.create(cronTask({ title: 'B' }))
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(2)
  })

  it('到点新建普通会话、发送 Prompt 并更新状态', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()

    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectPath: '/work/demo', title: '每日整理' }),
    )
    expect(h.sessions.promptScheduled).toHaveBeenCalledWith('s1', '整理昨天的提交', undefined)
    const stored = h.storage.scheduledTasks.get(task.taskId)!
    expect(stored).toMatchObject({
      lastStatus: 'running',
      lastSessionId: 's1',
      runCount: 1,
      nextRunAt: at('2026-12-02T09:00:00Z'),
    })
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
      status: 'running',
      sessionId: 's1',
      scheduledFor: at('2026-12-01T09:00:00Z'),
    })
    expect(h.service.permissionPresetFor('s1')).toBe('read-only')
    expect(h.service.isTaskSession('s1')).toBe(true)
  })

  it('轮次结束后把运行记录置为完成并释放权限映射', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    h.listener.current?.('s1', [doneEvent()])
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
      status: 'completed',
    })
    expect(h.storage.scheduledTasks.get(task.taskId)?.lastStatus).toBe('completed')
    expect(h.service.permissionPresetFor('s1')).toBeUndefined()
    // 用户之后仍可以继续追问这个会话，任务会话标记在进程内保留。
    expect(h.service.isTaskSession('s1')).toBe(true)
    expect(h.finished).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'completed' }),
      expect.objectContaining({ taskId: task.taskId }),
    )
  })

  it('忽略委派子运行的结束事件', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    h.listener.current?.('s1', [{ ...doneEvent(), parentRunId: 'child' } as never])
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]?.status).toBe('running')
    h.listener.current?.('s1', [doneEvent()])
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]?.status).toBe('completed')
  })

  it('轮次失败时记录 failed 与错误码', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    h.listener.current?.('s1', [failedEvent()])
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
      status: 'failed',
      detail: 'boom',
    })
    expect(h.storage.scheduledTasks.get(task.taskId)?.lastStatus).toBe('failed')
  })

  it('同一任务重叠时跳过', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.storage.scheduledTasks.runs.create({
      runId: 'run-active',
      taskId: task.taskId,
      scheduledFor: at('2026-12-01T09:00:00Z'),
      status: 'running',
    })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
      status: 'skipped',
      detail: 'overlap',
    })
    expect(h.storage.scheduledTasks.get(task.taskId)?.lastStatus).toBe('skipped')
  })

  it('运行一次遇到重叠也跳过', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.storage.scheduledTasks.runs.create({
      runId: 'run-active',
      taskId: task.taskId,
      scheduledFor: at('2026-12-01T08:30:00Z'),
      status: 'running',
    })
    h.service.runNow(task.taskId)
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
    expect(
      h.storage.scheduledTasks.runs
        .list(task.taskId)
        .some((run) => run.status === 'skipped' && run.detail === 'overlap'),
    ).toBe(true)
  })

  it('全局并发上限：超出的任务保留本次触发，空位后再跑', () => {
    const h = harness({ maxConcurrent: 1 })
    const first = h.service.create(cronTask({ title: 'A' }))
    const second = h.service.create(cronTask({ title: 'B' }))
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    expect(h.storage.scheduledTasks.runs.list(first.taskId)[0]?.status).toBe('running')
    expect(h.storage.scheduledTasks.runs.list(second.taskId)).toHaveLength(0)
    expect(h.storage.scheduledTasks.get(second.taskId)?.nextRunAt).toBe(at('2026-12-01T09:00:00Z'))
    h.listener.current?.('s1', [doneEvent()])
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(2)
    expect(h.storage.scheduledTasks.runs.list(second.taskId)[0]?.status).toBe('running')
    expect(DEFAULT_MAX_CONCURRENT).toBe(2)
  })

  it('一次性任务触发后自动停用', () => {
    const h = harness()
    const when = at('2026-12-01T09:00:00Z')
    const task = h.service.create(cronTask({ spec: { kind: 'once', at: when } }))
    h.service.start()
    h.now.value = when
    h.fireLatest()
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    const stored = h.storage.scheduledTasks.get(task.taskId)!
    expect(stored.enabled).toBe(false)
    expect(stored.nextRunAt).toBeUndefined()
  })

  it('停用的一次性任务过期后不能再启用', () => {
    const h = harness()
    const when = at('2026-12-01T09:00:00Z')
    const task = h.service.create(cronTask({ spec: { kind: 'once', at: when } }))
    h.service.setEnabled(task.taskId, false)
    h.now.value = when + 1
    expect(() => h.service.setEnabled(task.taskId, true)).toThrow(
      expect.objectContaining({ code: 'schedule.past_once' }),
    )
  })

  it('启动时不补跑错过的一次性任务，直接停用', () => {
    const h = harness()
    const task = h.service.create(
      cronTask({ spec: { kind: 'once', at: at('2026-12-01T09:00:00Z') } }),
    )
    // 模拟应用在触发点之后才启动：不补跑，直接停用。
    h.now.value = at('2026-12-01T10:00:00Z')
    h.service.start()
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
    const stored = h.storage.scheduledTasks.get(task.taskId)!
    expect(stored.enabled).toBe(false)
    expect(stored.nextRunAt).toBeUndefined()
    // 不补跑，但要留下“已跳过”的运行记录，方便用户知道任务错过了一次。
    expect(stored.lastStatus).toBe('skipped')
    expect(h.storage.scheduledTasks.runs.list(task.taskId)).toMatchObject([
      { status: 'skipped', detail: 'expired', scheduledFor: at('2026-12-01T09:00:00Z') },
    ])
  })

  it('启动时不补跑错过的 Cron 触发', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.now.value = at('2026-12-01T10:00:00Z')
    h.service.start()
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
    expect(h.storage.scheduledTasks.get(task.taskId)).toMatchObject({
      nextRunAt: at('2026-12-02T09:00:00Z'),
      lastStatus: 'skipped',
      runCount: 0,
    })
    expect(h.storage.scheduledTasks.runs.list(task.taskId)).toMatchObject([
      {
        status: 'skipped',
        detail: 'missed',
        scheduledFor: at('2026-12-01T09:00:00Z'),
      },
    ])
  })

  it('运行一次不改变下一次计划时间', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    const before = h.storage.scheduledTasks.get(task.taskId)?.nextRunAt
    h.now.value = at('2026-12-01T10:00:00Z')
    h.service.runNow(task.taskId)
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    expect(h.storage.scheduledTasks.get(task.taskId)?.nextRunAt).toBe(before)
  })

  it('运行一次可以在停用状态下触发', () => {
    const h = harness()
    const task = h.service.create(cronTask({ enabled: false }))
    h.service.start()
    h.service.runNow(task.taskId)
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    const stored = h.storage.scheduledTasks.get(task.taskId)!
    expect(stored.enabled).toBe(false)
    expect(stored.nextRunAt).toBeUndefined()
  })

  it('预览未来 3 次并报告非法计划', () => {
    const h = harness()
    const preview = h.service.preview({ kind: 'cron', expression: '0 9 * * *' })
    expect(preview.runs).toEqual([
      at('2026-12-01T09:00:00Z'),
      at('2026-12-02T09:00:00Z'),
      at('2026-12-03T09:00:00Z'),
    ])
    expect(() => h.service.preview({ kind: 'once', at: at('2026-12-01T07:00:00Z') })).toThrow(
      expect.objectContaining({ code: 'schedule.past_once' }),
    )
  })

  it('预览一次性任务返回该时间', () => {
    const h = harness()
    const when = at('2026-12-01T09:00:00Z')
    expect(h.service.preview({ kind: 'once', at: when })).toEqual({ runs: [when] })
  })

  it('预览非法 Cron 时带上出错字段', () => {
    const h = harness()
    try {
      h.service.preview({ kind: 'cron', expression: '60 * * * *' })
      throw new Error('expected preview to throw')
    } catch (error) {
      expect(error).toMatchObject({
        code: 'schedule.invalid_spec',
        params: { field: expect.any(String) },
      })
    }
    // 段数错误没有具体字段，仍返回 invalid_spec。
    expect(() => h.service.preview({ kind: 'cron', expression: '* * *' })).toThrow(
      expect.objectContaining({ code: 'schedule.invalid_spec' }),
    )
  })

  it('未知任务返回 not_found', () => {
    const h = harness()
    expect(() => h.service.runNow('missing')).toThrow(
      expect.objectContaining({ code: 'schedule.not_found' }),
    )
  })

  it('创建时保存 Agent 与模型，并支持停用', () => {
    const h = harness()
    const task = h.service.create(
      cronTask({
        agent: { id: 'a1', version: 1 },
        model: { providerId: 'p1', modelId: 'm1' },
        enabled: false,
      }),
    )
    expect(task.agent).toEqual({ id: 'a1', version: 1 })
    expect(task.model).toEqual({ providerId: 'p1', modelId: 'm1' })
    expect(task.nextRunAt).toBeUndefined()

    const updated = h.service.update({
      ...cronTask({ title: '清空可选字段' }),
      taskId: task.taskId,
    })
    expect(updated.agent).toBeUndefined()
    expect(updated.model).toBeUndefined()
  })

  it('启动时清理停用任务遗留的下次运行时间', () => {
    const h = harness()
    const task = h.service.create(cronTask({ enabled: false }))
    h.storage.scheduledTasks.update(task.taskId, { nextRunAt: 123 })
    h.service.start()
    expect(h.storage.scheduledTasks.get(task.taskId)?.nextRunAt).toBeUndefined()
  })

  it('忽略非结束事件与已完成会话的后续事件', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    h.listener.current?.('s1', [
      { type: 'message.user', parentRunId: undefined, payload: {} } as never,
    ])
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]?.status).toBe('running')
    h.listener.current?.('s1', [doneEvent()])
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]?.status).toBe('completed')
    // 已结束的会话再收到事件时没有活动运行，直接忽略。
    h.listener.current?.('s1', [doneEvent()])
  })

  it('启动时第二次更新也失败时仍转交 onError', () => {
    const h = harness()
    h.service.create(cronTask())
    vi.spyOn(h.storage.scheduledTasks, 'update').mockImplementation(() => {
      throw new Error('update')
    })
    h.service.start()
    expect(h.errors).toHaveBeenCalled()
  })

  it('start/stop 可重复调用且空列表不设置定时器', () => {
    const h = harness()
    h.service.start()
    h.service.start()
    expect(h.timers).toHaveLength(0)
    h.service.stop()
    h.service.stop()
  })

  it('事件更新运行记录失败时转交 onError', () => {
    const h = harness()
    h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    vi.spyOn(h.storage.scheduledTasks.runs, 'update').mockImplementationOnce(() => {
      throw new Error('event-update')
    })
    h.listener.current?.('s1', [doneEvent()])
    expect(h.errors).toHaveBeenCalled()
  })

  it('计划损坏且停用更新也失败时转交 onError', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.storage.scheduledTasks.update(task.taskId, {
      spec: { kind: 'cron', expression: '60 * * * *' },
      nextRunAt: at('2026-12-01T09:00:00Z'),
    })
    const update = h.storage.scheduledTasks.update
    vi.spyOn(h.storage.scheduledTasks, 'update')
      .mockImplementationOnce((taskId, patch) => update(taskId, patch))
      .mockImplementationOnce(() => {
        throw new Error('reschedule-update')
      })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.errors).toHaveBeenCalled()
  })

  it('触发后任务被停用则不再安排下一次', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.sessions.promptScheduled.mockImplementationOnce(() => {
      h.storage.scheduledTasks.update(task.taskId, { enabled: false })
      return { messageId: 'm' }
    })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.storage.scheduledTasks.get(task.taskId)).toMatchObject({ enabled: false })
    expect(h.storage.scheduledTasks.get(task.taskId)?.nextRunAt).toBeUndefined()
  })

  it('触发时把任务的模型传给新会话', () => {
    const h = harness()
    h.service.create(cronTask({ model: { providerId: 'p1', modelId: 'm1' } }))
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ model: { providerId: 'p1', modelId: 'm1' } }),
    )
  })

  it('运行中任务被删除时用快照收尾', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.sessions.promptScheduled.mockImplementationOnce(() => {
      h.storage.scheduledTasks.remove(task.taskId)
      return { messageId: 'm' }
    })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.errors).toHaveBeenCalled()
  })

  it('Prompt 失败且任务快照缺失时仍记录错误', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    vi.spyOn(h.storage.scheduledTasks, 'get').mockImplementationOnce(() => undefined)
    h.sessions.promptScheduled.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
      status: 'error',
      detail: 'boom',
    })
  })

  it('活动运行缺失时忽略结束事件', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    const run = h.storage.scheduledTasks.runs.activeForTask(task.taskId)!
    h.storage.scheduledTasks.runs.update(run.runId, {
      status: 'completed',
      finishedAt: h.now.value,
    })
    h.listener.current?.('s1', [doneEvent()])
    expect(h.storage.scheduledTasks.runs.get(run.runId)?.status).toBe('completed')
  })

  it('启动时停用且上次运行中的任务同步错误状态', () => {
    const h = harness()
    const task = h.service.create(cronTask({ enabled: false }))
    h.storage.scheduledTasks.update(task.taskId, {
      lastStatus: 'running',
      nextRunAt: 123,
    })
    h.service.start()
    expect(h.storage.scheduledTasks.get(task.taskId)).toMatchObject({
      lastStatus: 'error',
      enabled: false,
    })
    expect(h.storage.scheduledTasks.get(task.taskId)?.nextRunAt).toBeUndefined()
  })

  it('更新为停用会清空下次运行时间', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    const updated = h.service.update({
      ...cronTask(),
      taskId: task.taskId,
      enabled: false,
    })
    expect(updated.enabled).toBe(false)
    expect(updated.nextRunAt).toBeUndefined()
  })

  it('更新时非法计划不会覆盖原任务', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    expect(() =>
      h.service.update({
        ...cronTask(),
        taskId: task.taskId,
        spec: { kind: 'cron', expression: '60 * * * *' },
      }),
    ).toThrow(expect.objectContaining({ code: 'schedule.invalid_spec' }))
    expect(h.storage.scheduledTasks.get(task.taskId)?.spec).toEqual({
      kind: 'cron',
      expression: '0 9 * * *',
    })
  })

  it('stop 后取消订阅与定时器', () => {
    const h = harness()
    h.service.create(cronTask())
    h.service.start()
    h.service.stop()
    expect(h.listener.current).toBeUndefined()
    expect(() => h.service.create(cronTask())).toThrow(
      expect.objectContaining({ code: 'schedule.closed' }),
    )
  })

  it('stop 后到点不再触发', () => {
    const h = harness()
    h.service.create(cronTask())
    h.service.start()
    h.service.stop()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
  })

  it('Prompt 发送失败时记录错误并保留会话', () => {
    const h = harness()
    h.sessions.promptScheduled.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
      status: 'error',
      sessionId: 's1',
      detail: 'boom',
    })
    expect(h.storage.scheduledTasks.get(task.taskId)?.lastStatus).toBe('error')
    expect(h.errors).toHaveBeenCalled()
  })

  it('创建会话失败时记录错误且不发送 Prompt', () => {
    const h = harness()
    h.sessions.create.mockImplementationOnce(() => {
      throw new Error('no-slot')
    })
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
    const run = h.storage.scheduledTasks.runs.list(task.taskId)[0]!
    expect(run).toMatchObject({ status: 'error', detail: 'no-slot' })
    expect(run.sessionId).toBeUndefined()
    expect(h.storage.scheduledTasks.get(task.taskId)?.lastStatus).toBe('error')
  })

  it('启动时中断上次遗留的运行记录', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.storage.scheduledTasks.runs.create({
      runId: 'stale',
      taskId: task.taskId,
      scheduledFor: at('2026-12-01T07:00:00Z'),
      status: 'running',
    })
    h.service.start()
    expect(h.storage.scheduledTasks.runs.get('stale')).toMatchObject({
      status: 'error',
      detail: 'interrupted',
    })
  })

  it('启动时把遗留任务的运行状态从 running 改为 error', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.storage.scheduledTasks.update(task.taskId, {
      lastStatus: 'running',
      lastSessionId: 's0',
    })
    h.storage.scheduledTasks.runs.create({
      runId: 'stale',
      taskId: task.taskId,
      scheduledFor: at('2026-12-01T07:00:00Z'),
      sessionId: 's0',
      status: 'running',
    })
    h.service.start()
    expect(h.storage.scheduledTasks.get(task.taskId)?.lastStatus).toBe('error')
  })

  it('上次会话仍忙碌时视为重叠', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.storage.scheduledTasks.update(task.taskId, { lastSessionId: 's0' })
    h.sessions.isBusy.mockReturnValue(true)
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).not.toHaveBeenCalled()
    expect(
      h.storage.scheduledTasks.runs
        .list(task.taskId)
        .some((run) => run.status === 'skipped' && run.detail === 'overlap'),
    ).toBe(true)
  })

  it('把中止、限额与崩溃事件映射为运行状态', () => {
    const cases = [
      [
        { type: 'turn.aborted', parentRunId: undefined, payload: { reason: 'user' } },
        'aborted',
        'user',
      ],
      [
        { type: 'turn.limit_reached', parentRunId: undefined, payload: { limit: 'tokens' } },
        'failed',
        'limit:tokens',
      ],
      [
        {
          type: 'session.crashed',
          parentRunId: undefined,
          payload: { error: { code: 'crash' } },
        },
        'error',
        'crash',
      ],
    ] as const
    for (const [event, status, detail] of cases) {
      const h = harness()
      const task = h.service.create(cronTask())
      h.service.start()
      h.now.value = at('2026-12-01T09:00:00Z')
      h.fireLatest()
      h.listener.current?.('s1', [event as never])
      expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]).toMatchObject({
        status,
        detail,
      })
    }
  })

  it('任务被删除后忽略后续事件并清理会话映射', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    h.storage.scheduledTasks.remove(task.taskId)
    h.listener.current?.('s1', [doneEvent()])
    expect(h.service.permissionPresetFor('s1')).toBeUndefined()
  })

  it('通知监听器抛错时转交 onError', () => {
    const h = harness()
    const unsubscribe = h.service.subscribe(() => {
      throw new Error('listener')
    })
    h.service.create(cronTask())
    expect(h.errors).toHaveBeenCalled()
    unsubscribe()
  })

  it('onChange 抛错时转交 onError', () => {
    const h = harness({
      onChange: () => {
        throw new Error('on-change')
      },
    })
    h.service.create(cronTask())
    expect(h.errors).toHaveBeenCalled()
  })

  it('onRunFinished 抛错时转交 onError', () => {
    const h = harness({
      onRunFinished: () => {
        throw new Error('finished')
      },
    })
    h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    h.listener.current?.('s1', [doneEvent()])
    expect(h.errors).toHaveBeenCalled()
  })

  it('记录跳过失败时转交 onError', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.storage.scheduledTasks.runs.create({
      runId: 'active',
      taskId: task.taskId,
      scheduledFor: at('2026-12-01T08:30:00Z'),
      status: 'running',
    })
    vi.spyOn(h.storage.scheduledTasks.runs, 'create').mockImplementationOnce(() => {
      throw new Error('skip-store')
    })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.errors).toHaveBeenCalled()
  })

  it('记录触发失败失败时转交 onError', () => {
    const h = harness()
    h.sessions.create.mockImplementationOnce(() => {
      throw new Error('no-slot')
    })
    vi.spyOn(h.storage.scheduledTasks.runs, 'create').mockImplementationOnce(() => {
      throw new Error('error-store')
    })
    h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.errors).toHaveBeenCalled()
  })

  it('计划损坏时停用任务并转交 onError', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.storage.scheduledTasks.update(task.taskId, {
      spec: { kind: 'cron', expression: '60 * * * *' },
      nextRunAt: at('2026-12-01T09:00:00Z'),
    })
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.storage.scheduledTasks.get(task.taskId)).toMatchObject({
      enabled: false,
      lastStatus: 'error',
    })
    expect(h.errors).toHaveBeenCalled()
  })

  it('运行错误按 RpcError、CronError 与字符串脱敏', () => {
    const cases: readonly [unknown, string][] = [
      [new RpcError('run.busy'), 'run.busy'],
      [new CronError(CronErrorCode.Never, 'never'), 'cron.never: never'],
      ['boom', 'boom'],
    ]
    for (const [thrown, detail] of cases) {
      const h = harness()
      h.sessions.promptScheduled.mockImplementationOnce(() => {
        throw thrown
      })
      const task = h.service.create(cronTask())
      h.service.start()
      h.now.value = at('2026-12-01T09:00:00Z')
      h.fireLatest()
      expect(h.storage.scheduledTasks.runs.list(task.taskId)[0]?.detail).toBe(detail)
    }
  })

  it('启动时中断运行记录失败不阻塞调度', () => {
    const h = harness()
    vi.spyOn(h.storage.scheduledTasks.runs, 'interruptRunning').mockImplementationOnce(() => {
      throw new Error('interrupt')
    })
    h.service.start()
    expect(h.errors).toHaveBeenCalled()
  })

  it('启动时更新任务失败会停用并转交 onError', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    vi.spyOn(h.storage.scheduledTasks, 'update').mockImplementationOnce(() => {
      throw new Error('update')
    })
    h.service.start()
    expect(h.errors).toHaveBeenCalled()
    expect(h.storage.scheduledTasks.get(task.taskId)?.enabled).toBe(false)
  })

  it('触发循环读取 nextDue 失败时转交 onError', () => {
    const h = harness()
    h.service.create(cronTask())
    h.service.start()
    vi.spyOn(h.storage.scheduledTasks, 'nextDue').mockImplementationOnce(() => {
      throw new Error('due')
    })
    h.fireLatest()
    expect(h.errors).toHaveBeenCalled()
  })

  it('新建任务会重设定时器', () => {
    const h = harness()
    h.service.create(cronTask())
    h.service.start()
    const before = h.timers.length
    h.service.create(cronTask({ title: '第二个' }))
    expect(h.timers.length).toBe(before + 1)
  })

  it('更新与删除任务', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    const updated = h.service.update({ ...cronTask({ title: '新标题' }), taskId: task.taskId })
    expect(updated.title).toBe('新标题')
    expect(h.service.list()).toHaveLength(1)
    h.service.remove(task.taskId)
    expect(h.storage.scheduledTasks.get(task.taskId)).toBeUndefined()
    expect(h.service.list()).toHaveLength(0)
  })

  it('stop 后所有变更入口都返回 closed', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.stop()
    const closed = expect.objectContaining({ code: 'schedule.closed' })
    expect(() => h.service.update({ ...cronTask(), taskId: task.taskId })).toThrow(closed)
    expect(() => h.service.remove(task.taskId)).toThrow(closed)
    expect(() => h.service.setEnabled(task.taskId, false)).toThrow(closed)
    expect(() => h.service.runNow(task.taskId)).toThrow(closed)
  })

  it('非 Cron 错误在预览时报告 unknown', () => {
    const h = harness()
    const service = createScheduleService({
      storage: h.storage,
      sessions: h.sessions,
      events: { subscribe: () => () => undefined },
      clock: {
        parts: () => {
          throw new Error('clock')
        },
        instant: () => undefined,
      },
    })
    expect(() => service.preview({ kind: 'cron', expression: '* * * * *' })).toThrow(
      expect.objectContaining({ code: 'schedule.invalid_spec' }),
    )
  })

  it('使用默认定时器并在 stop 时清理', () => {
    vi.useFakeTimers()
    try {
      const storage = createMemoryStorage({ now: () => at('2026-12-01T08:00:00Z') })
      storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
      const service = createScheduleService({
        storage,
        sessions: {
          create: vi.fn(() => ({ sessionId: 's1' })),
          promptScheduled: vi.fn(() => ({ messageId: 'm1' })),
          isBusy: vi.fn(() => false),
        },
        events: { subscribe: () => () => undefined },
        now: () => at('2026-12-01T08:00:00Z'),
        clock: utc,
      })
      service.create(cronTask())
      service.start()
      expect(vi.getTimerCount()).toBe(1)
      service.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('任务数量有上限', () => {
    const h = harness({ maxTasks: 1 })
    h.service.create(cronTask())
    expect(() => h.service.create(cronTask({ title: '第二个' }))).toThrow(
      expect.objectContaining({ code: 'schedule.too_many' }),
    )
  })

  it('项目移除后停用其定时任务', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    expect(h.storage.scheduledTasks.get(task.taskId)?.enabled).toBe(true)
    h.service.disableTasksForProject('/work/demo')
    const stored = h.storage.scheduledTasks.get(task.taskId)!
    expect(stored.enabled).toBe(false)
    expect(stored.nextRunAt).toBeUndefined()
  })

  it('已移除项目不能再用于新建或编辑任务', () => {
    const h = harness()
    h.storage.projects.remove('p1')
    expect(() => h.service.create(cronTask())).toThrow(
      expect.objectContaining({ code: 'schedule.untrusted_project' }),
    )
    const task = h.storage.scheduledTasks.create({
      taskId: 'legacy',
      title: '遗留',
      projectPath: '/work/demo',
      prompt: 'x',
      permissionMode: 'read-only',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: true,
      nextRunAt: at('2026-12-02T09:00:00Z'),
    })
    expect(() =>
      h.service.update({
        taskId: task.taskId,
        title: task.title,
        projectPath: task.projectPath,
        prompt: task.prompt,
        permissionMode: task.permissionMode,
        spec: task.spec,
        enabled: true,
      }),
    ).toThrow(expect.objectContaining({ code: 'schedule.untrusted_project' }))
  })

  it('wake 会触发已到期的任务', () => {
    const h = harness()
    const task = h.service.create(cronTask())
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.service.wake()
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    expect(h.storage.scheduledTasks.get(task.taskId)?.nextRunAt).toBe(at('2026-12-02T09:00:00Z'))
  })

  it('并发推迟后不以 0ms 定时器空转，空位后仍执行', () => {
    const h = harness({ maxConcurrent: 1 })
    h.service.create(cronTask({ title: 'A' }))
    h.service.create(cronTask({ title: 'B' }))
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.fireLatest()
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    const zeroTimers = () => h.timers.filter((entry) => entry.ms === 0).length
    expect(zeroTimers()).toBe(0)
    h.fireLatest()
    expect(zeroTimers()).toBe(0)
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(1)
    h.listener.current?.('s1', [doneEvent()])
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(2)
  })

  it('首个任务 Prompt 失败释放名额后同轮仍执行推迟任务', () => {
    const h = harness({ maxConcurrent: 1 })
    h.service.create(cronTask({ title: 'A' }))
    h.service.create(cronTask({ title: 'B' }))
    h.service.start()
    h.now.value = at('2026-12-01T09:00:00Z')
    h.sessions.promptScheduled
      .mockImplementationOnce(() => {
        throw new Error('prompt-boom')
      })
      .mockImplementation(() => ({ messageId: 'm2' }))
    h.fireLatest()
    expect(h.sessions.promptScheduled).toHaveBeenCalledTimes(2)
  })

  it('已停用的一次性任务即使时间已过也允许创建与编辑', () => {
    const h = harness()
    const pastAt = at('2026-11-01T09:00:00Z')
    const created = h.service.create({
      title: '历史一次性',
      projectPath: '/work/demo',
      prompt: '检查',
      permissionMode: 'read-only',
      spec: { kind: 'once', at: pastAt },
      enabled: false,
    })
    expect(created.enabled).toBe(false)
    expect(created.nextRunAt).toBeUndefined()

    const updated = h.service.update({
      taskId: created.taskId,
      title: '改名后',
      projectPath: '/work/demo',
      prompt: '检查',
      permissionMode: 'read-only',
      spec: { kind: 'once', at: pastAt },
      enabled: false,
    })
    expect(updated.title).toBe('改名后')
    expect(updated.nextRunAt).toBeUndefined()
  })

  it('worktree 任务通过 createIsolated 创建独立工作区并发起运行', async () => {
    const h = harness()
    const createIsolated = vi.fn(async () => ({ sessionId: 'isolated-1' }))
    ;(h.sessions as { createIsolated?: typeof createIsolated }).createIsolated = createIsolated

    const created = h.service.create({
      title: '隔离任务',
      projectPath: '/work/demo',
      prompt: '检查重构',
      permissionMode: 'auto',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: true,
      worktree: true,
    })
    expect(created.worktree).toBe(true)

    const result = await h.service.runNow(created.taskId)
    expect(result).toEqual({ sessionId: 'isolated-1' })
    expect(createIsolated).toHaveBeenCalledWith({
      projectPath: '/work/demo',
      title: '隔离任务',
      worktree: true,
    })
    expect(h.sessions.promptScheduled).toHaveBeenCalledWith('isolated-1', '检查重构', undefined)

    // 正在异步创建 worktree 时再次 runNow 应视为 overlap 并跳过
    let resolvePending!: (val: { sessionId: string }) => void
    createIsolated.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve
        }),
    )
    const task2 = h.service.create({
      title: '并发隔离测试',
      projectPath: '/work/demo',
      prompt: '检查',
      permissionMode: 'auto',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: true,
      worktree: true,
    })
    const first = h.service.runNow(task2.taskId)
    expect(h.service.runNow(task2.taskId)).toEqual({})
    resolvePending({ sessionId: 'isolated-2' })
    expect(await first).toEqual({ sessionId: 'isolated-2' })
  })

  it('worktree 任务在 createIsolated 缺失或失败时记录 error 运行记录', async () => {
    const h = harness()
    const created = h.service.create({
      title: '缺少隔离实现',
      projectPath: '/work/demo',
      prompt: '检查',
      permissionMode: 'read-only',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: false,
      worktree: true,
    })
    const res = await h.service.runNow(created.taskId)
    expect(res).toEqual({})
    const listed = h.service.list().find((t) => t.taskId === created.taskId)
    expect(listed?.lastStatus).toBe('error')

    // createIsolated 抛出异常且任务带 model 时也记录 error
    const withModel = h.service.create({
      title: '带模型隔离失败',
      projectPath: '/work/demo',
      prompt: '检查',
      permissionMode: 'read-only',
      model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: false,
      worktree: true,
    })
    ;(h.sessions as { createIsolated?: () => Promise<never> }).createIsolated = async () => {
      throw new Error('git worktree failed')
    }
    expect(await h.service.runNow(withModel.taskId)).toEqual({})
    expect(h.service.list().find((t) => t.taskId === withModel.taskId)?.lastStatus).toBe('error')
  })

  it('worktree 任务支持定时器触发并遵守全局并发上限', async () => {
    const h = harness({ maxConcurrent: 1 })
    const createIsolated = vi.fn(async () => ({ sessionId: 'isolated-timer-1' }))
    ;(h.sessions as { createIsolated?: typeof createIsolated }).createIsolated = createIsolated

    const dueAt = at('2026-12-01T10:00:00Z')
    h.service.create({
      title: '定时隔离',
      projectPath: '/work/demo',
      prompt: '巡检',
      permissionMode: 'read-only',
      spec: { kind: 'once', at: dueAt },
      enabled: true,
      worktree: true,
    })
    const blocked = h.service.create({
      title: '并发被限',
      projectPath: '/work/demo',
      prompt: '巡检2',
      permissionMode: 'read-only',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: false,
      worktree: true,
    })

    h.service.start()
    h.now.value = dueAt
    h.fireLatest()
    await vi.waitFor(() => expect(createIsolated).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(h.sessions.promptScheduled).toHaveBeenCalledWith(
        'isolated-timer-1',
        '巡检',
        undefined,
      ),
    )

    // 全局并发已满时 runNow(worktree) 返回空对象不触发
    expect(h.service.runNow(blocked.taskId)).toEqual({})
  })
})
