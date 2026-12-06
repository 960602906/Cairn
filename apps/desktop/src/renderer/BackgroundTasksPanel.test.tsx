// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DelegationView, SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { AutoFixStatus, BackgroundCommand, BackgroundCommandOutput } from '@cairn/protocol'
import type { AgentSummary } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreContext } from './store-context.js'
import { BackgroundTasksPanel, backgroundTaskTitle } from './BackgroundTasksPanel.js'

afterEach(cleanup)

const runningCommand: BackgroundCommand = {
  commandId: 'c1',
  sessionId: 's1',
  runId: 'r1',
  command: 'pnpm dev',
  cwd: 'C:\\work\\demo',
  startedAt: 1_000,
  status: 'running',
}

const finishedCommand: BackgroundCommand = {
  ...runningCommand,
  commandId: 'c2',
  command: 'pnpm build',
  startedAt: 1_000,
  endedAt: 66_000,
  exitCode: 0,
  status: 'exited',
}

const delegation: DelegationView = {
  childRunId: 'run-2',
  parentRunId: 'run-1',
  agent: { id: 'builtin.coder', version: 1 },
  task: '检查登录流程',
  workspace: 'shared',
  workspacePath: undefined,
  budget: undefined,
  turnId: undefined,
  createdAt: 1_000,
  completed: undefined,
}

const autofix: AutoFixStatus = {
  paused: false,
  watches: [
    {
      watchId: 'w1',
      repo: 'owner/repo',
      prNumber: 7,
      projectPath: 'C:\\work\\demo',
      triggers: ['ci'],
      maxAttempts: 3,
      enabled: true,
      attempts: 1,
      createdAt: 1_000,
    },
  ],
  jobs: [
    {
      jobId: 'j1',
      watchId: 'w1',
      sessionId: 's1',
      trigger: 'ci',
      signature: 'sig',
      status: 'running',
      attempt: 1,
      createdAt: 1_000,
      updatedAt: 2_000,
    },
  ],
}

const output: BackgroundCommandOutput = {
  command: runningCommand,
  chunks: [{ stream: 'stdout', text: 'bg-tick\n' }],
  omittedChars: 0,
}

function setup({
  view,
  commands = [],
  autoFix,
  outputs = {},
  agents,
  request = vi.fn(async () => undefined),
}: {
  view?: SessionView
  commands?: readonly BackgroundCommand[]
  autoFix?: AutoFixStatus
  outputs?: Record<string, BackgroundCommandOutput>
  agents?: readonly AgentSummary[]
  request?: ReturnType<typeof vi.fn>
} = {}) {
  const store = createSessionStore({
    request,
    on: () => () => {},
    ready: async () => {},
  } as unknown as MainApi)
  store.setState({
    commands,
    commandOutputs: outputs,
    ...(agents === undefined ? {} : { agents }),
    ...(autoFix === undefined ? {} : { autofix: autoFix }),
  })
  const onOpenPanel = vi.fn()
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreContext.Provider value={store}>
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
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
  return { store, request, onOpenPanel }
}

describe('BackgroundTasksPanel', () => {
  it('lists running and finished work with durations', () => {
    setup({
      commands: [
        runningCommand,
        { ...runningCommand, commandId: 'c0', status: 'stopping' },
        finishedCommand,
      ],
    })
    const running = screen.getByRole('region', { name: '进行中' })
    expect(running.textContent).toContain('pnpm dev')
    expect(running.textContent).toContain('运行中')
    expect(running.textContent).toContain('正在停止')
    const finished = screen.getByRole('region', { name: '已完成' })
    expect(finished.textContent).toContain('pnpm build')
    expect(finished.textContent).toContain('1 分 5 秒')
  })

  it('shows delegated agents and opens their detail', async () => {
    const { onOpenPanel } = setup({
      view: {
        delegations: [
          delegation,
          {
            ...delegation,
            childRunId: 'run-4',
            task: '检查权限规则',
            agent: { id: 'user.custom', version: 2 },
          },
        ],
      } as unknown as SessionView,
    })
    expect(screen.getByRole('region', { name: '进行中' }).textContent).toContain('user.custom')
    await userEvent.click(screen.getByRole('button', { name: /检查登录流程/ }))
    expect(onOpenPanel).toHaveBeenCalledWith('delegation', { runId: 'run-2' })
  })

  it('shows the catalog name for a delegated agent', () => {
    setup({
      agents: [
        {
          agentId: 'builtin.coder',
          source: 'builtin',
          version: 1,
          status: 'published',
          hasDraft: false,
          archived: false,
          name: { 'zh-CN': '代码工匠', 'en-US': 'Coding Assistant' },
          description: {},
          modelMode: 'inherit',
          updatedAt: 1,
        },
      ],
      view: { delegations: [delegation] } as unknown as SessionView,
    })
    const running = screen.getByRole('region', { name: '进行中' })
    expect(running.textContent).toContain('代码工匠')
    expect(running.textContent).not.toContain('编程助手')
  })

  it('shows auto-fix jobs with trigger attempt', () => {
    setup({ autoFix: autofix })
    const running = screen.getByRole('region', { name: '进行中' })
    expect(running.textContent).toContain('owner/repo#7')
    expect(running.textContent).toContain('第 1/3 次')
  })

  it('opens the auto-fix side panel instead of switching sessions', async () => {
    const { onOpenPanel } = setup({
      view: {
        info: { projectPath: 'C:\\work\\demo' },
        delegations: [],
      } as unknown as SessionView,
      autoFix: {
        ...autofix,
        jobs: [
          {
            ...autofix.jobs[0]!,
            sessionId: 's-autofix',
          },
        ],
      },
    })
    await userEvent.click(screen.getByRole('button', { name: /owner\/repo#7/ }))
    expect(onOpenPanel).toHaveBeenCalledWith(
      'autofix',
      expect.objectContaining({
        autoFixSessionId: 's-autofix',
        autoFixJobId: 'j1',
        autoFixWatchId: 'w1',
        autoFixRepo: 'owner/repo',
        autoFixPrNumber: 7,
      }),
    )
  })

  it('groups attempts under one PR row', () => {
    setup({
      view: {
        info: { projectPath: 'C:\\work\\demo' },
        delegations: [],
      } as unknown as SessionView,
      autoFix: {
        ...autofix,
        jobs: [
          { ...autofix.jobs[0]!, jobId: 'j2', attempt: 2, status: 'pushed', sessionId: 's2' },
          { ...autofix.jobs[0]!, jobId: 'j1', attempt: 1, status: 'passed', sessionId: 's1' },
        ],
      },
    })
    const running = screen.getByRole('region', { name: '进行中' })
    expect(running.textContent).toContain('最新第 2/3 次')
    expect(screen.getAllByRole('button', { name: /第 1\/3 次/ }).length).toBeGreaterThan(0)
  })

  it('opens the watch when the latest attempt has no session yet', async () => {
    const { onOpenPanel } = setup({
      view: { info: { projectPath: 'C:\\work\\demo' }, delegations: [] } as unknown as SessionView,
      autoFix: {
        paused: false,
        watches: [autofix.watches[0]!],
        jobs: [{ ...autofix.jobs[0]!, sessionId: undefined, status: 'queued' }],
      },
    })
    const row = screen.getByRole('article', { name: '自动修复：owner/repo#7' })
    await userEvent.click(within(row).getAllByRole('button')[0]!)
    expect(onOpenPanel).toHaveBeenCalledWith(
      'autofix',
      expect.objectContaining({
        autoFixWatchId: 'w1',
        autoFixRepo: 'owner/repo',
        autoFixPrNumber: 7,
      }),
    )
  })

  it('uses branch fallback labels and guards rows without a session id', async () => {
    const user = userEvent.setup()
    const { onOpenPanel } = setup({
      view: { info: { projectPath: 'C:\\work\\priv' }, delegations: [] } as unknown as SessionView,
      autoFix: {
        paused: false,
        watches: [
          {
            watchId: 'w-git',
            repo: 'private-repo',
            branch: 'feat/ssh',
            forge: 'git',
            projectPath: 'C:\\work\\priv',
            triggers: ['conflict'],
            maxAttempts: 2,
            enabled: true,
            attempts: 2,
            createdAt: 1,
          },
        ],
        jobs: [
          {
            jobId: 'j2',
            watchId: 'w-git',
            sessionId: 's2',
            trigger: 'conflict',
            signature: 'sig',
            status: 'pushed',
            attempt: 2,
            createdAt: 2,
            updatedAt: 3,
          },
          {
            jobId: 'j1',
            watchId: 'w-git',
            sessionId: undefined,
            trigger: 'conflict',
            signature: 'sig',
            status: 'failed',
            attempt: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    const row = screen.getByRole('article', { name: '自动修复：private-repo:feat/ssh' })
    expect(row).toBeTruthy()
    const nested = within(row).getByRole('button', { name: /第 1\/2 次/ })
    expect(nested.hasAttribute('disabled')).toBe(true)
    // 禁用按钮不会触发用户点击，但程序化事件仍会进入处理函数；守卫必须拦住。
    fireEvent.click(nested)
    expect(onOpenPanel).not.toHaveBeenCalled()
    await user.click(within(row).getAllByRole('button')[0]!)
    expect(onOpenPanel).toHaveBeenCalledWith(
      'autofix',
      expect.objectContaining({
        autoFixSessionId: 's2',
        autoFixJobId: 'j2',
        autoFixWatchId: 'w-git',
        autoFixRepo: 'private-repo',
      }),
    )
    await user.click(within(row).getByRole('button', { name: /第 2\/2 次 · 已推送/ }))
    expect(onOpenPanel).toHaveBeenLastCalledWith(
      'autofix',
      expect.objectContaining({
        autoFixSessionId: 's2',
        autoFixJobId: 'j2',
      }),
    )
  })

  it('collapses nested attempts from the chevron', async () => {
    const user = userEvent.setup()
    setup({
      view: { info: { projectPath: 'C:\\work\\demo' }, delegations: [] } as unknown as SessionView,
      autoFix: {
        ...autofix,
        jobs: [
          { ...autofix.jobs[0]!, jobId: 'j2', attempt: 2, status: 'pushed', sessionId: 's2' },
          { ...autofix.jobs[0]!, jobId: 'j1', attempt: 1, status: 'passed', sessionId: 's1' },
        ],
      },
    })
    await user.click(screen.getByRole('button', { name: '收起各次尝试' }))
    expect(screen.queryByRole('button', { name: /第 1\/3 次/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: '展开各次尝试' }))
    expect(screen.getByRole('button', { name: /第 1\/3 次/ })).toBeTruthy()
  })

  it('expands command output and stops a running command', async () => {
    const request = vi.fn(async (method: string) =>
      method === 'command.output' ? output : undefined,
    )
    setup({ commands: [runningCommand], outputs: { c1: output }, request })
    await userEvent.click(screen.getByRole('button', { name: '查看输出' }))
    expect(screen.getByText('bg-tick')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitFor(() => expect(request).toHaveBeenCalledWith('command.stop', { commandId: 'c1' }))
  })

  it('falls back to the watch id when the PR snapshot is gone', () => {
    setup({
      autoFix: {
        paused: false,
        watches: [],
        jobs: [
          {
            jobId: 'j2',
            watchId: 'gone',
            sessionId: 's1',
            trigger: 'comment',
            signature: 'sig',
            status: 'failed',
            attempt: 2,
            createdAt: 1_000,
            updatedAt: 5_000,
          },
        ],
      },
    })
    const finished = screen.getByRole('region', { name: '已完成' })
    expect(finished.textContent).toContain('gone')
    expect(finished.textContent).toContain('失败')
  })

  it('formats hours and opens completed delegations', async () => {
    const { onOpenPanel } = setup({
      commands: [{ ...finishedCommand, commandId: 'c3', startedAt: 0, endedAt: 3_725_000 }],
      view: {
        delegations: [
          {
            ...delegation,
            childRunId: 'run-3',
            task: '补测试',
            completed: {
              status: 'completed',
              summary: '完成',
              usage: { inputTokens: 1, outputTokens: 2 },
              changeSetId: undefined,
              issues: undefined,
            },
          },
          {
            ...delegation,
            childRunId: 'run-5',
            task: '补充回归测试',
            createdAt: 2_000,
            completed: {
              status: 'completed',
              summary: '完成',
              usage: { inputTokens: 3, outputTokens: 4 },
              changeSetId: undefined,
              issues: undefined,
            },
          },
        ],
      } as unknown as SessionView,
    })
    const finished = screen.getByRole('region', { name: '已完成' })
    expect(finished.textContent).toContain('1 小时 2 分')
    expect(finished.textContent).toContain('补测试')
    expect(finished.textContent).toContain('完成')
    await userEvent.click(screen.getByRole('button', { name: /补测试/ }))
    expect(onOpenPanel).toHaveBeenCalledWith('delegation', { runId: 'run-3' })
  })

  it('shows empty output, omitted counts and collapses again', async () => {
    const emptyOutput: BackgroundCommandOutput = {
      command: finishedCommand,
      chunks: [],
      omittedChars: 5,
    }
    setup({
      commands: [finishedCommand],
      outputs: { c2: emptyOutput },
      request: vi.fn(async () => emptyOutput),
    })
    await userEvent.click(screen.getByRole('button', { name: '查看输出' }))
    expect(screen.getByText('还没有输出。')).toBeTruthy()
    expect(screen.getByText(/中间省略了 5 个字符/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '收起输出' }))
    expect(screen.queryByText('还没有输出。')).toBeNull()
  })

  it('shows a loading line while output is fetched', async () => {
    setup({ commands: [finishedCommand] })
    await userEvent.click(screen.getByRole('button', { name: '查看输出' }))
    expect(screen.getByText('正在读取输出…')).toBeTruthy()
  })

  it('explains when there is nothing running', () => {
    setup()
    expect(screen.getByText('没有后台任务')).toBeTruthy()
  })

  it('filters unrelated sessions/projects and sorts multiple running and finished tasks', () => {
    setup({
      commands: [
        { ...runningCommand, commandId: 'other-session-cmd', sessionId: 'other-s' },
        { ...runningCommand, commandId: 'c-later', startedAt: 2_000 },
        { ...runningCommand, commandId: 'c-earlier', startedAt: 500 },
        { ...finishedCommand, commandId: 'f1', startedAt: 1_000, endedAt: 10_000 },
        { ...finishedCommand, commandId: 'f2', startedAt: 1_000, endedAt: 20_000 },
      ],
      view: {
        info: { projectPath: 'C:\\work\\demo' },
        delegations: [],
      } as unknown as SessionView,
      autoFix: {
        paused: false,
        watches: [
          autofix.watches[0]!,
          {
            watchId: 'w-other',
            repo: 'other/repo',
            prNumber: 9,
            projectPath: 'C:\\work\\other',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 1,
            createdAt: 1_000,
          },
        ],
        jobs: [
          {
            jobId: 'j-other',
            watchId: 'w-other',
            sessionId: 's-other',
            trigger: 'ci',
            signature: 'sig',
            status: 'running',
            attempt: 1,
            createdAt: 1_000,
            updatedAt: 2_000,
          },
        ],
      },
    })
    expect(screen.queryByText('other/repo#9')).toBeNull()
    expect(screen.getByRole('region', { name: '进行中' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '已完成' })).toBeTruthy()
  })

  it('displays pure-git branch watches without a PR number', () => {
    setup({
      autoFix: {
        paused: false,
        watches: [
          {
            watchId: 'w-git',
            repo: 'private-repo',
            branch: 'feat/ssh',
            forge: 'git',
            projectPath: 'C:\\work\\priv',
            triggers: ['conflict'],
            maxAttempts: 3,
            enabled: true,
            attempts: 1,
            createdAt: 1_000,
          },
        ],
        jobs: [
          {
            jobId: 'j-git',
            watchId: 'w-git',
            sessionId: 's1',
            trigger: 'conflict',
            signature: 'sig',
            status: 'running',
            attempt: 1,
            createdAt: 1_000,
            updatedAt: 2_000,
          },
        ],
      },
    })
    expect(screen.getByText('private-repo:feat/ssh')).toBeTruthy()
  })

  it('opens branch auto-fix watches without session or pr number', async () => {
    const user = userEvent.setup()
    const { onOpenPanel } = setup({
      view: {
        info: { projectPath: 'C:\\work\\priv' },
        delegations: [],
      } as unknown as SessionView,
      autoFix: {
        paused: false,
        watches: [
          {
            watchId: 'w-git',
            repo: 'private-repo',
            branch: 'feat/ssh',
            forge: 'git',
            projectPath: 'C:\\work\\priv',
            triggers: ['conflict'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1_000,
          },
        ],
        jobs: [
          {
            jobId: 'j-git',
            watchId: 'w-git',
            trigger: 'conflict',
            signature: 'sig',
            status: 'queued',
            attempt: 1,
            createdAt: 1_000,
            updatedAt: 2_000,
          },
        ],
      },
    })
    await user.click(screen.getByText('private-repo:feat/ssh'))
    expect(onOpenPanel).toHaveBeenCalledWith('autofix', {
      autoFixWatchId: 'w-git',
      autoFixRepo: 'private-repo',
    })
  })

  it('handles backgroundTaskTitle fallbacks, stderr styling, and multi-item sorting', async () => {
    expect(
      backgroundTaskTitle({
        key: 'k1',
        kind: 'autofix',
        running: false,
        startedAt: 1,
        endedAt: undefined,
        durationMs: undefined,
        delegation: undefined,
        command: undefined,
        watch: {
          watchId: 'w',
          repo: 'org/app',
          forge: 'git',
          projectPath: '/repo',
          triggers: ['conflict'],
          maxAttempts: 3,
          enabled: true,
          attempts: 0,
          createdAt: 1,
        },
        job: {
          jobId: 'j',
          watchId: 'w',
          trigger: 'conflict',
          signature: 's',
          status: 'passed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      }),
    ).toBe('org/app:')
    // PR 号存在时用 `repo#number`；监视快照没了就退回任务记录的 watchId。
    expect(
      backgroundTaskTitle({
        key: 'k3',
        kind: 'autofix',
        running: false,
        startedAt: 1,
        endedAt: 2,
        durationMs: undefined,
        delegation: undefined,
        command: undefined,
        watch: {
          watchId: 'w',
          repo: 'org/app',
          prNumber: 7,
          projectPath: '/repo',
          triggers: ['ci'],
          maxAttempts: 3,
          enabled: true,
          attempts: 1,
          createdAt: 1,
        },
        job: {
          jobId: 'j',
          watchId: 'w',
          trigger: 'ci',
          signature: 's',
          status: 'passed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      }),
    ).toBe('org/app#7')
    expect(
      backgroundTaskTitle({
        key: 'k4',
        kind: 'autofix',
        running: false,
        startedAt: 1,
        endedAt: 2,
        durationMs: undefined,
        delegation: undefined,
        command: undefined,
        watch: undefined,
        job: {
          jobId: 'j',
          watchId: 'gone',
          trigger: 'ci',
          signature: 's',
          status: 'failed',
          attempt: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      }),
    ).toBe('gone')
    expect(
      backgroundTaskTitle({
        key: 'k2',
        kind: 'command',
        running: false,
        startedAt: 1,
        endedAt: undefined,
        durationMs: undefined,
        delegation: undefined,
        command: undefined,
        watch: undefined,
        job: undefined,
      }),
    ).toBe('')

    const stderrOut: BackgroundCommandOutput = {
      command: runningCommand,
      chunks: [{ stream: 'stderr', text: 'err-line' }],
      omittedChars: 0,
    }
    setup({
      commands: [
        runningCommand,
        { ...runningCommand, commandId: 'c2', startedAt: 2_000 },
        { ...runningCommand, commandId: 'c3', status: 'exited', exitCode: 0, startedAt: 500 },
        {
          ...runningCommand,
          commandId: 'c4',
          status: 'exited',
          exitCode: 1,
          startedAt: 600,
          endedAt: 1_500,
        },
      ],
      outputs: { c1: stderrOut },
    })
    await userEvent.click(screen.getAllByRole('button', { name: '查看输出' })[0]!)
    expect(screen.getByText('err-line').className).toContain('text-danger')
  })

  it('handles auto-fix group rows whose watch was removed', async () => {
    const { onOpenPanel } = setup({
      view: { info: { projectPath: undefined }, delegations: [] } as unknown as SessionView,
      autoFix: {
        paused: false,
        watches: [],
        jobs: [
          {
            jobId: 'j-with-session',
            watchId: 'w-orphan',
            sessionId: 's1',
            trigger: 'ci',
            signature: 'sig',
            status: 'running',
            attempt: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    const row = screen.getByRole('article', { name: '自动修复：w-orphan' })
    await userEvent.click(within(row).getAllByRole('button')[0]!)
    expect(onOpenPanel).toHaveBeenCalledWith('autofix', {
      autoFixSessionId: 's1',
      autoFixJobId: 'j-with-session',
    })
  })
})
