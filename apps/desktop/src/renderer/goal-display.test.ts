import { describe, expect, it } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  formatGoalBarElapsed,
  formatGoalDuration,
  GOAL_DETAIL_KEYS,
  goalDetailText,
} from './goal-display.js'

const zh = createI18n('zh-CN').getFixedT('zh-CN', 'session')
const en = createI18n('en-US').getFixedT('en-US', 'session')

describe('goalDetailText', () => {
  it('translates known detail codes and hides unknown machine codes', () => {
    const t = (key: string) => key
    expect(goalDetailText('turns', t)).toBe('goal.detail.turns')
    expect(goalDetailText('host_crashed', t)).toBe('goal.detail.host_crashed')
    expect(goalDetailText('provider.offline', t)).toBeUndefined()
    expect(goalDetailText('', t)).toBeUndefined()
    expect(goalDetailText(undefined, t)).toBeUndefined()
  })

  it('covers every exported detail key', () => {
    expect(GOAL_DETAIL_KEYS.length).toBeGreaterThan(0)
    for (const key of GOAL_DETAIL_KEYS) {
      expect(goalDetailText(key, (k) => k)).toBe(`goal.detail.${key}`)
    }
  })
})

describe('formatGoalDuration', () => {
  it('keeps hour and minute displays distinct', () => {
    expect(formatGoalDuration(60_000)).toBe('1:00')
    expect(formatGoalDuration(3_600_000)).toBe('1h 00m')
  })
})

describe('formatGoalBarElapsed', () => {
  it('shows only hours and minutes in zh-CN', () => {
    expect(formatGoalBarElapsed(0, zh)).toBe('0 分')
    expect(formatGoalBarElapsed(51_000, zh)).toBe('0 分')
    expect(formatGoalBarElapsed(60_000, zh)).toBe('1 分')
    expect(formatGoalBarElapsed(754_000, zh)).toBe('12 分')
    expect(formatGoalBarElapsed(3_600_000, zh)).toBe('1 小时 0 分')
    expect(formatGoalBarElapsed(3_661_000, zh)).toBe('1 小时 1 分')
    expect(formatGoalBarElapsed(7_200_000, zh)).toBe('2 小时 0 分')
    expect(formatGoalBarElapsed(-5, zh)).toBe('0 分')
  })

  it('shows only hours and minutes in en-US', () => {
    expect(formatGoalBarElapsed(51_000, en)).toBe('0 min')
    expect(formatGoalBarElapsed(3_661_000, en)).toBe('1h 1m')
  })
})
