import { describe, expect, it } from 'vitest'
import { GOAL_MAX_TOKENS_LIMIT, GoalLimits } from './goal.js'
import { Settings, SettingsPatch } from './contracts/renderer-main.js'

const limits = { maxTurns: 20, maxDurationMs: 3_600_000 }

describe('goal protocol', () => {
  it('accepts an optional token budget within bounds', () => {
    expect(GoalLimits.parse(limits).maxTokens).toBeUndefined()
    expect(GoalLimits.parse({ ...limits, maxTokens: 1 }).maxTokens).toBe(1)
    expect(GoalLimits.parse({ ...limits, maxTokens: GOAL_MAX_TOKENS_LIMIT }).maxTokens).toBe(
      GOAL_MAX_TOKENS_LIMIT,
    )
    for (const maxTokens of [0, -1, 1.5, GOAL_MAX_TOKENS_LIMIT + 1]) {
      expect(GoalLimits.safeParse({ ...limits, maxTokens }).success).toBe(false)
    }
  })

  it('stores the goal token budget in settings and clears it with null', () => {
    expect(Settings.parse({ locale: 'zh-CN', providers: [] }).goalTokenBudget).toBeUndefined()
    expect(
      Settings.parse({ locale: 'zh-CN', providers: [], goalTokenBudget: 2_000_000 })
        .goalTokenBudget,
    ).toBe(2_000_000)
    expect(Settings.safeParse({ locale: 'zh-CN', providers: [], goalTokenBudget: 0 }).success).toBe(
      false,
    )
    expect(SettingsPatch.parse({ goalTokenBudget: null }).goalTokenBudget).toBeNull()
    expect(SettingsPatch.safeParse({ goalTokenBudget: GOAL_MAX_TOKENS_LIMIT + 1 }).success).toBe(
      false,
    )
  })
})
