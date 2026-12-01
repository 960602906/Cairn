import { describe, expect, it } from 'vitest'
import {
  CronErrorCode,
  MAX_CRON_PREVIEW,
  cronMatches,
  isValidCron,
  nextCronOccurrence,
  nextCronOccurrences,
  parseCron,
  systemCronClock,
  type CronClock,
} from './cron.js'

/** 用 UTC 作为「本地时间」的确定性时钟，测试不依赖进程 TZ。 */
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

const at = (iso: string) => new Date(iso)
const iso = (date: Date) => date.toISOString()

/** 暴力逐分钟扫描，作为 next 计算的交叉验证。 */
function bruteNext(expression: string, from: Date): Date {
  const schedule = parseCron(expression)
  let cursor = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000
  for (let index = 0; index < 600_000; index += 1, cursor += 60_000) {
    const candidate = new Date(cursor)
    if (cronMatches(schedule, candidate, utc)) return candidate
  }
  throw new Error(`没有找到下一次：${expression}`)
}

describe('parseCron', () => {
  it('解析通配符', () => {
    const schedule = parseCron('* * * * *')
    expect(schedule.minutes).toHaveLength(60)
    expect(schedule.hours).toHaveLength(24)
    expect(schedule.daysOfMonth).toHaveLength(31)
    expect(schedule.months).toHaveLength(12)
    expect(schedule.daysOfWeek).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(schedule.dayOfMonthRestricted).toBe(false)
    expect(schedule.dayOfWeekRestricted).toBe(false)
  })

  it('解析列表、范围与步进', () => {
    const schedule = parseCron('*/15 9-17 * * 1-5')
    expect(schedule.minutes).toEqual([0, 15, 30, 45])
    expect(schedule.hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect(schedule.daysOfWeek).toEqual([1, 2, 3, 4, 5])
    expect(schedule.dayOfMonthRestricted).toBe(false)
    expect(schedule.dayOfWeekRestricted).toBe(true)
  })

  it('支持月与周的英文缩写', () => {
    const schedule = parseCron('0 9 * JAN-MAR MON-FRI')
    expect(schedule.months).toEqual([1, 2, 3])
    expect(schedule.daysOfWeek).toEqual([1, 2, 3, 4, 5])
  })

  it('周字段的 7 等价周日', () => {
    expect(parseCron('0 0 * * 7').daysOfWeek).toEqual([0])
    expect(parseCron('0 0 * * 0-7').daysOfWeek).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('单值加步进从该值到上限', () => {
    expect(parseCron('5/15 * * * *').minutes).toEqual([5, 20, 35, 50])
    expect(parseCron('0 0 1-31/10 * *').daysOfMonth).toEqual([1, 11, 21, 31])
  })

  it('列表去重并升序', () => {
    expect(parseCron('10,5,10 * * * *').minutes).toEqual([5, 10])
  })

  it('拒绝非法表达式', () => {
    for (const expression of [
      '',
      '* * * *',
      '* * * * * *',
      '60 * * * *',
      '* 24 * * *',
      '0 0 0 * *',
      '0 0 * 13 *',
      '*/0 * * * *',
      '*/x * * * *',
      '*/1/2 * * * *',
      '0 0 1-2-3 * *',
      '0 0 * * 1,,2',
      '5-1 * * * *',
      '0 0 * * 8',
      '0 0 ? * *',
      '0 0 L * *',
      '0 0 * * MONDAY',
    ]) {
      expect(() => parseCron(expression), expression).toThrow()
      expect(isValidCron(expression), expression).toBe(false)
    }
  })

  it('错误带字段与错误码', () => {
    try {
      parseCron('60 * * * *')
      throw new Error('应当抛错')
    } catch (error) {
      expect(error).toMatchObject({
        code: CronErrorCode.InvalidField,
        field: 'minute',
      })
    }
    expect(() => parseCron('* * * *')).toThrow(/5 段/)
  })
})

describe('nextCronOccurrence', () => {
  it('返回严格晚于起始时间的第一分钟', () => {
    expect(iso(nextCronOccurrence('0 9 * * *', at('2026-12-01T08:00:00Z'), utc))).toBe(
      '2026-12-01T09:00:00.000Z',
    )
    expect(iso(nextCronOccurrence('0 9 * * *', at('2026-12-01T09:00:00Z'), utc))).toBe(
      '2026-12-02T09:00:00.000Z',
    )
  })

  it('跨月与跨年', () => {
    expect(iso(nextCronOccurrence('0 0 1 * *', at('2026-12-15T12:00:00Z'), utc))).toBe(
      '2027-01-01T00:00:00.000Z',
    )
  })

  it('月末与世纪闰年', () => {
    expect(iso(nextCronOccurrence('0 0 31 * *', at('2026-02-01T00:00:00Z'), utc))).toBe(
      '2026-03-31T00:00:00.000Z',
    )
    // 2100 不是闰年，2096 之后的下一个 2 月 29 日是 2104。
    expect(iso(nextCronOccurrence('0 0 29 2 *', at('2097-03-01T00:00:00Z'), utc))).toBe(
      '2104-02-29T00:00:00.000Z',
    )
  })

  it('闰年 2 月 29 日', () => {
    expect(iso(nextCronOccurrence('0 0 29 2 *', at('2025-01-01T00:00:00Z'), utc))).toBe(
      '2028-02-29T00:00:00.000Z',
    )
  })

  it('永远不触发的表达式报 cron.never', () => {
    expect(() => nextCronOccurrence('0 0 31 2 *', at('2026-01-01T00:00:00Z'), utc)).toThrow(
      expect.objectContaining({ code: CronErrorCode.Never }),
    )
  })

  it('与逐分钟暴力扫描结果一致', () => {
    const cases: readonly [string, string][] = [
      ['*/7 9-10 * * *', '2026-12-01T09:03:00Z'],
      ['0 0 13 * 5', '2026-12-01T00:00:00Z'],
      ['15 3 * * 0', '2026-12-01T00:00:00Z'],
      ['0 12 1,15 * *', '2026-12-02T12:00:00Z'],
      ['30 6 * JAN,FEB *', '2026-12-20T00:00:00Z'],
    ]
    for (const [expression, from] of cases) {
      const expected = bruteNext(expression, at(from))
      const actual = nextCronOccurrence(expression, at(from), utc)
      expect(iso(actual), expression).toBe(iso(expected))
    }
  })

  it('日与周同时受限时任一匹配', () => {
    const schedule = parseCron('0 0 13 * 5')
    // 2026-12-13 是周日，2026-12-04 是周五；从 12-01 起应先命中周五。
    const next = nextCronOccurrence(schedule, at('2026-12-01T00:00:00Z'), utc)
    expect(iso(next)).toBe('2026-12-04T00:00:00.000Z')
  })

  it('跳过夏令时缺口（注入的时钟里 3 月 8 日 02:30 不存在）', () => {
    const gap: CronClock = {
      parts: utc.parts,
      instant: (parts) =>
        parts.month === 3 && parts.day === 8 && parts.hour === 2 && parts.minute === 30
          ? undefined
          : utc.instant(parts),
    }
    expect(iso(nextCronOccurrence('30 2 * * *', at('2026-03-07T03:00:00Z'), gap))).toBe(
      '2026-03-09T02:30:00.000Z',
    )
  })

  it('夏令时重叠时刻只返回一次', () => {
    // 模拟回拨：本地 11 月 1 日 01:30 对应 05:30Z 与 06:30Z 两个瞬时。
    const first = at('2026-11-01T05:30:00Z')
    const second = at('2026-11-01T06:30:00Z').getTime()
    const overlap: CronClock = {
      parts: (instant) => {
        if (instant.getTime() === second) {
          return { year: 2026, month: 11, day: 1, hour: 1, minute: 30 }
        }
        const shifted = new Date(instant.getTime() - 4 * 60 * 60 * 1000)
        return {
          year: shifted.getUTCFullYear(),
          month: shifted.getUTCMonth() + 1,
          day: shifted.getUTCDate(),
          hour: shifted.getUTCHours(),
          minute: shifted.getUTCMinutes(),
        }
      },
      instant: (parts) =>
        new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour + 4, parts.minute)),
    }
    // 第一次 01:30 之后直接到第二天，不重复跑重叠的第二次。
    expect(iso(nextCronOccurrence('30 1 * * *', first, overlap))).toBe('2026-11-02T05:30:00.000Z')
  })

  it('起始时间无效时报错', () => {
    expect(() => nextCronOccurrence('* * * * *', new Date('not-a-date'), utc)).toThrow(
      expect.objectContaining({ code: CronErrorCode.InvalidExpression }),
    )
  })

  it('接受 epoch 毫秒作为起始时间', () => {
    const from = Date.parse('2026-12-01T08:00:00Z')
    expect(iso(nextCronOccurrence('0 9 * * *', from, utc))).toBe('2026-12-01T09:00:00.000Z')
  })

  it('系统时钟拆分与还原本地时间', () => {
    const local = new Date(2026, 11, 1, 9, 30, 0, 0)
    expect(systemCronClock.parts(local)).toEqual({
      year: 2026,
      month: 12,
      day: 1,
      hour: 9,
      minute: 30,
    })
    expect(
      systemCronClock.instant({ year: 2026, month: 12, day: 1, hour: 9, minute: 30 })?.getTime(),
    ).toBe(local.getTime())
  })

  it('系统时钟在夏令时缺口返回 undefined', () => {
    const previous = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      expect(
        systemCronClock.instant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }),
      ).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })
})

describe('nextCronOccurrences', () => {
  it('返回未来 N 次', () => {
    const runs = nextCronOccurrences('0 0 * * *', at('2026-12-01T12:00:00Z'), 3, utc)
    expect(runs.map(iso)).toEqual([
      '2026-12-02T00:00:00.000Z',
      '2026-12-03T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
    ])
  })

  it('预览次数有上限', () => {
    expect(() => nextCronOccurrences('0 0 * * *', at('2026-12-01T12:00:00Z'), 0, utc)).toThrow()
    expect(() =>
      nextCronOccurrences('0 0 * * *', at('2026-12-01T12:00:00Z'), MAX_CRON_PREVIEW + 1, utc),
    ).toThrow()
  })

  it('允许预览到上限次数', () => {
    expect(
      nextCronOccurrences('* * * * *', at('2026-12-01T00:00:00Z'), MAX_CRON_PREVIEW, utc),
    ).toHaveLength(MAX_CRON_PREVIEW)
  })

  it('接受已解析的 CronSchedule 对象', () => {
    expect(
      nextCronOccurrences(parseCron('0 9 * * *'), at('2026-12-01T08:00:00Z'), 2, utc).map(iso),
    ).toEqual(['2026-12-01T09:00:00.000Z', '2026-12-02T09:00:00.000Z'])
  })
})

describe('cronMatches', () => {
  it('匹配分钟、小时、日、月、周', () => {
    const schedule = parseCron('30 9 * * 2')
    expect(cronMatches(schedule, at('2026-12-01T09:30:00Z'), utc)).toBe(true)
    expect(cronMatches(schedule, at('2026-12-01T09:31:00Z'), utc)).toBe(false)
    // 2026-12-01 是周二
    expect(cronMatches(schedule, at('2026-12-01T09:30:00Z'), utc)).toBe(true)
    expect(cronMatches(schedule, at('2026-12-02T09:30:00Z'), utc)).toBe(false)
  })

  it('秒与毫秒不参与匹配', () => {
    expect(cronMatches('0 9 * * *', at('2026-12-01T09:00:59.999Z'), utc)).toBe(true)
  })
})
