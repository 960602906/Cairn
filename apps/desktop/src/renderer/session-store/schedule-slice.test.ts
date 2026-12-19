import { describe, expect, it, vi } from 'vitest'
import type { ScheduledTask, ScheduledTaskCreate, ScheduleSpec } from '@cairn/protocol'
import { createScheduleSlice } from './schedule-slice.js'
import type { SliceContext } from './types.js'

const task: ScheduledTask = {
  taskId: 't1',
  title: '每日整理',
  projectPath: '/work',
  prompt: '整理提交',
  permissionMode: 'read-only',
  spec: { kind: 'cron', expression: '0 9 * * *' },
  enabled: true,
  runCount: 0,
  createdAt: 1,
  updatedAt: 1,
}

const input: ScheduledTaskCreate = {
  title: '每日整理',
  projectPath: '/work',
  prompt: '整理提交',
  spec: { kind: 'cron', expression: '0 9 * * *' },
  permissionMode: 'read-only',
  enabled: true,
}

function setup() {
  const request = vi.fn()
  const refreshSchedule = vi.fn(async () => undefined)
  const set = vi.fn()
  const get = vi.fn(() => ({ refreshSchedule }))
  const run = vi.fn(async (action: () => Promise<unknown>) => {
    try {
      return await action()
    } catch {
      return undefined
    }
  })
  const slice = createScheduleSlice({
    api: { request } as unknown as SliceContext['api'],
    set: set as unknown as SliceContext['set'],
    get: get as unknown as SliceContext['get'],
    run: run as unknown as SliceContext['run'],
    setAwaiting: vi.fn(),
  })
  return { slice, request, refreshSchedule, set, run }
}

describe('createScheduleSlice（ADR-0053）', () => {
  it('刷新成功写入任务列表并结束 loading', async () => {
    const { slice, request, set } = setup()
    request.mockResolvedValueOnce({ tasks: [task] })
    await slice.refreshSchedule()
    expect(request).toHaveBeenCalledWith('schedule.list', {})
    expect(set).toHaveBeenCalledWith({ schedule: [task], scheduleLoaded: true })
  })

  it('刷新失败也结束 loading，避免界面一直转圈', async () => {
    const { slice, request, set } = setup()
    request.mockRejectedValueOnce(new Error('offline'))
    await slice.refreshSchedule()
    expect(set).toHaveBeenCalledWith({ scheduleLoaded: true })
  })

  it('创建成功后刷新列表', async () => {
    const { slice, request, refreshSchedule } = setup()
    request.mockResolvedValueOnce(task)
    await expect(slice.createSchedule(input)).resolves.toEqual({ ok: true, result: task })
    expect(request).toHaveBeenCalledWith('schedule.create', input)
    expect(refreshSchedule).toHaveBeenCalled()
  })

  it('创建失败返回错误且不刷新', async () => {
    const { slice, request, refreshSchedule } = setup()
    request.mockRejectedValueOnce(new Error('invalid'))
    const result = await slice.createSchedule(input)
    expect(result.ok).toBe(false)
    expect(refreshSchedule).not.toHaveBeenCalled()
  })

  it('更新、删除、启停与运行一次调用对应 IPC 并刷新', async () => {
    const { slice, request, refreshSchedule } = setup()
    request.mockResolvedValue(task)

    await slice.updateSchedule({ ...input, taskId: 't1' })
    expect(request).toHaveBeenCalledWith('schedule.update', { ...input, taskId: 't1' })

    await slice.removeSchedule('t1')
    expect(request).toHaveBeenCalledWith('schedule.remove', { taskId: 't1' })

    await slice.setScheduleEnabled('t1', false)
    expect(request).toHaveBeenCalledWith('schedule.setEnabled', {
      taskId: 't1',
      enabled: false,
    })

    await slice.runScheduleNow('t1')
    expect(request).toHaveBeenCalledWith('schedule.runNow', { taskId: 't1' })
    expect(refreshSchedule).toHaveBeenCalledTimes(4)
  })

  it('删除失败返回错误且不刷新', async () => {
    const { slice, request, refreshSchedule } = setup()
    request.mockRejectedValueOnce(new Error('not found'))
    const result = await slice.removeSchedule('t1')
    expect(result.ok).toBe(false)
    expect(refreshSchedule).not.toHaveBeenCalled()
  })

  it('更新、启停与运行一次失败返回错误且不刷新', async () => {
    const { slice, request, refreshSchedule } = setup()
    const calls = [
      () => slice.updateSchedule({ ...input, taskId: 't1' }),
      () => slice.setScheduleEnabled('t1', false),
      () => slice.runScheduleNow('t1'),
    ]
    for (const call of calls) {
      request.mockRejectedValueOnce(new Error('fail'))
      const result = await call()
      expect(result.ok).toBe(false)
    }
    expect(refreshSchedule).not.toHaveBeenCalled()
  })

  it('预览成功与失败都返回 Outcome，且不刷新列表', async () => {
    const { slice, request, refreshSchedule } = setup()
    const spec: ScheduleSpec = { kind: 'once', at: 10 }
    request.mockResolvedValueOnce({ runs: [10] })
    await expect(slice.previewSchedule(spec)).resolves.toEqual({
      ok: true,
      result: { runs: [10] },
    })
    expect(request).toHaveBeenCalledWith('schedule.preview', { spec })

    request.mockRejectedValueOnce(new Error('past'))
    const failed = await slice.previewSchedule(spec)
    expect(failed.ok).toBe(false)
    expect(refreshSchedule).not.toHaveBeenCalled()
  })
})
