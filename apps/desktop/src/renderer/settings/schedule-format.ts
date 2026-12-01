/**
 * 定时任务展示辅助：人话计划、错误码翻译与预览时间格式。
 */
import type { TFunction } from 'i18next'
import {
  cronFromPreset,
  describeCron,
  formatTimeOfDay,
  parseTimeOfDay,
  presetFromCron,
  type SchedulePresetId,
  type SchedulePresetState,
} from '@cairn/core'
import type { ScheduleSpec, ScheduledTask } from '@cairn/protocol'

const SCHEDULE_ERROR_KEYS = new Set([
  'schedule.not_found',
  'schedule.invalid_spec',
  'schedule.past_once',
  'schedule.untrusted_project',
  'schedule.too_many',
  'schedule.closed',
  'schedule.chat_forbidden',
  'schedule.full_access_confirm_required',
])

export function translateScheduleError(t: TFunction<'settings'>, code: string): string {
  if (SCHEDULE_ERROR_KEYS.has(code))
    return t(`scheduled.errors.${code}` as 'scheduled.errors.schedule.not_found')
  return code
}

export function humanScheduleSummary(
  task: ScheduledTask,
  t: TFunction<'settings'>,
  locale: string,
  onceTime?: string,
): string {
  if (task.spec.kind === 'once') {
    return onceTime === undefined
      ? t('scheduled.onceSummary', { time: '' })
      : t('scheduled.onceSummaryShort', { time: onceTime })
  }
  const state = presetFromCron(task.spec.expression)
  if (state.preset === 'daily' && state.time) {
    return t('scheduled.human.daily', { time: formatTimeOfDay(state.time) })
  }
  if (state.preset === 'weekdays' && state.time) {
    return t('scheduled.human.weekdays', { time: formatTimeOfDay(state.time) })
  }
  if (state.preset === 'weekly-monday' && state.time) {
    return t('scheduled.human.weeklyMonday', { time: formatTimeOfDay(state.time) })
  }
  if (state.preset === 'hourly' && state.intervalHours !== undefined) {
    return t('scheduled.human.hourly', { count: state.intervalHours })
  }
  return t('scheduled.human.custom', { expression: task.spec.expression })
}

export function buildSpecFromUi(
  kind: 'cron' | 'once',
  preset: SchedulePresetState,
  customExpression: string,
  onceDate: string,
  onceTime: string,
): ScheduleSpec | undefined {
  if (kind === 'once') {
    if (onceDate === '' || onceTime === '') return undefined
    const time = parseTimeOfDay(onceTime)
    if (!time) return undefined
    const [year, month, day] = onceDate.split('-').map(Number)
    if (!year || !month || !day) return undefined
    const at = new Date(year, month - 1, day, time.hour, time.minute).getTime()
    if (!Number.isFinite(at)) return undefined
    return { kind: 'once', at }
  }
  if (preset.preset === 'custom') {
    const trimmed = customExpression.trim()
    return trimmed === '' ? undefined : { kind: 'cron', expression: trimmed }
  }
  const expression = cronFromPreset(preset)
  return expression === undefined ? undefined : { kind: 'cron', expression }
}

export function presetOptions(t: TFunction<'settings'>): readonly {
  value: SchedulePresetId
  label: string
}[] {
  return [
    { value: 'daily', label: t('scheduled.form.preset.daily') },
    { value: 'weekdays', label: t('scheduled.form.preset.weekdays') },
    { value: 'weekly-monday', label: t('scheduled.form.preset.weeklyMonday') },
    { value: 'hourly', label: t('scheduled.form.preset.hourly') },
    { value: 'custom', label: t('scheduled.form.preset.custom') },
  ]
}

export function formatCompactRunTime(ms: number, locale: string, now = Date.now()): string {
  const date = new Date(ms)
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const target = new Date(ms)
  target.setHours(0, 0, 0, 0)
  const dayDelta = Math.round((target.getTime() - start.getTime()) / 86_400_000)
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date)
  if (locale.startsWith('zh')) {
    if (dayDelta === 0) return `今天 ${time}`
    if (dayDelta === 1) return `明天 ${time}`
    if (dayDelta === 2) return `后天 ${time}`
    if (dayDelta > 2 && dayDelta < 7) {
      const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date)
      return `${weekday} ${time}`
    }
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  }
  if (dayDelta === 0) return `Today ${time}`
  if (dayDelta === 1) return `Tomorrow ${time}`
  if (dayDelta > 1 && dayDelta < 7) {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date)
    return `${weekday} ${time}`
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

export function describeCronForForm(expression: string, locale: string): string {
  return describeCron(expression, locale)
}
