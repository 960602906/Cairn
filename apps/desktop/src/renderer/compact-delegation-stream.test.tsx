// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { createStore } from 'zustand/vanilla'
import { MessageStream } from './MessageStream.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const explorerAgent = {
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

const emptyStore = createStore<Record<string, unknown>>(() => ({
  activeSessionId: 's1',
  awaitingTurn: {},
  approvals: {},
  changes: {},
  settings: { providers: [] },
  agents: [explorerAgent],
  sendPrompt: vi.fn(),
})) as unknown as SessionStore

function renderStream(view: SessionView, onOpenRun = vi.fn()) {
  return render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={emptyStore}>
        <MessageStream view={view} onOpenPlan={vi.fn()} onOpenRun={onOpenRun} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

const agent = (id: string, version: number) => ({ id, version })
const user = (messageId: string, runId: string, turnId: string, seq: number) => ({
  messageId,
  role: 'user' as const,
  runId,
  turnId,
  seq,
  ts: seq,
  content: [{ type: 'text' as const, text: '梳理项目架构与主要模块' }],
})
const assistant = (
  messageId: string,
  runId: string,
  turnId: string,
  seq: number,
  extra: {
    content?: { type: 'text'; text: string }[]
    toolCalls?: { id: string; name: string; input: unknown }[]
  } = {},
) => ({
  messageId,
  role: 'assistant' as const,
  runId,
  turnId,
  seq,
  ts: seq,
  content: extra.content ?? [],
  toolCalls: extra.toolCalls ?? [],
  incomplete: false,
  model: { providerId: 'p', modelId: 'm' },
})

afterEach(() => cleanup())

describe('MessageStream compact delegation', () => {
  it('renders a compact card instead of an expandable delegate tool row', async () => {
    const view = {
      ...createSessionView('s1'),
      runs: {
        r1: {
          runId: 'r1',
          agent: agent('builtin.coder', 1),
          turn: { turnId: 't1', status: 'running' },
        },
        child1: {
          runId: 'child1',
          parentRunId: 'r1',
          agent: agent('builtin.explorer', 1),
        },
      },
      runOrder: ['r1', 'child1'],
      messages: [
        user('u1', 'r1', 't1', 1),
        assistant('a1', 'r1', 't1', 2, {
          toolCalls: [
            {
              id: 'tc1',
              name: 'delegate',
              input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
            },
          ],
        }),
      ],
      tools: {
        tc1: {
          toolCallId: 'tc1',
          name: 'delegate',
          status: 'running',
          input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
        },
      },
      delegations: [
        {
          childRunId: 'child1',
          parentRunId: 'r1',
          agent: agent('builtin.explorer', 1),
          task: '梳理项目架构与主要模块',
          workspace: 'shared',
          workspacePath: undefined,
          budget: undefined,
          turnId: 't1',
          createdAt: 1,
          completed: undefined,
        },
      ],
    } as unknown as SessionView

    renderStream(view)
    expect(screen.getByTestId('compact-delegation-card')).toBeTruthy()
    expect(screen.queryByLabelText(/delegate/)).toBeNull()
    expect(screen.queryByText(/委派/)).toBeNull()
    expect(screen.queryByRole('button', { name: '思考过程' })).toBeNull()
  })

  it('renders the compact card before the activity group when other tools are folded', () => {
    const view = {
      ...createSessionView('s1'),
      runs: { r1: { runId: 'r1', agent: agent('builtin.coder', 1) } },
      messages: [
        user('u1', 'r1', 't1', 1),
        assistant('a1', 'r1', 't1', 2, {
          toolCalls: [
            {
              id: 'tc-read',
              name: 'read_file',
              input: { path: 'README.md' },
            },
            {
              id: 'tc1',
              name: 'delegate',
              input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
            },
          ],
        }),
      ],
      tools: {
        'tc-read': {
          toolCallId: 'tc-read',
          name: 'read_file',
          status: 'completed',
          input: { path: 'README.md' },
        },
        tc1: {
          toolCallId: 'tc1',
          name: 'delegate',
          status: 'running',
          input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
        },
      },
      delegations: [
        {
          childRunId: 'child1',
          parentRunId: 'r1',
          agent: agent('builtin.explorer', 1),
          task: '梳理项目架构与主要模块',
          workspace: 'shared',
          workspacePath: undefined,
          budget: undefined,
          turnId: 't1',
          createdAt: 1,
          completed: undefined,
        },
      ],
    } as unknown as SessionView
    const { container } = renderStream(view)
    const card = screen.getByTestId('compact-delegation-card')
    const activity = container.querySelector('[data-activity-group]')
    expect(activity).toBeTruthy()
    expect(card.compareDocumentPosition(activity!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens the child run via onOpenRun when the compact card is clicked', async () => {
    const onOpenRun = vi.fn()
    const view = {
      ...createSessionView('s1'),
      runs: { r1: { runId: 'r1', agent: agent('builtin.coder', 1) } },
      messages: [
        user('u1', 'r1', 't1', 1),
        assistant('a1', 'r1', 't1', 2, {
          content: [{ type: 'text', text: '我来梳理架构。' }],
          toolCalls: [
            {
              id: 'tc1',
              name: 'delegate',
              input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
            },
          ],
        }),
        assistant('a2', 'r1', 't1', 3, {
          content: [{ type: 'text', text: '项目是 Electron monorepo。' }],
        }),
      ],
      tools: {
        tc1: {
          toolCallId: 'tc1',
          name: 'delegate',
          status: 'completed',
          input: { agent: 'builtin.explorer', task: '梳理项目架构与主要模块' },
          output: [
            {
              type: 'text',
              text: JSON.stringify({ childRunId: 'child-1', status: 'completed' }),
            },
          ],
        },
      },
      delegations: [
        {
          childRunId: 'child-1',
          parentRunId: 'r1',
          agent: agent('builtin.explorer', 1),
          task: '梳理项目架构与主要模块',
          workspace: 'shared',
          workspacePath: undefined,
          budget: undefined,
          turnId: 't1',
          createdAt: 1,
          completed: { status: 'completed' },
        },
      ],
    } as unknown as SessionView
    const clicker = userEvent.setup()
    renderStream(view, onOpenRun)
    expect(screen.getByText('项目是 Electron monorepo。')).toBeTruthy()
    const card = screen.getByTestId('compact-delegation-card')
    await clicker.click(
      within(card).getByRole('button', { name: '委派任务：梳理项目架构与主要模块' }),
    )
    expect(onOpenRun).toHaveBeenCalledWith('child-1')
  })
})
