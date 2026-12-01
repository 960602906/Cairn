import { describe, expect, it } from 'vitest'
import {
  cronFromPreset,
  describeCron,
  formatTimeOfDay,
  parseTimeOfDay,
  presetFromCron,
  type SchedulePresetId,
} from './schedule-presets.js'

describe('schedule-presets', () => {
  it('maps daily preset to cron and back', () => {
    const expression = cronFromPreset({ preset: 'daily', time: { hour: 9, minute: 0 } })
    expect(expression).toBe('0 9 * * *')
    expect(presetFromCron(expression!)).toEqual({
      preset: 'daily',
      time: { hour: 9, minute: 0 },
    })
  })

  it('maps weekdays and hourly presets', () => {
    expect(cronFromPreset({ preset: 'weekdays', time: { hour: 9, minute: 30 } })).toBe(
      '30 9 * * 1-5',
    )
    expect(cronFromPreset({ preset: 'hourly', intervalHours: 2 })).toBe('0 */2 * * *')
    expect(presetFromCron('0 9 * * 1-5')).toEqual({
      preset: 'weekdays',
      time: { hour: 9, minute: 0 },
    })
  })

  it('falls back to custom for unrecognized cron', () => {
    expect(presetFromCron('15 10 1 * *')).toEqual({ preset: 'custom' })
  })

  it('parses time of day', () => {
    expect(parseTimeOfDay('09:00')).toEqual({ hour: 9, minute: 0 })
    expect(parseTimeOfDay('bad')).toBeUndefined()
  })

  it('describes cron in zh-CN', () => {
    expect(describeCron('0 9 * * 1-5', 'zh-CN')).toContain('工作日')
  })

  it('maps weekly-monday preset and custom hourly edge cases', () => {
    expect(cronFromPreset({ preset: 'weekly-monday', time: { hour: 8, minute: 15 } })).toBe(
      '15 8 * * 1',
    )
    expect(presetFromCron('15 8 * * 1')).toEqual({
      preset: 'weekly-monday',
      time: { hour: 8, minute: 15 },
    })
    expect(cronFromPreset({ preset: 'custom' })).toBeUndefined()
    expect(cronFromPreset({ preset: 'hourly' })).toBe('0 */1 * * *')
    expect(cronFromPreset({ preset: 'hourly', intervalHours: 1 })).toBe('0 */1 * * *')
    expect(
      cronFromPreset({
        preset: 'bogus' as SchedulePresetId,
        time: { hour: 9, minute: 0 },
      }),
    ).toBeUndefined()
    expect(describeCron('0 */2 * * *', 'en-US')).toMatch(/2/)
    expect(describeCron('0 9 * * *', 'en-US')).toMatch(/9/)
    expect(cronFromPreset({ preset: 'hourly', intervalHours: 6 })).toBe('0 */6 * * *')
    expect(cronFromPreset({ preset: 'hourly', intervalHours: 0 })).toBeUndefined()
    expect(cronFromPreset({ preset: 'hourly', intervalHours: 25 })).toBeUndefined()
    expect(cronFromPreset({ preset: 'hourly', intervalHours: 24 })).toBe('0 */24 * * *')
    expect(cronFromPreset({ preset: 'daily', time: { hour: 25, minute: 0 } })).toBeUndefined()
    expect(cronFromPreset({ preset: 'daily' })).toBeUndefined()
    expect(parseTimeOfDay('25:00')).toBeUndefined()
    expect(parseTimeOfDay('12:60')).toBeUndefined()
    expect(presetFromCron('0 9 * * 2')).toEqual({ preset: 'custom' })
    expect(presetFromCron('0 */25 * * *')).toEqual({ preset: 'custom' })
    expect(describeCron('not valid cron', 'zh-CN')).toContain('无法解析')
    expect(describeCron('not valid cron', 'en-US')).toMatch(/could not/i)
    expect(describeCron('0 9 * * *', 'en-US')).toContain('Daily')
    expect(describeCron('0 9 * * 1-5', 'en-US')).toContain('Weekdays')
    expect(describeCron('0 9 * * 1', 'en-US')).toContain('Monday')
    expect(describeCron('0 */3 * * *', 'zh-CN')).toContain('3')
    expect(describeCron('15 10 1 6 *', 'en-US')).toContain('Expression')
    expect(describeCron('15 10 1 6 *', 'zh-CN')).toContain('表达式')
    expect(describeCron('0 */1 * * *', 'en-US')).toContain('Every')
    expect(presetFromCron('0 */0 * * *')).toEqual({ preset: 'custom' })
    expect(formatTimeOfDay({ hour: 0, minute: 5 })).toBe('00:05')
  })
})
