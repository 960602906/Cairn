/**
 * 定时任务（ADR-0053）：读取任务列表，并把创建、编辑、启停、运行一次与计划预览转成 IPC。
 *
 * 列表变化由主进程推送 `schedule.changed`，`session-store.ts` 订阅后重新读取；表单操作返回
 * `Outcome`，错误就地显示，不写全局 `error`。
 */
import type { ScheduleSpec, ScheduledTaskCreate, ScheduledTaskUpdate } from '@cairn/protocol'
import { toError } from './helpers.js'
import type { Outcome, SessionActions, SliceContext } from './types.js'

export type ScheduleActionKeys =
  | 'refreshSchedule'
  | 'createSchedule'
  | 'updateSchedule'
  | 'removeSchedule'
  | 'setScheduleEnabled'
  | 'runScheduleNow'
  | 'previewSchedule'

export function createScheduleSlice({
  api,
  set,
  get,
  run,
}: SliceContext): Pick<SessionActions, ScheduleActionKeys> {
  const outcome = async <T>(action: () => Promise<T>): Promise<Outcome<T>> => {
    try {
      return { ok: true, result: await action() }
    } catch (error) {
      return { ok: false, error: toError(error) }
    }
  }

  return {
    async refreshSchedule() {
      const result = await run(() => api.request('schedule.list', {}))
      if (result) set({ schedule: result.tasks, scheduleLoaded: true })
      else set({ scheduleLoaded: true })
    },

    async createSchedule(input: ScheduledTaskCreate) {
      const result = await outcome(() => api.request('schedule.create', input))
      if (result.ok) await get().refreshSchedule()
      return result
    },

    async updateSchedule(input: ScheduledTaskUpdate) {
      const result = await outcome(() => api.request('schedule.update', input))
      if (result.ok) await get().refreshSchedule()
      return result
    },

    async removeSchedule(taskId) {
      const result = await outcome(async () => {
        await api.request('schedule.remove', { taskId })
      })
      if (result.ok) await get().refreshSchedule()
      return result
    },

    async setScheduleEnabled(taskId, enabled) {
      const result = await outcome(() => api.request('schedule.setEnabled', { taskId, enabled }))
      if (result.ok) await get().refreshSchedule()
      return result
    },

    async runScheduleNow(taskId) {
      const result = await outcome(() => api.request('schedule.runNow', { taskId }))
      if (result.ok) await get().refreshSchedule()
      return result
    },

    async previewSchedule(spec: ScheduleSpec) {
      return outcome(() => api.request('schedule.preview', { spec }))
    },
  }
}
