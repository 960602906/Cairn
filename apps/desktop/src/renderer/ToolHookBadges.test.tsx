// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { HookExecutionView } from '@cairn/core'
import { ToolHookBadges } from './ToolHookBadges.js'

afterEach(cleanup)

describe('ToolHookBadges (M14 H-05)', () => {
  it('renders nothing when empty and toggles expandable summaries for all hook statuses', async () => {
    const user = userEvent.setup()
    const i18n = createI18n('zh-CN')
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <ToolHookBadges executions={[]} />
      </I18nextProvider>,
    )
    expect(container.firstChild).toBeNull()

    const executions: HookExecutionView[] = [
      {
        hookExecutionId: 'h1',
        hookId: 'guard',
        eventName: 'beforeToolCall',
        scope: 'project',
        status: 'block',
        durationMs: 25,
        reasonSummary: 'migrations locked',
        seq: 1,
        runId: 'r1',
      },
      {
        hookExecutionId: 'h2',
        hookId: 'fmt',
        eventName: 'afterToolCall',
        scope: 'global',
        status: 'allow',
        durationMs: 12,
        seq: 2,
        runId: 'r1',
      },
      {
        hookExecutionId: 'h3',
        hookId: 'slow',
        eventName: 'beforeToolCall',
        scope: 'project',
        status: 'running',
        seq: 3,
        runId: 'r1',
      },
      {
        hookExecutionId: 'h4',
        hookId: 'broken',
        eventName: 'afterToolCall',
        scope: 'project',
        status: 'error',
        seq: 4,
        runId: 'r1',
      },
      {
        hookExecutionId: 'h5',
        hookId: 'skip',
        eventName: 'beforeToolCall',
        scope: 'project',
        status: 'skipped',
        seq: 5,
        runId: 'r1',
      },
    ]

    render(
      <I18nextProvider i18n={i18n}>
        <ToolHookBadges executions={executions} />
      </I18nextProvider>,
    )

    expect(screen.getByTestId('tool-hook-badges')).toBeTruthy()
    expect(screen.queryByText('migrations locked')).toBeNull()
    const toggle = screen.getByRole('button', { name: /Hook guard 已阻断/ })
    await user.click(toggle)
    expect(screen.getByText('migrations locked')).toBeTruthy()
    await user.click(toggle)
    expect(screen.queryByText('migrations locked')).toBeNull()
  })
})
