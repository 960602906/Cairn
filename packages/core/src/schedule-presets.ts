/**
 * 定时任务计划预设（界面专用）：常用节奏与 5 段 Cron 互转，不写回协议。
 */
import { parseCron } from './cron.js'

export type SchedulePresetId = 'daily' | 'weekdays' | 'weekly-monday' | 'hourly' | 'custom'

export interface SchedulePresetTime {
  readonly hour: number
  readonly minute: number
}

export interface SchedulePresetState {
  readonly preset: SchedulePresetId
  readonly time?: SchedulePresetTime
  /** 仅 `hourly`：每隔 N 小时（整点）。 */
  readonly intervalHours?: number
}

const pad = (value: number) => String(value).padStart(2, '0')

export function cronFromPreset(state: SchedulePresetState): string | undefined {
  const { preset, time, intervalHours } = state
  if (preset === 'custom') return undefined
  if (preset === 'hourly') {
    const hours = intervalHours ?? 1
    if (!Number.isInteger(hours) || hours < 1 || hours > 24) return undefined
    return `0 */${hours} * * *`
  }
  if (time === undefined) return undefined
  const { hour, minute } = time
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined
  const base = `${minute} ${hour} * *`
  switch (preset) {
    case 'daily':
      return `${base} *`
    case 'weekdays':
      return `${base} 1-5`
    case 'weekly-monday':
      return `${base} 1`
    default:
      return undefined
  }
}

export function parseTimeOfDay(value: string): SchedulePresetTime | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined
  return { hour, minute }
}

export function formatTimeOfDay(time: SchedulePresetTime): string {
  return `${pad(time.hour)}:${pad(time.minute)}`
}

/** 从 Cron 表达式反推预设；无法识别时返回 `custom`。 */
export function presetFromCron(expression: string): SchedulePresetState {
  const trimmed = expression.trim()
  const hourly = /^0 \*\/(\d{1,2}) \* \* \*$/.exec(trimmed)
  if (hourly) {
    const intervalHours = Number(hourly[1])
    if (intervalHours >= 1 && intervalHours <= 24) {
      return { preset: 'hourly', intervalHours }
    }
  }
  const atTime = /^(\d{1,2}) (\d{1,2}) \* \* (.+)$/.exec(trimmed)
  if (atTime) {
    const minute = Number(atTime[1])
    const hour = Number(atTime[2])
    const dow = atTime[3]
    const time = { hour, minute }
    if (dow === '*') return { preset: 'daily', time }
    if (dow === '1-5') return { preset: 'weekdays', time }
    if (dow === '1') return { preset: 'weekly-monday', time }
  }
  return { preset: 'custom' }
}

export function describeCron(expression: string, locale: string): string {
  const state = presetFromCron(expression)
  if (state.preset === 'daily' && state.time) {
    return locale.startsWith('zh')
      ? `每天 ${formatTimeOfDay(state.time)}。`
      : `Daily at ${formatTimeOfDay(state.time)}.`
  }
  if (state.preset === 'weekdays' && state.time) {
    return locale.startsWith('zh')
      ? `工作日 ${formatTimeOfDay(state.time)}。`
      : `Weekdays at ${formatTimeOfDay(state.time)}.`
  }
  if (state.preset === 'weekly-monday' && state.time) {
    return locale.startsWith('zh')
      ? `每周一 ${formatTimeOfDay(state.time)}。`
      : `Every Monday at ${formatTimeOfDay(state.time)}.`
  }
  if (state.preset === 'hourly' && state.intervalHours !== undefined) {
    return locale.startsWith('zh')
      ? `每 ${state.intervalHours} 小时。`
      : `Every ${state.intervalHours} hour(s).`
  }
  try {
    parseCron(expression)
    return locale.startsWith('zh')
      ? `5 段：分 时 日 月 周。表达式：${expression.trim()}`
      : `Five fields: minute hour day month weekday. Expression: ${expression.trim()}`
  } catch {
    return locale.startsWith('zh')
      ? '无法解析当前 Cron 表达式。'
      : 'The cron expression could not be parsed.'
  }
}

export const SCHEDULE_ERROR_CODES = [
  'schedule.not_found',
  'schedule.invalid_spec',
  'schedule.past_once',
  'schedule.untrusted_project',
  'schedule.too_many',
  'schedule.closed',
  'schedule.chat_forbidden',
  'schedule.full_access_confirm_required',
] as const
