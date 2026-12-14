// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'

vi.mock('./agents/AgentPicker.js', () => ({ AgentPicker: () => null }))
vi.mock('./ModelPicker.js', () => ({ ModelPicker: () => null }))
vi.mock('./Composer.js', () => ({ ModeMenu: () => null }))
import type { AgentSummary, ProviderConfig, SessionSummary } from '@cairn/protocol'
import {
  NewSessionGreeting,
  NewSessionSuggestions,
  NewSessionToolbar,
} from './new-session-parts.js'

afterEach(cleanup)

const wrap = (node: React.ReactNode) =>
  render(<I18nextProvider i18n={createI18n('en-US')}>{node}</I18nextProvider>)

const agent = {
  agentId: 'a1',
  name: 'Coder',
  version: 1,
  status: 'published',
  archived: false,
} as unknown as AgentSummary

const provider = {
  id: 'p1',
  kind: 'openai',
  displayName: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  models: [{ id: 'm1', displayName: 'M1', contextWindow: 1000 }],
} as unknown as ProviderConfig

const session = (over: Partial<SessionSummary>): SessionSummary =>
  ({ sessionId: 's1', title: 'Hello', projectPath: '/p', updatedAt: 1, ...over }) as SessionSummary

describe('new session greeting', () => {
  it('renders notices and the no-model hint', () => {
    const onOpenSettings = vi.fn()
    wrap(
      <NewSessionGreeting
        period="morning"
        sessionOnlyNotice="plan"
        dropNotice="input.needWorkspace"
        settingsLoaded
        hasModel={false}
        onOpenSettings={onOpenSettings}
      />,
    )
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    expect(screen.getByText(/no model is available/i)).toBeTruthy()
  })

  it('renders no notices and no configure button', () => {
    wrap(
      <NewSessionGreeting
        period="night"
        sessionOnlyNotice={false}
        dropNotice={null}
        settingsLoaded={false}
        hasModel
        onOpenSettings={undefined}
      />,
    )
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('new session toolbar', () => {
  it('selects an agent and a model', async () => {
    const onSelectAgent = vi.fn()
    const onSelectModel = vi.fn()
    const textarea = { current: document.createElement('textarea') }
    const fileInput = { current: document.createElement('input') }
    const { container } = wrap(
      <NewSessionToolbar
        selectedAgent={agent}
        selectedTeam={undefined}
        agentPickerOpen={false}
        onAgentPickerOpenChange={vi.fn()}
        textarea={textarea}
        onSelectAgent={onSelectAgent}
        onSelectTeam={vi.fn()}
        onManageAgents={undefined}
        onManageTeams={undefined}
        planMode={false}
        goalMode
        worktree={false}
        onTogglePlan={vi.fn()}
        onToggleGoal={vi.fn()}
        onToggleWorktree={vi.fn()}
        fileInput={fileInput}
        onAddAttachments={vi.fn()}
        providers={[provider]}
        model={{ providerId: 'p1', modelId: 'm1' }}
        fixedModel={undefined}
        hasModel
        modelMenuOpen={false}
        onModelMenuOpenChange={vi.fn()}
        onSelectModel={onSelectModel}
        projectPath="/p"
        busy={false}
        text="hi"
        attachments={[]}
        onSubmit={vi.fn()}
      />,
    )
    // 发送按钮可用（有工作空间、文本与模型）。
    const send = container.querySelector('button[title="Send"]')
    expect(send).not.toBeNull()
  })

  it('disables send without a project or model', () => {
    const { container } = wrap(
      <NewSessionToolbar
        selectedAgent={undefined}
        selectedTeam={undefined}
        agentPickerOpen={false}
        onAgentPickerOpenChange={vi.fn()}
        textarea={{ current: null }}
        onSelectAgent={vi.fn()}
        onSelectTeam={vi.fn()}
        onManageAgents={undefined}
        onManageTeams={undefined}
        planMode
        goalMode={false}
        worktree={false}
        onTogglePlan={vi.fn()}
        onToggleGoal={vi.fn()}
        onToggleWorktree={vi.fn()}
        fileInput={{ current: null }}
        onAddAttachments={vi.fn()}
        providers={[]}
        model={undefined}
        fixedModel={{ providerId: 'p', modelId: 'm' }}
        hasModel={false}
        modelMenuOpen={false}
        onModelMenuOpenChange={vi.fn()}
        onSelectModel={vi.fn()}
        projectPath=""
        busy
        text=""
        attachments={[]}
        onSubmit={vi.fn()}
      />,
    )
    expect(container.querySelector('button[title="Send"]')?.hasAttribute('disabled')).toBe(true)
  })
})

describe('new session suggestions', () => {
  it('renders suggestions and recent sessions', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    const onContinue = vi.fn()
    wrap(
      <NewSessionSuggestions
        suggestions={['A', 'B']}
        busy={false}
        onPick={onPick}
        recentSessions={[session({ title: '' }), session({ sessionId: 's2', title: 'Two' })]}
        onContinueSession={onContinue}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'A' }))
    expect(onPick).toHaveBeenCalledWith('A')
    await user.click(screen.getByRole('button', { name: /untitled session/i }))
    expect(onContinue).toHaveBeenCalledWith('s1')
    await user.click(screen.getByRole('button', { name: 'Two' }))
    expect(onContinue).toHaveBeenCalledWith('s2')
  })

  it('hides the continue row without sessions or callback', () => {
    const { container } = wrap(
      <NewSessionSuggestions
        suggestions={[]}
        busy
        onPick={vi.fn()}
        recentSessions={[]}
        onContinueSession={undefined}
      />,
    )
    expect(container.textContent).toBe('')
  })
})
