// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { createSessionView, type SessionView } from '@cairn/core'
import { ForkTurnButton } from './ForkTurnButton.js'

const selectSession = vi.fn()
const refreshSessions = vi.fn(async () => undefined)
const request = vi.fn(async () => ({ sessionId: 'child-1', title: 'Fork', worktree: true }))

vi.mock('./store-context.js', () => ({
  useSessionStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ selectSession, refreshSessions }),
}))

vi.mock('./api.js', () => ({
  getMainApi: () => ({ request }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ForkTurnButton (M15-05)', () => {
  it('opens ForkSessionDialog and calls session.fork when confirmed', async () => {
    const user = userEvent.setup()
    const view: SessionView = { ...createSessionView('s1'), turnEndSeqs: { t1: 12 } }
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ForkTurnButton view={view} runId="r1" turnId="t1" defaultTitle="Branch" />
      </I18nextProvider>,
    )
    await user.click(screen.getByTestId('fork-turn-button'))
    expect(screen.getByTestId('fork-session-dialog')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '创建分支' }))
    expect(request).toHaveBeenCalledWith('session.fork', {
      sessionId: 's1',
      upToSeq: 12,
      createWorktree: true,
      title: 'Branch',
    })
    expect(selectSession).toHaveBeenCalledWith('child-1')
  })
})
