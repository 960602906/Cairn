// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type SessionView, type ToolCallView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { WATCH_PULL_REQUEST_TOOL_NAME } from './auto-fix-handoff.js'
import { MessageStream } from './MessageStream.js'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const watchTool: ToolCallView = {
  toolCallId: 'tc-watch',
  runId: 'r1',
  turnId: 't1',
  name: WATCH_PULL_REQUEST_TOOL_NAME,
  input: { repo: '960602906/Cairn', prNumber: 409 },
  status: 'completed',
  requestedAt: 10,
  output: [{ type: 'text', text: 'ok' }],
  display: undefined,
  sandbox: undefined,
  truncated: false,
  error: undefined,
  cancelReason: undefined,
  durationMs: 5,
}

const makeView = (): SessionView => {
  const base = createSessionView('s1')
  return {
    ...base,
    info: base.info === undefined ? base.info : { ...base.info, projectPath: '/w/cairn' },
    tools: { 'tc-watch': watchTool },
    messages: [
      {
        messageId: 'u1',
        role: 'user',
        runId: 'r1',
        turnId: 't1',
        seq: 1,
        ts: 1,
        content: [{ type: 'text', text: '修下 PR' }],
      },
      {
        messageId: 'a1',
        role: 'assistant',
        runId: 'r1',
        turnId: 't1',
        seq: 2,
        ts: 2,
        content: [{ type: 'text', text: '已交给后台' }],
        toolCalls: [{ id: 'tc-watch', name: WATCH_PULL_REQUEST_TOOL_NAME, input: watchTool.input }],
        incomplete: false,
        reasoning: undefined,
        model: { providerId: 'p', modelId: 'm' },
      },
    ],
  } as SessionView
}

const storeWithAutofix = () => {
  const store = createStore<Record<string, unknown>>(() => ({
    autofix: {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: '960602906/Cairn',
          prNumber: 409,
          projectPath: '/w/cairn',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 0,
          createdAt: 1,
        },
      ],
      jobs: [],
    },
    projects: [],
    pathsExist: undefined,
    agents: [],
    approvals: {},
    changes: { s1: [] },
    activeSessionId: 's1',
    awaitingTurn: {},
  })) as unknown as SessionStore
  return store
}

afterEach(cleanup)

describe('MessageStream auto-fix handoff card', () => {
  it('omits the activity group when watch_pull_request is the only folded tool', () => {
    const view = {
      ...makeView(),
      messages: [
        {
          messageId: 'u1',
          role: 'user',
          runId: 'r1',
          turnId: 't1',
          seq: 1,
          ts: 1,
          content: [{ type: 'text', text: '修下 PR' }],
        },
        {
          messageId: 'a1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 2,
          ts: 2,
          content: [],
          toolCalls: [
            { id: 'tc-watch', name: WATCH_PULL_REQUEST_TOOL_NAME, input: watchTool.input },
          ],
          incomplete: false,
          reasoning: undefined,
          model: { providerId: 'p', modelId: 'm' },
        },
      ],
    } as SessionView
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={storeWithAutofix()}>
          <MessageStream view={view} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByTestId('compact-autofix-handoff-card')).toBeTruthy()
    expect(container.querySelector('[data-activity-group]')).toBeNull()
  })

  it('shows the handoff card and opens the sidebar callback', () => {
    const onOpenAutoFix = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={storeWithAutofix()}>
          <MessageStream view={makeView()} onOpenAutoFix={onOpenAutoFix} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByTestId('compact-autofix-handoff-card')).toBeTruthy()
    expect(screen.queryByText('自动修复')).toBeNull()
    expect(screen.getByText('960602906/Cairn#409')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /960602906\/Cairn#409/ }))
    expect(onOpenAutoFix).toHaveBeenCalledWith({
      repo: '960602906/Cairn',
      prNumber: 409,
      watchId: 'w1',
      jobId: undefined,
      sessionId: undefined,
    })
  })

  it('shows the handoff card before any activity group and hides watch_pull_request in the fold', () => {
    const view = {
      ...makeView(),
      messages: [
        {
          messageId: 'u1',
          role: 'user',
          runId: 'r1',
          turnId: 't1',
          seq: 1,
          ts: 1,
          content: [{ type: 'text', text: '修下 PR' }],
        },
        {
          messageId: 'a1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 2,
          ts: 2,
          content: [{ type: 'text', text: '我先查一下' }],
          toolCalls: [
            { id: 'tc-read', name: 'read_file', input: { path: 'a.ts' } },
            { id: 'tc-watch', name: WATCH_PULL_REQUEST_TOOL_NAME, input: watchTool.input },
          ],
          incomplete: false,
          reasoning: undefined,
          model: { providerId: 'p', modelId: 'm' },
        },
      ],
      tools: {
        'tc-watch': watchTool,
        'tc-read': {
          ...watchTool,
          toolCallId: 'tc-read',
          name: 'read_file',
          input: { path: 'a.ts' },
        },
      },
    } as SessionView
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={storeWithAutofix()}>
          <MessageStream view={view} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const handoff = screen.getByTestId('compact-autofix-handoff-card')
    const activity = container.querySelector('[data-activity-group]')
    expect(activity).toBeTruthy()
    expect(
      handoff.compareDocumentPosition(activity!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.queryByText(/watch_pull_request/i)).toBeNull()
  })

  it('reflects a failed repair attempt on the in-chat handoff card', () => {
    const store = storeWithAutofix()
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: '960602906/Cairn',
            prNumber: 409,
            projectPath: '/w/cairn',
            triggers: ['ci'],
            maxAttempts: 3,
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
            signature: 'sig',
            status: 'failed',
            attempt: 1,
            detail: 'push rejected',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <MessageStream view={makeView()} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('失败')).toBeTruthy()
    expect(screen.getByText('push rejected')).toBeTruthy()
  })

  it('renders unanchored handoffs when turn messages were compacted and tolerates omitted onOpenAutoFix', () => {
    const view: SessionView = {
      ...makeView(),
      messages: [],
    }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={storeWithAutofix()}>
          <MessageStream view={view} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const button = screen.getByRole('button', { name: /960602906\/Cairn#409/ })
    expect(button).toBeTruthy()
    fireEvent.click(button)
  })

  it('hides message edit and regenerate actions in read-only mode', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={storeWithAutofix()}>
          <MessageStream view={makeView()} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByRole('button', { name: '编辑消息' })).toBeTruthy()
    cleanup()

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={storeWithAutofix()}>
          <MessageStream view={makeView()} readOnly />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.queryByRole('button', { name: '编辑消息' })).toBeNull()
    expect(screen.queryByRole('button', { name: '重新生成' })).toBeNull()
  })
})
