// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type SessionView, type ToolCallView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { CompactDelegationCard } from './CompactDelegationCard.js'

const i18n = createI18n('zh-CN')

const tool = (over: Partial<ToolCallView> = {}): ToolCallView => ({
  toolCallId: 'tc1',
  runId: 'r1',
  turnId: undefined,
  name: 'delegate',
  input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
  status: 'running',
  requestedAt: 0,
  output: undefined,
  display: undefined,
  sandbox: undefined,
  truncated: false,
  error: undefined,
  cancelReason: undefined,
  durationMs: undefined,
  ...over,
})

const explorerSummary = {
  agentId: 'builtin.explorer',
  name: { 'zh-CN': '代码探索员', 'en-US': 'Explorer' },
  description: {},
  version: 1,
  status: 'published' as const,
  source: 'builtin' as const,
  archived: false,
  hasDraft: false,
  modelMode: 'inherit' as const,
  icon: 'sparkles',
  color: 'agent-green',
  updatedAt: 1,
}

function baseView(childRunId = 'child-1'): SessionView {
  return {
    ...createSessionView('s1'),
    delegations: [
      {
        childRunId,
        parentRunId: 'r1',
        agent: { id: 'builtin.explorer', version: 1 },
        task: '梳理项目架构与主要模块',
        workspace: 'shared',
        workspacePath: undefined,
        turnId: 't1',
        createdAt: 1,
        completed: undefined,
      },
    ],
  } as SessionView
}

afterEach(() => cleanup())

describe('CompactDelegationCard', () => {
  it('shows localized agent name, task line, and running status', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <CompactDelegationCard
          view={baseView()}
          toolCall={{
            id: 'tc1',
            name: 'delegate',
            input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
          }}
          tool={tool()}
          agents={[explorerSummary]}
          sidebarActive={false}
          onOpenRun={vi.fn()}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('compact-delegation-card')
    expect(within(card).getByText('代码探索员')).toBeTruthy()
    expect(within(card).getByText('梳理项目架构与主要模块')).toBeTruthy()
    expect(within(card).getByText('运行中')).toBeTruthy()
  })

  it('opens the child run when the card or maximize control is clicked', async () => {
    const user = userEvent.setup()
    const onOpenRun = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <CompactDelegationCard
          view={baseView('child-9')}
          toolCall={{
            id: 'tc1',
            name: 'delegate',
            input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
          }}
          tool={tool({
            status: 'completed',
            output: [
              {
                type: 'text',
                text: JSON.stringify({ childRunId: 'child-9', status: 'completed' }),
              },
            ],
          })}
          agents={[explorerSummary]}
          sidebarActive
          onOpenRun={onOpenRun}
        />
      </I18nextProvider>,
    )
    await user.click(screen.getByRole('button', { name: '委派任务：梳理项目架构与主要模块' }))
    expect(onOpenRun).toHaveBeenCalledWith('child-9')
    await user.click(screen.getByRole('button', { name: '打开子 Agent 详情' }))
    expect(onOpenRun).toHaveBeenCalledTimes(2)
  })

  it('renders failed styling and completed duration', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <CompactDelegationCard
          view={createSessionView('s1')}
          toolCall={{
            id: 'tc-fail',
            name: 'delegate',
            input: { agent: 'builtin.explorer', task: '失败的任务' },
          }}
          tool={tool({ toolCallId: 'tc-fail', status: 'failed' })}
          agents={[explorerSummary]}
          sidebarActive={false}
          onOpenRun={vi.fn()}
        />
      </I18nextProvider>,
    )
    const card = screen.getByTestId('compact-delegation-card')
    expect(card.className).toContain('border-danger/30')
    expect(within(card).getByText('失败')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <CompactDelegationCard
          view={baseView('child-2')}
          toolCall={{
            id: 'tc-ok',
            name: 'delegate',
            input: { agent: 'builtin.explorer', task: '完成的任务' },
          }}
          tool={tool({
            toolCallId: 'tc-ok',
            status: 'completed',
            durationMs: 1420,
            output: [
              {
                type: 'text',
                text: JSON.stringify({ childRunId: 'child-2', status: 'completed' }),
              },
            ],
          })}
          agents={[explorerSummary]}
          sidebarActive={false}
          onOpenRun={vi.fn()}
        />
      </I18nextProvider>,
    )
    expect(within(screen.getByTestId('compact-delegation-card')).getByText('1.4s')).toBeTruthy()
  })
})
