// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { MessageStream } from './MessageStream.js'
import { model, text, ev, view, START } from './message-stream-test-helpers.js'

afterEach(cleanup)

describe('MessageStream 多步骤归组的细节', () => {
  const renderStream = (
    stream: SessionView,
    awaiting: string[] = [],
    onOpenChanges?: () => void,
    agents: unknown[] = [],
  ) => {
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: 's1',
      awaitingTurn: {},
      approvals: awaiting.length > 0 ? { s1: awaiting.map((toolCallId) => ({ toolCallId })) } : {},
      changes: {},
      changeSets: {},
      inspections: {},
      inspectRun: vi.fn(),
      settings: { providers: [] },
      agents,
      sendPrompt: vi.fn(),
    })) as unknown as SessionStore
    return render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <MessageStream view={stream} onOpenChanges={onOpenChanges} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
  }

  const base = {
    sessionId: 's1',
    lastSeq: 20,
    info: undefined,
    archived: false,
    crash: undefined,
    runs: {
      r1: {
        runId: 'r1',
        parentRunId: undefined,
        agent: { id: 'builtin.coder', version: 1 },
        turn: { turnId: 't1', status: 'completed' },
      },
      r2: { runId: 'r2', parentRunId: undefined, agent: { id: 'other.agent', version: 1 } },
    },
    runOrder: ['r1', 'r2'],
    messages: [
      {
        messageId: 'u1',
        role: 'user',
        runId: 'r1',
        turnId: 't1',
        seq: 2,
        ts: 1,
        content: text('开始'),
      },
      {
        messageId: 'a1',
        role: 'assistant',
        runId: 'r1',
        turnId: 't1',
        seq: 3,
        ts: 2,
        content: [],
        reasoning: { type: 'text', text: '想一想' },
        toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
        model,
        incomplete: false,
      },
      {
        messageId: 'a2',
        role: 'assistant',
        runId: 'r1',
        turnId: 't1',
        seq: 4,
        ts: 3,
        content: text('补充说明'),
        reasoning: { type: 'text', text: '' },
        toolCalls: [{ id: 'tc2', name: 'run_command', input: { command: 'pnpm test' } }],
        model,
        incomplete: false,
      },
      {
        messageId: 'a3',
        role: 'assistant',
        runId: 'r1',
        turnId: 't1',
        seq: 5,
        ts: 4,
        content: [],
        reasoning: undefined,
        toolCalls: [{ id: 'tc3', name: 'list_dir', input: { path: 'src' } }],
        model,
        incomplete: true,
      },
    ],
    live: {},
    tools: {
      tc1: { toolCallId: 'tc1', status: 'completed', durationMs: 10 },
      tc2: { toolCallId: 'tc2', status: 'completed', durationMs: 20 },
      tc3: { toolCallId: 'tc3', status: 'completed', durationMs: 30 },
    },
    liveToolOutput: {},
    usage: { inputTokens: 0, outputTokens: 0 },
    usageByTurn: {},
    contextTokens: undefined,
    checkpoints: [],
    restores: [],
    compaction: undefined,
    toolOutputOmitted: undefined,
    plans: [],
    reviewLoops: [],
    delegations: [],
  } as unknown as SessionView

  it('展开归组卡片时显示思考与工具，并带出计划、委派、恢复和轮次操作', async () => {
    const stream = {
      ...base,
      checkpoints: [
        {
          checkpointId: 'c1',
          reason: 'turn_start',
          seq: 1,
          runId: 'r1',
          turnId: 't1',
          createdAt: 1,
        },
      ],
      restores: [{ checkpointId: 'c1', seq: 6, ts: 6 }],
      compaction: { summary: '压缩摘要', seq: 3 },
      toolOutputOmitted: { seq: 3 },
      plans: [
        {
          planId: 'pl1',
          turnId: 't1',
          status: 'approved',
          seq: 6,
          runId: 'r1',
          content: {
            goal: '归组验证',
            files: [],
            steps: [],
            risks: '',
            verification: '',
            markdown: '',
          },
          steps: [],
        },
      ],
      delegations: [
        {
          childRunId: 'child1',
          parentRunId: 'r1',
          agent: { id: 'a', version: 1 },
          task: '补测试',
          workspace: 'isolated',
          workspacePath: '/w',
          turnId: 't1',
          createdAt: 1,
          completed: undefined,
        },
      ],
    } as unknown as SessionView
    renderStream(stream, [], vi.fn())

    expect(screen.getByText('较早的对话已压缩')).toBeTruthy()
    expect(screen.getByText('较早的工具输出已省略，以腾出上下文。')).toBeTruthy()
    expect(screen.getByText('智能体')).toBeTruthy()

    expect(screen.getByText('补充说明')).toBeTruthy()
    const readActivity = screen.getByRole('button', { name: /读取 a\.ts/ })
    await userEvent.click(readActivity)
    expect(screen.getAllByText('想一想').length).toBeGreaterThan(0)
    expect(screen.getAllByText('a.ts').length).toBeGreaterThan(0)
    const activity = screen.getByRole('button', { name: /查看目录 src/ })
    expect(activity.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(activity)
    expect(activity.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('pnpm test')).toBeTruthy()
    expect(screen.getByText('已停止 — 回复未完成')).toBeTruthy()
    expect(screen.getByText('计划')).toBeTruthy()
    expect(screen.queryByRole('article', { name: '委派任务：补测试' })).toBeNull()
    expect(screen.getByRole('button', { name: '撤销本轮' })).toBeTruthy()
  })

  it('运行中的归组同样默认收起，用户的展开选择在状态变化后保留', async () => {
    const live = {
      ...base,
      live: {
        l1: {
          messageId: 'l1',
          runId: 'r1',
          turnId: 't1',
          text: '',
          reasoning: '',
          lastDeltaSeq: 5,
          startedAt: 3,
        },
      },
    } as unknown as SessionView
    const rendered = renderStream(live)
    const running = screen.getByRole('button', { name: /查看目录 src/ })
    expect(running.getAttribute('aria-expanded')).toBe('false')

    await userEvent.click(running)
    expect(running.getAttribute('aria-expanded')).toBe('true')

    // 本轮结束后组头仍折叠，用户手动展开后不会被自动收起
    rendered.rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider
          store={
            createStore<Record<string, unknown>>(() => ({
              activeSessionId: 's1',
              awaitingTurn: {},
              approvals: {},
              changes: {},
              changeSets: {},
              inspections: {},
              inspectRun: vi.fn(),
              settings: { providers: [] },
              agents: [],
              sendPrompt: vi.fn(),
            })) as unknown as SessionStore
          }
        >
          <MessageStream view={base} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const done = screen.getByRole('button', { name: /查看目录 src/ })
    expect(done.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(done)
    expect(done.getAttribute('aria-expanded')).toBe('false')
  })

  it('已经结束的轮次组头不闪，图标是完成的弱色', () => {
    renderStream(base)
    const done = screen.getByRole('button', { name: /查看目录 src/ })
    expect(done.querySelector('.animate-shimmer')).toBeNull()
    expect(done.querySelector('svg[data-tool-icon="list_dir"]')?.getAttribute('class')).toContain(
      'text-muted',
    )
  })

  it('正在运行的这一轮，末尾的活动组在闪', () => {
    const stream = {
      ...base,
      runs: {
        r1: {
          ...base.runs.r1,
          turn: { turnId: 't1', status: 'running' },
          state: 'thinking',
        },
      },
      runOrder: ['r1'],
    } as unknown as SessionView
    renderStream(stream)
    const latest = screen.getByRole('button', { name: /查看目录 src/ })
    expect(latest.getAttribute('data-activity-group')).not.toBeNull()
    expect(latest.querySelector('.animate-shimmer')).toBeTruthy()
  })

  it('组里有没跑完的工具时活动组会闪', () => {
    const stream = {
      ...base,
      tools: { ...base.tools, tc1: { ...base.tools.tc1!, status: 'running' } },
    } as unknown as SessionView
    renderStream(stream)
    const activity = screen.getByRole('button', { name: /读取 a\.ts/ })
    expect(activity.querySelector('.animate-shimmer')).toBeTruthy()
  })

  it('等待审批的步骤不改变组头，也不自动展开', async () => {
    const stream = {
      ...base,
      tools: { ...base.tools, tc2: { ...base.tools.tc2!, status: 'requested' as const } },
    } as unknown as SessionView
    renderStream(stream, ['tc2'])
    const activity = screen.getByRole('button', { name: /查看目录 src/ })
    expect(activity.getAttribute('aria-expanded')).toBe('false')
    expect(activity.textContent).not.toContain('等待审批')
    // 展开后，等待审批写在步骤行本身
    await userEvent.click(activity)
    expect(screen.getByText('等待审批')).toBeTruthy()
  })

  it('用户取消的工具不改变组头，也不使用失败或横杠图形', async () => {
    const stream = {
      ...base,
      runs: { ...base.runs, r1: { ...base.runs.r1, turn: { turnId: 't1', status: 'aborted' } } },
      tools: { ...base.tools, tc2: { toolCallId: 'tc2', status: 'cancelled', durationMs: 20 } },
    } as unknown as SessionView
    renderStream(stream)
    // 组头只说最新一步，取消状态写在步骤行里。
    const activity = screen.getByRole('button', { name: /查看目录 src/ })
    expect(activity.textContent).not.toContain('已取消')
    expect(activity.querySelector('svg.lucide-minus')).toBeNull()
    expect(activity.querySelector('svg[data-tool-icon="list_dir"]')).toBeTruthy()
    expect(activity.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(activity)
    expect(screen.getByText('已取消')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /失败/ })).toBeNull()
  })

  /** 一组两步工具，第二步是命令，退出码固定为 1；`recovered` 时再补一步跑成功的步骤。 */
  const failingTurn = (recovered: boolean) =>
    view([
      ...START,
      ev(5, 'run.state.changed', { from: 'idle', to: 'tooling' }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        model,
        toolCalls: [
          { id: 'tc1', name: 'read_file', input: { path: 'a.ts' } },
          { id: 'tc2', name: 'run_command', input: { command: 'pnpm test' } },
          ...(recovered ? [{ id: 'tc3', name: 'read_file', input: { path: 'b.ts' } }] : []),
        ],
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(8, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 5,
      }),
      ev(9, 'tool.requested', {
        toolCallId: 'tc2',
        name: 'run_command',
        input: { command: 'pnpm test' },
      }),
      ev(10, 'tool.completed', {
        toolCallId: 'tc2',
        output: text('boom'),
        truncated: false,
        durationMs: 5,
        display: {
          kind: 'terminal',
          exitCode: 1,
          timedOut: false,
          aborted: false,
          durationMs: 5,
          shell: 'bash',
          cwd: '/w',
          chunks: [],
          omittedChars: 0,
        },
      }),
      ...(recovered
        ? [
            ev(11, 'tool.requested', {
              toolCallId: 'tc3',
              name: 'read_file',
              input: { path: 'b.ts' },
            }),
            ev(12, 'tool.completed', {
              toolCallId: 'tc3',
              output: text('ok'),
              truncated: false,
              durationMs: 5,
            }),
          ]
        : []),
      ev(recovered ? 13 : 11, 'turn.completed', { durationMs: 20 }),
    ])

  it('最后一步命令非零退出时组头仍说最新一步，图标标红，界面保持折叠', () => {
    renderStream(failingTurn(false))
    const activity = screen.getByRole('button', { name: /运行 pnpm test/ })
    expect(activity.getAttribute('aria-expanded')).toBe('false')
    expect(activity.textContent).not.toContain('失败')
    const icon = activity.querySelector('svg[data-tool-icon="run_command"]')!
    expect(icon.getAttribute('class')).toContain('text-danger')
  })

  it('非零退出后又有别的步骤跑完，组头回到最新一步而不是停在失败', () => {
    renderStream(failingTurn(true))
    const activity = screen.getByRole('button', { name: /读取 b\.ts/ })
    expect(activity.getAttribute('aria-expanded')).toBe('false')
  })

  it('加载技能时组头把技能名带进摘要', () => {
    const stream = view([
      ...START,
      ev(5, 'run.state.changed', { from: 'idle', to: 'tooling' }),
      ev(6, 'message.assistant.completed', {
        messageId: 'a1',
        content: [],
        model,
        toolCalls: [
          { id: 'tc1', name: 'read_file', input: { path: 'a.ts' } },
          { id: 'tc2', name: 'load_skill', input: { name: 'debug' } },
        ],
      }),
      ev(7, 'tool.requested', { toolCallId: 'tc1', name: 'read_file', input: { path: 'a.ts' } }),
      ev(8, 'tool.completed', {
        toolCallId: 'tc1',
        output: text('ok'),
        truncated: false,
        durationMs: 5,
      }),
      ev(9, 'tool.requested', {
        toolCallId: 'tc2',
        name: 'load_skill',
        input: { name: 'debug' },
      }),
    ])
    renderStream(stream)
    expect(screen.getByRole('button', { name: /debug/ })).toBeTruthy()
  })

  it('把最终正文的思考放在正文上方，轮次操作仍在正文下方', () => {
    renderStream(
      view([
        ...START,
        ev(5, 'message.assistant.completed', {
          messageId: 'a1',
          content: text('最终答案'),
          reasoning: { type: 'text', text: '想一想' },
          model,
        }),
        ev(6, 'turn.completed', { durationMs: 10 }),
      ]),
    )
    const reasoning = screen.getByRole('button', { name: /思考/ })
    const answer = screen.getByText('最终答案')
    expect(
      reasoning.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const actions = screen.getByRole('button', { name: '复制本轮回复' })
    expect(answer.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('从第一条消息开始的归组与单独的思考步骤', () => {
    const started = {
      ...base,
      messages: [
        {
          messageId: 'a1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 3,
          ts: 2,
          content: [],
          reasoning: { type: 'text', text: '' },
          toolCalls: [],
          model,
          incomplete: false,
        },
        {
          messageId: 'a2',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 4,
          ts: 3,
          content: [],
          reasoning: { type: 'text', text: '第二步' },
          toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
          model,
          incomplete: false,
        },
      ],
    } as unknown as SessionView
    renderStream(started)
    // 组头只说最新一步，默认折叠
    expect(screen.getByRole('button', { name: /读取 a\.ts/ }).getAttribute('aria-expanded')).toBe(
      'false',
    )
    cleanup()

    const single = {
      ...base,
      messages: [
        {
          messageId: 'u1',
          role: 'user',
          runId: 'r1',
          turnId: 't1',
          seq: 2,
          ts: 1,
          content: text('开始'),
        },
        {
          messageId: 'a1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 3,
          ts: 2,
          content: [],
          reasoning: { type: 'text', text: '只想一下' },
          toolCalls: [],
          model,
          incomplete: false,
        },
      ],
    } as unknown as SessionView
    renderStream(single)
    expect(screen.queryByRole('button', { name: /个步骤/ })).toBeNull()
    const trigger = screen.getByRole('button', { name: /思考/ })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('只想一下')
  })

  it('复制本轮回复后显示已复制，剪贴板失败时保持原样', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const stream = view([
      ...START,
      ev(5, 'message.assistant.completed', { messageId: 'a1', content: text('结果'), model }),
      ev(6, 'turn.completed', { durationMs: 10 }),
    ])
    const rendered = renderStream(stream)
    await userEvent.click(screen.getByRole('button', { name: '复制本轮回复' }))
    expect(writeText).toHaveBeenCalledWith('结果')
    expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy()
    rendered.unmount()

    const failing = vi.fn().mockRejectedValue(new Error('no clipboard'))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: failing },
    })
    renderStream(stream)
    await userEvent.click(screen.getByRole('button', { name: '复制本轮回复' }))
    expect(screen.getByRole('button', { name: '复制本轮回复' })).toBeTruthy()
  })

  it('本轮仍在运行时组头也保持折叠，用摘要而不是状态词', () => {
    const stream = {
      ...base,
      runOrder: ['r1'],
      runs: {
        ...base.runs,
        r1: { ...base.runs.r1, turn: { turnId: 't1', status: 'running' } },
      },
    } as unknown as SessionView
    renderStream(stream)
    expect(screen.getByRole('button', { name: /查看目录 src/ }).getAttribute('aria-expanded')).toBe(
      'false',
    )
  })

  it('宿主退出导致的中断使用中断文案', () => {
    renderStream(view([...START, ev(5, 'turn.aborted', { reason: 'shutdown' })]))
    expect(screen.getByText('本轮已中断，可以继续对话。')).toBeTruthy()
  })

  it('folds empty live thinking into the activity group header instead of a loose row', () => {
    const stream = {
      ...base,
      messages: [base.messages[0]],
      live: {
        l1: {
          messageId: 'l1',
          runId: 'r1',
          turnId: 't1',
          text: '',
          reasoning: '',
          lastDeltaSeq: 1,
          startedAt: 1,
        },
      },
    } as unknown as SessionView
    renderStream(stream)
    const group = screen.getByRole('button', { name: /思考过程/ })
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('思考中').closest('[aria-hidden="true"]')).toBeTruthy()
  })

  it('归组会收集没有工具但有后续工具的思考步骤，并在不连续处停止', () => {
    const stream = {
      ...base,
      runOrder: ['r1'],
      messages: [
        {
          messageId: 'a1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 3,
          ts: 2,
          content: [],
          reasoning: undefined,
          toolCalls: [{ id: 'tc1', name: 'read_file', input: { path: 'a.ts' } }],
          model,
          incomplete: false,
        },
        {
          messageId: 'a2',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 4,
          ts: 3,
          content: [],
          reasoning: undefined,
          toolCalls: [],
          model,
          incomplete: false,
        },
        {
          messageId: 'a3',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 5,
          ts: 4,
          content: [],
          reasoning: { type: 'text', text: '' },
          toolCalls: [],
          model,
          incomplete: false,
        },
        {
          messageId: 'a4',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 6,
          ts: 5,
          content: [],
          reasoning: undefined,
          toolCalls: [{ id: 'tc2', name: 'list_dir', input: { path: 'src' } }],
          model,
          incomplete: false,
        },
        {
          messageId: 'a5',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 7,
          ts: 6,
          content: [],
          reasoning: undefined,
          toolCalls: [],
          model,
          incomplete: false,
        },
      ],
    } as unknown as SessionView
    renderStream(stream, [], vi.fn())
    expect(screen.getByRole('button', { name: /查看目录 src/ })).toBeTruthy()
  })

  it('失败但没有错误详情时使用未知错误说明', () => {
    const stream = {
      ...base,
      runOrder: ['r1'],
      runs: {
        ...base.runs,
        r1: {
          ...base.runs.r1,
          turn: { turnId: 't1', status: 'failed', error: undefined },
        },
      },
      messages: [base.messages[0]],
    } as unknown as SessionView
    renderStream(stream)
    expect(screen.getByText(/^本轮失败：/)).toBeTruthy()
  })

  it('新出现的归组播放入场动画', () => {
    const tree = (stream: SessionView) => (
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider
          store={
            createStore<Record<string, unknown>>(() => ({
              activeSessionId: 's1',
              awaitingTurn: {},
              approvals: {},
              changes: {},
              changeSets: {},
              inspections: {},
              inspectRun: vi.fn(),
              settings: { providers: [] },
              agents: [],
              sendPrompt: vi.fn(),
            })) as unknown as SessionStore
          }
        >
          <MessageStream view={stream} />
        </SessionStoreProvider>
      </I18nextProvider>
    )
    const initial = { ...base, messages: [base.messages[0]] } as unknown as SessionView
    const rendered = render(tree(initial))
    rendered.rerender(tree(base))
    expect(screen.getByRole('button', { name: /查看目录 src/ })).toBeTruthy()
    expect(document.querySelector('.animate-message-in')).toBeTruthy()
  })

  it('归组找不到运行或 Agent 摘要时回退到 Agent id', () => {
    // 运行不在 view.runs 里：按未知 Agent 渲染，不回退到任何名字
    const unknown = {
      ...base,
      runs: {},
      runOrder: [],
      messages: base.messages.slice(1),
    } as unknown as SessionView
    const first = renderStream(unknown, [], undefined, [
      {
        agentId: 'builtin.coder',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
      },
    ])
    expect(screen.getByRole('button', { name: /查看目录 src/ })).toBeTruthy()
    first.unmount()

    // 有 Agent 摘要时使用摘要里的名字
    const summary = renderStream(base, [], undefined, [
      {
        agentId: 'builtin.coder',
        name: { 'zh-CN': '编程助手', 'en-US': 'Coder' },
      },
    ])
    expect(screen.getByRole('button', { name: /查看目录 src/ })).toBeTruthy()
    summary.unmount()

    // 只有 Agent id、没有摘要时显示 id
    const other = {
      ...base,
      runOrder: ['r1'],
      runs: {
        r1: { ...base.runs.r1, agent: { id: 'other.agent', version: 1 } },
      },
    } as unknown as SessionView
    renderStream(other)
    expect(screen.getByRole('button', { name: /查看目录 src/ })).toBeTruthy()
  })

  it('说明崩溃、等待重试与其他限额', () => {
    const crash = renderStream({
      ...base,
      crash: { code: 'host.crashed', message: '' },
    } as unknown as SessionView)
    expect(screen.getByText('Agent 进程意外退出，可以从最后保存的位置继续。')).toBeTruthy()
    crash.unmount()

    const missingKey = renderStream({
      ...base,
      crash: {
        code: 'host.start_failed',
        params: { cause: 'credentials.missing' },
      },
    } as unknown as SessionView)
    expect(
      screen.getByText('本轮失败：这个供应商还没有保存 API Key。请到设置里重新粘贴 Key'),
    ).toBeTruthy()
    missingKey.unmount()

    const startTimeout = renderStream({
      ...base,
      crash: {
        code: 'host.start_failed',
        params: { cause: 'rpc.timeout' },
      },
    } as unknown as SessionView)
    expect(screen.getByText('Agent 进程启动超时，请重试或继续。')).toBeTruthy()
    startTimeout.unmount()

    // 重试等待按秒倒数：计时用假时钟，避免真的等 5 秒
    const retryAt = Date.now()
    vi.useFakeTimers()
    vi.setSystemTime(retryAt)
    try {
      const retrying = renderStream({
        ...base,
        runOrder: ['r1'],
        runs: {
          ...base.runs,
          r1: {
            ...base.runs.r1,
            turn: {
              turnId: 't1',
              status: 'running',
              retry: {
                attempt: 1,
                maxRetries: 3,
                delayMs: 5000,
                error: { code: 'model.error' },
                at: retryAt,
              },
            },
          },
        },
      } as unknown as SessionView)
      expect(screen.getByText(/模型请求失败/)).toBeTruthy()
      expect(screen.getByText(/5 秒后重试/)).toBeTruthy()
      act(() => vi.advanceTimersByTime(1000))
      expect(screen.getByText(/4 秒后重试/)).toBeTruthy()
      act(() => vi.advanceTimersByTime(3000))
      expect(screen.getByText(/1 秒后重试/)).toBeTruthy()
      retrying.unmount()
    } finally {
      vi.useRealTimers()
    }

    renderStream({
      ...base,
      runOrder: ['r1'],
      runs: {
        ...base.runs,
        r1: {
          ...base.runs.r1,
          turn: {
            turnId: 't1',
            status: 'failed',
            limitReached: { limit: 'maxConsecutiveToolErrors', value: 2 },
            error: { code: 'run.limit_reached' },
          },
        },
      },
    } as unknown as SessionView)
    expect(screen.getByText(/工具调用连续失败 2 次/)).toBeTruthy()
  })
})
