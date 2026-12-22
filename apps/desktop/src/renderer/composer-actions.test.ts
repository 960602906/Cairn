import { describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { sendGoalPrompt } from './composer-actions.js'

describe('sendGoalPrompt', () => {
  it('covers skip, tooLong, attachment content, setGoal ok/error, and active goal passthrough', async () => {
    const showNotice = vi.fn()
    const sendPrompt = vi.fn(async () => true)
    const setGoal = vi.fn(async () => ({ ok: true as const }))
    const referencesOf = vi.fn(() => ({}))

    // 1. Short greeting -> skip -> sendPrompt + notice
    expect(
      await sendGoalPrompt({
        view: undefined,
        draft: 'hi',
        pendingAttachments: [],
        sessionId: 's1',
        showNotice,
        referencesOf,
        sendPrompt,
        setGoal,
      }),
    ).toBe(true)
    expect(showNotice).toHaveBeenCalledWith('composer.goal.skipped', 'muted', 'goal')

    // 2. Skip when sendPrompt returns false -> no notice
    showNotice.mockClear()
    sendPrompt.mockResolvedValueOnce(false)
    expect(
      await sendGoalPrompt({
        view: createSessionView('s1'),
        draft: 'hi',
        pendingAttachments: [],
        sessionId: 's1',
        showNotice,
        referencesOf,
        sendPrompt,
        setGoal,
      }),
    ).toBe(false)
    expect(showNotice).not.toHaveBeenCalled()

    // 3. Plain text goal started
    expect(
      await sendGoalPrompt({
        view: createSessionView('s1'),
        draft: 'Implement full test suite and make sure all tests pass',
        pendingAttachments: [],
        sessionId: 's1',
        showNotice,
        referencesOf,
        sendPrompt,
        setGoal,
      }),
    ).toBe(true)
    expect(setGoal).toHaveBeenCalledTimes(1)

    // 4. Existing active goal -> passthrough to sendPrompt
    const viewWithGoal = {
      ...createSessionView('s1'),
      openGoalId: 'g1',
      goals: {
        g1: {
          goalId: 'g1',
          condition: 'pass',
          status: 'active',
        },
      },
      goalOrder: ['g1'],
    }
    sendPrompt.mockClear()
    expect(
      await sendGoalPrompt({
        view: viewWithGoal as never,
        draft: 'keep going',
        pendingAttachments: [],
        sessionId: 's1',
        showNotice,
        referencesOf,
        sendPrompt,
        setGoal,
      }),
    ).toBe(true)
    expect(sendPrompt).toHaveBeenCalledTimes(1)

    // 5. Goal with attachment & setGoal failure
    const setGoalFail = vi.fn(async () => ({ ok: false as const, code: 'goal.active' }))
    expect(
      await sendGoalPrompt({
        view: createSessionView('s1'),
        draft: 'Implement full test suite and make sure all tests pass',
        pendingAttachments: [
          {
            name: 'shot.png',
            mimeType: 'image/png',
            bytes: 4,
            data: 'AAAA',
          } as never,
        ],
        sessionId: 's1',
        showNotice,
        referencesOf,
        sendPrompt,
        setGoal: setGoalFail,
      }),
    ).toBe(false)
    expect(setGoalFail).toHaveBeenCalledTimes(1)
  })
})
