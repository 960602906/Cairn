// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type ToolCallView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { WATCH_PULL_REQUEST_TOOL_NAME } from './auto-fix-handoff.js'
import { BackgroundTasksPanel } from './BackgroundTasksPanel.js'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const watchTool: ToolCallView = {
  toolCallId: 'tc',
  runId: 'r1',
  turnId: 't1',
  name: WATCH_PULL_REQUEST_TOOL_NAME,
  input: { repo: 'o/r', prNumber: 9 },
  status: 'completed',
  requestedAt: 1,
  output: [{ type: 'text', text: 'ok' }],
  display: undefined,
  sandbox: undefined,
  truncated: false,
  error: undefined,
  cancelReason: undefined,
  durationMs: 1,
}

afterEach(cleanup)

describe('BackgroundTasksPanel idle auto-fix watches', () => {
  it('lists session watches without jobs and opens the autofix panel by watch', async () => {
    const user = userEvent.setup()
    const base = createSessionView('s1')
    const view = {
      ...base,
      info: { ...base.info!, projectPath: '/w' },
      tools: { tc: watchTool },
    }
    const store = createStore<Record<string, unknown>>(() => ({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 9,
            projectPath: '/elsewhere',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
        ],
        jobs: [],
      },
      commands: [],
      refreshCommands: vi.fn(),
      refreshAutofix: vi.fn(),
    })) as unknown as SessionStore
    const onOpenPanel = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <BackgroundTasksPanel
            sessionId="s1"
            view={view}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={onOpenPanel}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('o/r#9')).toBeTruthy()
    await user.click(screen.getByText('o/r#9'))
    expect(onOpenPanel).toHaveBeenCalledWith('autofix', {
      autoFixWatchId: 'w1',
      autoFixRepo: 'o/r',
      autoFixPrNumber: 9,
    })
  })
})
