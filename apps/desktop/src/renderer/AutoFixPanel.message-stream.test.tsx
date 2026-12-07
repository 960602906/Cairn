// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from './api.js'
import { AutoFixPanel } from './AutoFixPanel.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

vi.mock('./MessageStream.js', () => ({
  MessageStream: ({
    onOpenChanges,
    onOpenPlan,
  }: {
    readonly onOpenChanges?: (id: string | undefined) => void
    readonly onOpenPlan?: (planId: string) => void
  }) => (
    <div>
      <button type="button" onClick={() => onOpenPlan?.('plan-1')}>
        mock-plan
      </button>
      <button type="button" onClick={() => onOpenChanges?.('cs-stream')}>
        mock-changes
      </button>
      <button type="button" onClick={() => onOpenChanges?.(undefined)}>
        mock-changes-clear
      </button>
    </div>
  ),
}))

afterEach(cleanup)

describe('AutoFixPanel message stream navigation', () => {
  it('forwards stream navigation into the host side panel', async () => {
    const onOpenPanel = vi.fn()
    const base = createSessionView('s-fix')
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      views: { 's-fix': base },
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 1,
            projectPath: '/p',
            triggers: ['ci'],
            maxAttempts: 1,
            enabled: true,
            attempts: 1,
            createdAt: 1,
          },
        ],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            sessionId: 's-fix',
            trigger: 'ci',
            signature: 's',
            status: 'running',
            attempt: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    })
    vi.spyOn(store.getState(), 'watchSession').mockResolvedValue()
    vi.spyOn(store.getState(), 'unwatchSession').mockResolvedValue()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixSessionId="s-fix"
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={onOpenPanel}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'mock-plan' }))
    expect(onOpenPanel).toHaveBeenCalledWith('plan', { planId: 'plan-1' })
    await userEvent.click(screen.getByRole('button', { name: 'mock-changes' }))
    expect(onOpenPanel).toHaveBeenCalledWith('diff', {
      changeSetId: 'cs-stream',
      changeSetSessionId: 's-fix',
    })
    await userEvent.click(screen.getByRole('button', { name: 'mock-changes-clear' }))
    expect(onOpenPanel).toHaveBeenCalledWith('diff', { changeSetSessionId: 's-fix' })
  })
})
