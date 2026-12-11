// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { ReactNode } from 'react'
import { createI18n } from '@cairn/i18n'
import type { ContentPart } from '@cairn/protocol'
import type { GoalEvaluationView, GoalView, SessionView, UserMessageView } from '@cairn/core'
import { GoalContinuationRow, GoalEndedCard } from './GoalCards.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

const goal = (patch: Partial<GoalView> = {}): GoalView => ({
  goalId: 'g1',
  condition: '测试全部通过',
  conditionUpdates: [],
  status: 'ended',
  seq: 3,
  createdAt: 1,
  initialMessageSeq: undefined,
  activeMs: 0,
  activeSince: undefined,
  turnIds: ['t1'],
  evaluations: [],
  lifecycle: [],
  pauseReason: undefined,
  pauseDetail: undefined,
  endReason: 'met',
  endDetail: undefined,
  endedAt: 2,
  endedTurnId: 't1',
  ...patch,
})

const view = (evaluations: readonly GoalEvaluationView[] = []): SessionView =>
  ({ goals: { g1: goal({ evaluations }) } }) as unknown as SessionView

const message = (goalId?: string): UserMessageView => ({
  messageId: 'm1',
  runId: 'r1',
  turnId: 't1',
  seq: 5,
  ts: 5,
  role: 'user',
  content: [{ type: 'text', text: '继续' }] as ContentPart[],
  ...(goalId === undefined ? {} : { goalId }),
  mentions: [],
  skills: [],
  agents: [],
})

const renderWithI18n = (ui: ReactNode) =>
  render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)

describe('GoalCards', () => {
  it('shows the continuation fallback and toggles the continuation text', async () => {
    const user = userEvent.setup()
    renderWithI18n(<GoalContinuationRow message={message()} view={view()} />)
    expect(screen.getByText('目标尚未达成，继续工作。')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '展开继续说明' }))
    expect(screen.getByText('继续')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '收起继续说明' }))
    expect(screen.queryByText('继续')).toBeNull()
  })

  it('shows the latest judgment reason on a continuation row', () => {
    const evaluation: GoalEvaluationView = {
      turnId: 't1',
      verdict: 'not_met',
      reason: '还差测试',
      evidence: [],
      model: { providerId: 'fake', modelId: 'judge' },
      seq: 4,
      at: 4,
    }
    renderWithI18n(<GoalContinuationRow message={message('g1')} view={view([evaluation])} />)
    expect(screen.getByText('还差测试')).toBeTruthy()
  })

  it('falls back to turn count and active time when the end event is missing', () => {
    renderWithI18n(<GoalEndedCard goal={goal()} usage={{ inputTokens: 0, outputTokens: 0 }} />)
    expect(screen.getByText('目标已达成')).toBeTruthy()
    expect(screen.getByText('1 轮 · 活动 0:00')).toBeTruthy()
  })

  it('renders an impossible goal with a legacy budget end and its recorded duration', () => {
    renderWithI18n(
      <GoalEndedCard
        goal={goal({
          endReason: 'budget',
          lifecycle: [
            {
              seq: 5,
              at: 5,
              kind: 'ended',
              reason: 'budget',
              turns: 3,
              durationMs: 120_000,
              tokens: 0,
            },
          ],
        })}
        usage={{ inputTokens: 0, outputTokens: 0 }}
      />,
    )
    expect(screen.getByText('预算耗尽')).toBeTruthy()
    expect(screen.getByText('3 轮 · 活动 2:00')).toBeTruthy()
  })

  it('falls back to the user end label and opens the goal panel', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    renderWithI18n(
      <GoalEndedCard
        goal={goal({ endReason: undefined })}
        usage={{ inputTokens: 0, outputTokens: 0 }}
        onOpen={onOpen}
      />,
    )
    expect(screen.getByText('你结束了目标')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '查看目标' }))
    expect(onOpen).toHaveBeenCalledOnce()
  })
})
