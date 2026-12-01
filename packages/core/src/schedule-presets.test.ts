import { describe, expect, it } from 'vitest'
import {
  cronFromPreset,
  describeCron,
  parseTimeOfDay,
  presetFromCron,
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
})