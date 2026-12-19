/**
 * 5 段 Cron 解析与下次触发计算（ADR-0053）。
 *
 * - 字段顺序：分、时、日、月、周；支持 `*`、列表、范围、步进，月与周支持英文缩写。
 * - 日与周同时受限时按「任一匹配」（Vixie cron）；只限一个时按该字段匹配。
 * - 时区为系统本地时区。时间计算通过可注入的 `CronClock` 完成：生产用 `Date` 的本地
 *   读写（夏令时缺口返回 undefined 被跳过，重叠时刻只返回一次），测试可注入 UTC 或
 *   模拟夏令时的时钟，不依赖进程的 `TZ`。
 * - 纯函数、无依赖；界面预览与主进程调度共用同一套语义。
 */

export type CronField = 'minute' | 'hour' | 'dayOfMonth' | 'month' | 'dayOfWeek'

export const CronErrorCode = {
  /** 段数不是 5，或整体无法解析。 */
  InvalidExpression: 'cron.invalid_expression',
  /** 某个字段的取值、范围或步进非法。 */
  InvalidField: 'cron.invalid_field',
  /** 在搜索范围内找不到下一次触发（如 2 月 31 日）。 */
  Never: 'cron.never',
} as const
export type CronErrorCode = (typeof CronErrorCode)[keyof typeof CronErrorCode]

export class CronError extends Error {
  readonly code: CronErrorCode
  readonly field?: CronField

  constructor(code: CronErrorCode, message: string, field?: CronField) {
    super(message)
    this.name = 'CronError'
    this.code = code
    if (field !== undefined) this.field = field
  }
}

/** 本地日历时间（不含秒与毫秒）。 */
export interface CronParts {
  readonly year: number
  /** 1-12。 */
  readonly month: number
  /** 1-31。 */
  readonly day: number
  /** 0-23。 */
  readonly hour: number
  /** 0-59。 */
  readonly minute: number
}

/**
 * 本地时间适配器：把瞬时时间拆成日历字段，或把日历字段还原成瞬时时间。
 * `instant` 返回 undefined 表示该墙钟不存在（夏令时向前跳过的时刻）。
 */
export interface CronClock {
  parts(at: Date): CronParts
  instant(parts: CronParts): Date | undefined
}

export interface CronSchedule {
  /** 规范化后的原始表达式（已去首尾空白）。 */
  readonly expression: string
  readonly minutes: readonly number[]
  readonly hours: readonly number[]
  readonly daysOfMonth: readonly number[]
  readonly months: readonly number[]
  /** 0-6，周日为 0。 */
  readonly daysOfWeek: readonly number[]
  /** 日字段是否不是裸 `*`：决定日与周是否按「任一匹配」。 */
  readonly dayOfMonthRestricted: boolean
  readonly dayOfWeekRestricted: boolean
}

/** 搜索范围：10 年足够覆盖 2 月 29 日在世纪年附近的最长间隔。 */
const MAX_SEARCH_DAYS = 366 * 10
/** 预览上限，避免渲染层一次要求过多结果。 */
export const MAX_CRON_PREVIEW = 100

const MONTH_NAMES: Readonly<Record<string, number>> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
}

const WEEKDAY_NAMES: Readonly<Record<string, number>> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
}

interface FieldSpec {
  readonly name: CronField
  readonly label: string
  readonly min: number
  readonly max: number
  readonly names?: Readonly<Record<string, number>>
  /** 周字段允许 7，解析后归一为 0。 */
  readonly normalize?: (value: number) => number
}

const FIELDS: readonly FieldSpec[] = [
  { name: 'minute', label: '分', min: 0, max: 59 },
  { name: 'hour', label: '时', min: 0, max: 23 },
  { name: 'dayOfMonth', label: '日', min: 1, max: 31 },
  { name: 'month', label: '月', min: 1, max: 12, names: MONTH_NAMES },
  {
    name: 'dayOfWeek',
    label: '周',
    min: 0,
    max: 7,
    names: WEEKDAY_NAMES,
    normalize: (value) => (value === 7 ? 0 : value),
  },
]

function invalidField(spec: FieldSpec, message: string): CronError {
  return new CronError(CronErrorCode.InvalidField, `${spec.label}字段无效：${message}`, spec.name)
}

function parseValue(token: string, spec: FieldSpec): number {
  const named = spec.names?.[token.toUpperCase()]
  const value = named ?? (/^\d+$/.test(token) ? Number(token) : undefined)
  if (value === undefined) throw invalidField(spec, `无法识别 "${token}"`)
  if (value < spec.min || value > spec.max) {
    throw invalidField(spec, `取值 ${value} 超出 ${spec.min}-${spec.max}`)
  }
  return value
}

/** 解析单个字段，返回去重并升序的允许值。 */
function parseField(text: string, spec: FieldSpec): number[] {
  if (text === '') throw invalidField(spec, '为空')
  const values = new Set<number>()
  for (const part of text.split(',')) {
    if (part === '') throw invalidField(spec, '列表中有空项')
    const pieces = part.split('/')
    if (pieces.length > 2) throw invalidField(spec, `无法解析 "${part}"`)
    const rangeText = pieces[0]!
    const stepText = pieces[1]
    let step = 1
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) <= 0) {
        throw invalidField(spec, `步进 "${stepText}" 必须是正整数`)
      }
      step = Number(stepText)
    }

    let start: number
    let end: number
    if (rangeText === '*') {
      start = spec.min
      end = spec.max
    } else {
      const range = rangeText.split('-')
      if (range.length > 2) throw invalidField(spec, `无法解析 "${rangeText}"`)
      start = parseValue(range[0]!, spec)
      if (range.length === 2) {
        end = parseValue(range[1]!, spec)
        if (start > end) throw invalidField(spec, `范围 "${rangeText}" 起点大于终点`)
      } else {
        // `a/n` 从 a 到字段上限按 n 步进；单值 `a` 只取 a。
        end = stepText === undefined ? start : spec.max
      }
    }

    for (let value = start; value <= end; value += step) {
      const normalized = spec.normalize?.(value) ?? value
      values.add(normalized)
    }
  }
  if (values.size === 0) throw invalidField(spec, '没有可用取值')
  return [...values].sort((a, b) => a - b)
}

/** 解析 5 段 Cron 表达式；失败时抛 `CronError`。 */
export function parseCron(expression: string): CronSchedule {
  const normalized = expression.trim()
  const fields = normalized === '' ? [] : normalized.split(/\s+/)
  if (fields.length !== 5) {
    throw new CronError(
      CronErrorCode.InvalidExpression,
      `Cron 表达式必须是 5 段（分 时 日 月 周），实际 ${fields.length} 段`,
    )
  }
  const [minuteText, hourText, domText, monthText, dowText] = fields as [
    string,
    string,
    string,
    string,
    string,
  ]
  return {
    expression: normalized,
    minutes: parseField(minuteText, FIELDS[0]!),
    hours: parseField(hourText, FIELDS[1]!),
    daysOfMonth: parseField(domText, FIELDS[2]!),
    months: parseField(monthText, FIELDS[3]!),
    daysOfWeek: parseField(dowText, FIELDS[4]!),
    dayOfMonthRestricted: domText !== '*',
    dayOfWeekRestricted: dowText !== '*',
  }
}

/** 表达式是否合法；只用于校验与界面提示。 */
export function isValidCron(expression: string): boolean {
  try {
    parseCron(expression)
    return true
  } catch {
    return false
  }
}

/** 系统本地时区适配器。 */
export const systemCronClock: CronClock = {
  parts(at) {
    return {
      year: at.getFullYear(),
      month: at.getMonth() + 1,
      day: at.getDate(),
      hour: at.getHours(),
      minute: at.getMinutes(),
    }
  },
  instant(parts) {
    const date = new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0)
    // 夏令时缺口：构造结果会被推进到另一个墙钟，回读不一致即视为不存在。
    if (
      date.getFullYear() !== parts.year ||
      date.getMonth() + 1 !== parts.month ||
      date.getDate() !== parts.day ||
      date.getHours() !== parts.hour ||
      date.getMinutes() !== parts.minute
    ) {
      return undefined
    }
    return date
  },
}

/** 日历日；日推进只需要年、月、日。 */
type CalendarDay = Pick<CronParts, 'year' | 'month' | 'day'>

/** 日历意义上的下一天；用 UTC 做纯日历运算，不受本地夏令时影响。 */
function nextCalendarDay(parts: CalendarDay): CalendarDay {
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + 86_400_000)
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  }
}

function weekdayOf(parts: Pick<CronParts, 'year' | 'month' | 'day'>): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
}

function dayMatches(schedule: CronSchedule, parts: CalendarDay): boolean {
  if (!schedule.months.includes(parts.month)) return false
  const dom = schedule.daysOfMonth.includes(parts.day)
  const dow = schedule.daysOfWeek.includes(weekdayOf(parts))
  if (schedule.dayOfMonthRestricted && schedule.dayOfWeekRestricted) return dom || dow
  if (schedule.dayOfMonthRestricted) return dom
  if (schedule.dayOfWeekRestricted) return dow
  return true
}

/** 该瞬时时间是否匹配表达式（秒与毫秒不参与判断）。 */
export function cronMatches(
  schedule: CronSchedule | string,
  at: Date,
  clock: CronClock = systemCronClock,
): boolean {
  const parsed = typeof schedule === 'string' ? parseCron(schedule) : schedule
  const parts = clock.parts(at)
  return (
    dayMatches(parsed, parts) &&
    parsed.hours.includes(parts.hour) &&
    parsed.minutes.includes(parts.minute)
  )
}

function asDate(value: Date | number): Date {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime()))
    throw new CronError(CronErrorCode.InvalidExpression, '起始时间无效')
  return date
}

/**
 * 严格晚于 `from` 的第一个触发时间。
 * 找不到时抛 `cron.never`（例如 `0 0 31 2 *`）。
 */
export function nextCronOccurrence(
  schedule: CronSchedule | string,
  from: Date | number = new Date(),
  clock: CronClock = systemCronClock,
): Date {
  const parsed = typeof schedule === 'string' ? parseCron(schedule) : schedule
  const start = asDate(from)
  const fromMs = start.getTime()
  let day: CalendarDay = clock.parts(start)
  for (let scanned = 0; scanned < MAX_SEARCH_DAYS; scanned += 1) {
    if (dayMatches(parsed, day)) {
      for (const hour of parsed.hours) {
        for (const minute of parsed.minutes) {
          const instant = clock.instant({ ...day, hour, minute })
          if (instant !== undefined && instant.getTime() > fromMs) return instant
        }
      }
    }
    day = nextCalendarDay(day)
  }
  throw new CronError(CronErrorCode.Never, `表达式的下次触发时间超出搜索范围：${parsed.expression}`)
}

/** 未来 `count` 次触发时间，供界面预览。 */
export function nextCronOccurrences(
  schedule: CronSchedule | string,
  from: Date | number,
  count: number,
  clock: CronClock = systemCronClock,
): Date[] {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CRON_PREVIEW) {
    throw new CronError(
      CronErrorCode.InvalidExpression,
      `预览次数必须在 1-${MAX_CRON_PREVIEW} 之间`,
    )
  }
  const parsed = typeof schedule === 'string' ? parseCron(schedule) : schedule
  const runs: Date[] = []
  let cursor = asDate(from)
  for (let index = 0; index < count; index += 1) {
    const next = nextCronOccurrence(parsed, cursor, clock)
    runs.push(next)
    cursor = next
  }
  return runs
}
