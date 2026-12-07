// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type PlanView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { WATCH_PULL_REQUEST_TOOL_NAME } from './auto-fix-handoff.js'
import { MessageStream } from './MessageStream.js'
import { DelegationPanel } from './DelegationPanel.js'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')
const model = { providerId: 'p', modelId: 'm' }

function parentPlan(): PlanView {
  return {
    planId: 'pl-main',
    content: {
      goal: '主会话计划不应出现在子 Agent',
      files: [],
      steps: [{ id: 's1', title: '步骤' }],
      risks: '',
      verification: '',
      markdown: '',
    },
    steps: [{ id: 's1', title: '步骤', status: 'pending' }],
    status: 'proposed',
    seq: 5,
    runId: 'r-root',
    turnId: 't-root',
  }
}

function pollutedView(): SessionView {
  const base = createSessionView('s1')
  const watchTool = {
    toolCallId: 'tc-watch',
    runId: 'r-root',
    turnId: 't-root',
    name: WATCH_PULL_REQUEST_TOOL_NAME,
    input: { repo: '960602906/Cairn', prNumber: 421 },
    status: 'completed' as const,
    requestedAt: 1,
    output: [{ type: 'text' as const, text: 'ok' }],
    display: undefined,
    sandbox: undefined,
    truncated: false,
    error: undefined,
    cancelReason: undefined,
    durationMs: 1,
  }
  return {
    ...base,
    info: base.info === undefined ? base.info : { ...base.info, projectPath: '/w/cairn' },
    compaction: { seq: 99, summary: '主会话压缩摘要' },
    plans: [parentPlan()],
    runs: {
      'r-root': {
        runId: 'r-root',
        parentRunId: undefined,
        agent: { id: 'builtin.coder', version: 1 },
        model,
        mode: 'attended',
        limits: { maxStepsPerTurn: 10 },
        state: 'idle',
        createdAt: 1,
        turn: { turnId: 't-root', status: 'completed', durationMs: 1 },
      },
      'r-child': {
        runId: 'r-child',
        parentRunId: 'r-root',
        agent: { id: 'builtin.explorer', version: 1 },
        model,
        mode: 'unattended',
        limits: { maxStepsPerTurn: 10 },
        state: 'idle',
        createdAt: 2,
        turn: undefined,
      },
    },
    tools: { 'tc-watch': watchTool },
    messages: [
      {
        messageId: 'a-root',
        role: 'assistant',
        runId: 'r-root',
        turnId: 't-root',
        seq: 1,
        ts: 1,
        content: [{ type: 'text', text: '已开启监视' }],
        toolCalls: [{ id: 'tc-watch', name: WATCH_PULL_REQUEST_TOOL_NAME, input: watchTool.input }],
        model,
      },
      {
        messageId: 'u-child',
        role: 'user',
        runId: 'r-child',
        turnId: 't-child',
        seq: 2,
        ts: 2,
        content: [{ type: 'text', text: '检查信息架构' }],
      },
      {
        messageId: 'a-child',
        role: 'assistant',
        runId: 'r-child',
        turnId: 't-child',
        seq: 3,
        ts: 3,
        content: [{ type: 'text', text: '子 Agent 结论' }],
        toolCalls: [],
        model,
      },
    ],
    delegations: [
      {
        childRunId: 'r-child',
        parentRunId: 'r-root',
        agent: { id: 'builtin.explorer', version: 1 },
        task: '检查信息架构',
        workspace: 'shared',
        workspacePath: '/w',
        budget: { maxStepsPerTurn: 10 },
        turnId: 't-root',
        createdAt: 2,
        completed: {
          status: 'completed',
          summary: '完成',
          usage: { inputTokens: 1, outputTokens: 1 },
          changeSetId: undefined,
          issues: undefined,
        },
      },
    ],
  } as unknown as SessionView
}

function makeStore(view: SessionView) {
  return createStore<Record<string, unknown>>(() => ({
    activeSessionId: 's1',
    views: { s1: view },
    awaitingTurn: {},
    approvals: {
      s1: [{ toolCallId: 'tc-watch', sessionId: 's1', runId: 'r-root', toolName: 'watch' }],
    },
    changes: {
      s1: [
        {
          changeId: 'c1',
          sessionId: 's1',
          turnId: 't-root',
          path: 'src/parent.ts',
          kind: 'modify' as const,
          added: 2,
          removed: 0,
          seq: 1,
          ts: 1,
        },
      ],
    },
    changeSets: {},
    autofix: {
      paused: false,
      watches: [
        {
          watchId: 'w1',
          repo: '960602906/Cairn',
          prNumber: 421,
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
    agents: [
      {
        agentId: 'builtin.explorer',
        name: { 'zh-CN': '代码探索员', 'en-US': 'Explorer' },
        description: {},
        version: 1,
        status: 'published',
        source: 'builtin',
        archived: false,
        hasDraft: false,
        modelMode: 'inherit',
        updatedAt: 1,
      },
    ],
    sendPrompt: vi.fn(),
  })) as unknown as SessionStore
}

function renderDelegationStream(view: SessionView) {
  const store = makeStore(view)
  return render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>
        <MessageStream view={view} scopedRunId="r-child" onOpenPlan={vi.fn()} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

afterEach(cleanup)

describe('MessageStream delegation invariants', () => {
  it('hides parent-session handoff, plan, compaction, and turn-change cards in the child panel', () => {
    renderDelegationStream(pollutedView())
    const list = screen.getByRole('list', { name: '消息' })
    expect(within(list).getByText('子 Agent 结论')).toBeTruthy()
    expect(within(list).getByText('检查信息架构')).toBeTruthy()
    expect(screen.queryByTestId('compact-autofix-handoff-card')).toBeNull()
    expect(screen.queryByText('主会话计划不应出现在子 Agent')).toBeNull()
    expect(screen.queryByText('主会话压缩摘要')).toBeNull()
    expect(screen.queryByRole('region', { name: '本轮变更' })).toBeNull()
    expect(screen.queryByText('960602906/Cairn#421')).toBeNull()
  })

  it('still shows parent-session attachments on the main stream', () => {
    const view = pollutedView()
    const store = makeStore(view)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <MessageStream view={view} onOpenPlan={vi.fn()} onOpenAutoFix={vi.fn()} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByTestId('compact-autofix-handoff-card')).toBeTruthy()
    expect(screen.getByText('主会话计划不应出现在子 Agent')).toBeTruthy()
  })
})

describe('DelegationPanel', () => {
  it('does not leak parent-session cards into the 委派 panel', () => {
    const view = pollutedView()
    const store = makeStore(view)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <DelegationPanel
            sessionId="s1"
            view={view}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId="r-child"
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const region = screen.getByRole('region', { name: '委派' })
    expect(within(region).getByText('子 Agent 结论')).toBeTruthy()
    expect(within(region).queryByTestId('compact-autofix-handoff-card')).toBeNull()
    expect(within(region).queryByText('主会话计划不应出现在子 Agent')).toBeNull()
    expect(within(region).queryByText('960602906/Cairn#421')).toBeNull()
  })
})
