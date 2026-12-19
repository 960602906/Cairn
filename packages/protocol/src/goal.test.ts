import { describe, expect, it } from 'vitest'
import { ActiveGoal, GoalEndReason } from './goal.js'

describe('goal protocol', () => {
  it('parses an active goal without any budget', () => {
    expect(
      ActiveGoal.parse({
        goalId: 'g1',
        condition: '测试全部通过',
        turn: 3,
      }),
    ).toEqual({ goalId: 'g1', condition: '测试全部通过', turn: 3 })
  })

  it('still accepts the legacy budget end reason for replay', () => {
    expect(GoalEndReason.parse('budget')).toBe('budget')
    expect(GoalEndReason.parse('met')).toBe('met')
  })
})
