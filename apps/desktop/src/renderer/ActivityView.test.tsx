// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type {
  ActivityListResult,
  AgentSummary,
  AutoFixStatus,
  BackgroundCommand,
} from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { ActivityContent, ActivityView } from './ActivityView.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const snapshot: ActivityListResult = {
  approvals: [
    {
      approvalId: 'a1',
      sessionId: 's1',
      sessionTitle: '修复登录',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      toolName: 'run_command',
      toolCategory: 'execute',
      toolTrust: 'builtin',
      kind: 'tool',
      summary: 'npm install lodash',
      reasonCode: 'permission.ask',
      matchedRuleIds: [],
      requestedAt: 1_700_000_000_000,
    },
    {
      approvalId: 'a2',
      sessionId: 's2',
      sessionTitle: '调整布局',
      runId: 'r2',
      agent: { id: 'builtin.reviewer', version: 2 },
      toolName: 'no_checkpoint',
      toolCategory: 'write',
      toolTrust: 'builtin',
      kind: 'no_checkpoint',
      summary: '继续写入但无法保存检查点',
      reasonCode: 'checkpoint.unavailable',
      matchedRuleIds: [],
      requestedAt: 1_700_000_001_000,
    },
  ],
  running: [
    {
      sessionId: 's2',
      sessionTitle: '补充测试',
      runId: 'r3',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      state: 'tooling',
      summary: '运行测试',
      step: 'npm test',
      startedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_002_000,
    },
  ],
  completed: [
    {
      sessionId: 's3',
      sessionTitle: '重构工具',
      runId: 'r4',
      turnId: 't4',
      agent: { id: 'builtin.reviewer', version: 1 },
      status: 'completed',
      summary: '重构完成',
      completedAt: 1_700_000_003_000,
    },
  ],
  counts: { approvals: 2, running: 1 },
}

const backgroundCommand: BackgroundCommand = {
  commandId: 'cmd1',
  sessionId: 's1',
  runId: 'r1',
  command: 'npm run dev',
  cwd: '/work/demo',
  startedAt: 1_700_000_000_000,
  status: 'running',
}

function setup(
  overrides: {
    activity?: ActivityListResult | undefined
    loading?: boolean
    error?: { code: string } | undefined
    agents?: readonly AgentSummary[]
    resolveActivity?: (approvalId: string, decision: string) => Promise<boolean>
    commands?: readonly BackgroundCommand[]
    commandOutputs?: Record<string, unknown>
    stopCommand?: () => Promise<boolean>
    autofix?: AutoFixStatus
  } = {},
) {
  const refreshActivity = vi.fn(async () => {})
  const refreshCommands = vi.fn(async () => {})
  const refreshAutofix = vi.fn(async () => {})
  const removeAutoFixWatch = vi.fn(async () => undefined)
  const setAutoFixPaused = vi.fn(async () => undefined)
  const updateAutoFixWatch = vi.fn(async () => undefined)
  const loadCommandOutput = vi.fn(async () => undefined)
  const stopCommand = vi.fn(overrides.stopCommand ?? (async () => true))
  const resolveActivity = vi.fn(overrides.resolveActivity ?? (async () => true))
  const onOpenSession = vi.fn()
  const onOpenAutoFix = vi.fn()
  const store = createStore<Record<string, unknown>>(() => ({
    activity: 'activity' in overrides ? overrides.activity : snapshot,
    activityLoading: overrides.loading ?? false,
    activityError: overrides.error,
    agents: overrides.agents,
    refreshActivity,
    refreshCommands,
    loadCommandOutput,
    stopCommand,
    commands: overrides.commands ?? [],
    commandOutputs: overrides.commandOutputs ?? {},
    resolveActivity,
    autofix: overrides.autofix,
    refreshAutofix,
    removeAutoFixWatch,
    setAutoFixPaused,
    updateAutoFixWatch,
  })) as unknown as SessionStore
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>
        <ActivityView onOpenSession={onOpenSession} onOpenAutoFix={onOpenAutoFix} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return {
    refreshActivity,
    refreshCommands,
    refreshAutofix,
    removeAutoFixWatch,
    setAutoFixPaused,
    updateAutoFixWatch,
    loadCommandOutput,
    stopCommand,
    resolveActivity,
    onOpenSession,
    onOpenAutoFix,
  }
}

afterEach(cleanup)

describe('ActivityView', () => {
  it('renders the three sections with counts and live announcement', () => {
    setup()
    expect(screen.getByRole('heading', { name: '活动' })).toBeTruthy()
    expect(screen.getByText('待审批 2 · 运行中 1 · 最近完成 1')).toBeTruthy()
    expect(screen.getByRole('region', { name: '待审批' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '运行中' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '最近完成' })).toBeTruthy()
    expect(screen.getByText('2 个待审批，1 个运行中')).toBeTruthy()
    expect(screen.getByText('npm install lodash')).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
    expect(screen.getByText('重构完成')).toBeTruthy()
  })

  it('groups multiple attempts for one watch into a single activity card', async () => {
    const user = userEvent.setup()
    const { onOpenAutoFix } = setup({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w378',
            repo: '960602906/Cairn',
            prNumber: 378,
            projectPath: '/work/cairn',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 2,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [
          {
            jobId: 'j2',
            watchId: 'w378',
            sessionId: 's2',
            trigger: 'ci',
            signature: 'sig2',
            status: 'failed',
            detail: 'fetch 之后仍然找不到目标提交',
            attempt: 2,
            createdAt: 1_700_000_001_000,
            updatedAt: 1_700_000_005_000,
          },
          {
            jobId: 'j1',
            watchId: 'w378',
            sessionId: 's1',
            trigger: 'ci',
            signature: 'sig1',
            status: 'failed',
            detail: '监视已停止',
            attempt: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_004_000,
          },
        ],
      },
    })

    const cards = screen.getAllByRole('article', { name: '自动修复：960602906/Cairn#378' })
    expect(cards).toHaveLength(1)
    const card = cards[0]!
    expect(within(card).getByText('失败 · 最新第 2/3 次')).toBeTruthy()
    expect(within(card).getByText(/第 2\/3 次 · 失败/)).toBeTruthy()
    expect(within(card).getByText(/第 1\/3 次 · 失败/)).toBeTruthy()
    expect(within(card).getByText('fetch 之后仍然找不到目标提交')).toBeTruthy()

    const firstAttempt = within(card)
      .getByText(/第 1\/3 次 · 失败/)
      .closest('li')!
    await user.click(within(firstAttempt).getByRole('button', { name: '查看' }))
    expect(onOpenAutoFix).toHaveBeenCalledWith({
      sessionId: 's1',
      jobId: 'j1',
      projectPath: '/work/cairn',
    })
  })

  it('lists auto-fix jobs and opens the auto-fix side panel target', async () => {
    const user = userEvent.setup()
    const { onOpenAutoFix } = setup({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/work/demo',
            triggers: ['ci', 'comment'],
            maxAttempts: 3,
            enabled: true,
            attempts: 1,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            sessionId: 's1',
            trigger: 'ci',
            signature: 'abcdef:test',
            status: 'pushed',
            attempt: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_004_000,
          },
        ],
      },
    })

    expect(screen.getByRole('region', { name: '自动修复' })).toBeTruthy()
    const item = screen.getByRole('article', { name: '自动修复：o/r#12' })
    expect(within(item).getByText('已推送')).toBeTruthy()
    expect(within(item).getByText('触发：CI 失败 · 第 1/3 次')).toBeTruthy()
    await user.click(within(item).getByRole('button', { name: '查看' }))
    expect(onOpenAutoFix).toHaveBeenCalledWith({
      sessionId: 's1',
      jobId: 'j1',
      projectPath: '/work/demo',
    })
  })

  it('stops watching a pull request from the activity row', async () => {
    const user = userEvent.setup()
    const { removeAutoFixWatch } = setup({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/work/demo',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [],
      },
    })
    const item = screen.getByRole('article', { name: '自动修复：o/r#12' })
    expect(screen.getByRole('heading', { name: /自动修复/ }).textContent).toContain('1')
    await user.click(within(item).getByRole('button', { name: '停止监视' }))
    expect(removeAutoFixWatch).toHaveBeenCalledWith('w1')
  })

  it('marks the auto-fix section while watching is paused', () => {
    setup({
      autofix: {
        paused: true,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/work/demo',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [],
      },
    })
    expect(screen.getByText('监视已暂停')).toBeTruthy()
    expect(screen.getByText('监视中还没有需要修复的任务。')).toBeTruthy()
  })

  it('pauses/resumes all watches and retries a gave-up watch', async () => {
    const user = userEvent.setup()
    const { setAutoFixPaused, updateAutoFixWatch } = setup({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/work/demo',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: false,
            attempts: 3,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            sessionId: 's1',
            trigger: 'ci',
            signature: 'sig',
            status: 'gave_up',
            attempt: 3,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_004_000,
          },
        ],
      },
    })
    await user.click(screen.getByRole('button', { name: '全部暂停' }))
    expect(setAutoFixPaused).toHaveBeenCalledWith(true)
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(updateAutoFixWatch).toHaveBeenCalledWith({ watchId: 'w1', enabled: true })
  })

  it('opens the change set from a completed turn (M4-10)', async () => {
    const user = userEvent.setup()
    const { onOpenSession } = setup({
      activity: {
        ...snapshot,
        completed: [{ ...snapshot.completed[0]!, changeSetId: 'cs1' }],
      },
    })
    const item = screen.getByRole('article', { name: '最近完成：重构工具' })
    await user.click(within(item).getByRole('button', { name: '查看改动' }))
    expect(onOpenSession).toHaveBeenCalledWith('s3', 'cs1')
  })

  it('shows background tasks, streams their output and stops them', async () => {
    const user = userEvent.setup()
    const { loadCommandOutput, stopCommand } = setup({
      commands: [backgroundCommand],
      commandOutputs: {
        cmd1: {
          command: backgroundCommand,
          chunks: [{ stream: 'stdout', text: 'ready\n' }],
          omittedChars: 12,
        },
      },
    })
    const item = screen.getByRole('article', { name: '后台任务：npm run dev' })
    expect(within(item).getByText('运行中')).toBeTruthy()
    expect(within(item).getByText('/work/demo')).toBeTruthy()
    await user.click(within(item).getByRole('button', { name: '查看输出' }))
    await waitFor(() => expect(loadCommandOutput).toHaveBeenCalledWith('cmd1'))
    expect(within(item).getByText(/ready/)).toBeTruthy()
    expect(within(item).getByText(/中间省略了 12 个字符/)).toBeTruthy()
    await user.click(within(item).getByRole('button', { name: '停止' }))
    expect(stopCommand).toHaveBeenCalledWith('cmd1')
  })

  it('renders loading, empty, stderr and finished command states', async () => {
    const user = userEvent.setup()
    const finished: BackgroundCommand = {
      ...backgroundCommand,
      commandId: 'done',
      status: 'exited',
      exitCode: 7,
      endedAt: 20,
    }
    const stopping: BackgroundCommand = {
      ...backgroundCommand,
      commandId: 'stopping',
      status: 'stopping',
    }
    const empty: BackgroundCommand = {
      ...backgroundCommand,
      commandId: 'empty',
      status: 'exited',
      exitCode: 0,
    }
    setup({
      commands: [finished, stopping, empty],
      commandOutputs: {
        done: {
          command: finished,
          chunks: [{ stream: 'stderr', text: 'failed\n' }],
          omittedChars: 0,
        },
        empty: { command: empty, chunks: [], omittedChars: 0 },
      },
    })
    const done = screen.getAllByRole('article', { name: '后台任务：npm run dev' })[0]!
    expect(within(done).getByText('退出码 7')).toBeTruthy()
    await user.click(within(done).getByRole('button', { name: '查看输出' }))
    expect(within(done).getByText(/failed/)).toBeTruthy()
    expect(within(done).queryByRole('button', { name: '停止' })).toBeNull()

    const stoppingRow = screen.getAllByRole('article', { name: '后台任务：npm run dev' })[1]!
    expect(within(stoppingRow).getByText('正在停止')).toBeTruthy()
    await user.click(within(stoppingRow).getByRole('button', { name: '查看输出' }))
    expect(within(stoppingRow).getByText('正在读取输出…')).toBeTruthy()

    const emptyRow = screen.getAllByRole('article', { name: '后台任务：npm run dev' })[2]!
    await user.click(within(emptyRow).getByRole('button', { name: '查看输出' }))
    expect(within(emptyRow).getByText('还没有输出。')).toBeTruthy()
  })

  it('decides approvals in place and hides session-wide allow for no_checkpoint', async () => {
    const user = userEvent.setup()
    const { resolveActivity } = setup()
    const first = screen.getByRole('article', { name: '修复登录 · run_command 的审批' })
    await user.click(within(first).getByRole('button', { name: '允许一次' }))
    expect(resolveActivity).toHaveBeenCalledWith('a1', 'allow_once')

    const second = screen.getByRole('article', { name: '调整布局 · no_checkpoint 的审批' })
    expect(within(second).queryByRole('button', { name: '本会话始终允许' })).toBeNull()
    await user.click(within(second).getByRole('button', { name: '拒绝' }))
    expect(resolveActivity).toHaveBeenCalledWith('a2', 'deny')

    await user.click(within(first).getByRole('button', { name: '本会话始终允许' }))
    expect(resolveActivity).toHaveBeenCalledWith('a1', 'allow_session')
  })

  it('opens the matching session from approval, running, and completed rows', async () => {
    const user = userEvent.setup()
    const { onOpenSession } = setup()

    const approval = screen.getByRole('article', { name: '修复登录 · run_command 的审批' })
    await user.click(within(approval).getByRole('button', { name: '查看' }))
    expect(onOpenSession).toHaveBeenLastCalledWith('s1')

    const running = screen.getByRole('article', { name: '运行中：补充测试' })
    await user.click(within(running).getByRole('button', { name: '查看' }))
    expect(onOpenSession).toHaveBeenLastCalledWith('s2')

    const completed = screen.getByRole('article', { name: '最近完成：重构工具' })
    await user.click(within(completed).getByRole('button', { name: '查看' }))
    expect(onOpenSession).toHaveBeenLastCalledWith('s3')
  })

  it('shows empty, loading, and error states with retry', async () => {
    const user = userEvent.setup()
    setup({
      activity: { approvals: [], running: [], completed: [], counts: { approvals: 0, running: 0 } },
    })
    expect(screen.getByText('目前没有需要关注的活动')).toBeTruthy()
    cleanup()

    const loading = setup({ activity: undefined, loading: true })
    expect(screen.getByRole('status').textContent).toContain('正在读取活动…')
    expect(loading.refreshActivity).toHaveBeenCalledWith({ showLoading: true })
    cleanup()

    const failed = setup({ activity: undefined, error: { code: 'activity.failed' } })
    expect(screen.getByRole('alert')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(failed.refreshActivity).toHaveBeenCalledTimes(2)
    expect(failed.refreshActivity).toHaveBeenLastCalledWith({ showLoading: true })
  })

  it('keeps the activity list visible while a background refresh is in flight', () => {
    setup({ loading: true })
    expect(screen.queryByText('正在读取活动…')).toBeNull()
    expect(screen.getByRole('region', { name: '运行中' })).toBeTruthy()
    expect(screen.getByText('npm test')).toBeTruthy()
  })

  it('omits empty sections when another section has content', () => {
    setup({
      activity: {
        approvals: [],
        running: [snapshot.running[0]!],
        completed: [],
        counts: { approvals: 0, running: 1 },
      },
    })
    expect(screen.getByRole('region', { name: '运行中' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '待审批' })).toBeNull()
    expect(screen.queryByRole('region', { name: '最近完成' })).toBeNull()
    expect(screen.queryByText('没有待审批。')).toBeNull()
  })

  it('shows relative times for recent activity and keeps the exact time on hover', () => {
    const now = Date.parse('2026-11-29T10:00:00.000Z')
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      setup({
        activity: {
          ...snapshot,
          approvals: [{ ...snapshot.approvals[0]!, requestedAt: now - 10_000 }],
          running: [{ ...snapshot.running[0]!, updatedAt: now - 2 * 3_600_000 }],
          completed: [{ ...snapshot.completed[0]!, completedAt: now - 3 * 86_400_000 }],
          counts: { approvals: 1, running: 1 },
        },
      })
      expect(screen.getByText('请求于 刚刚').getAttribute('title')).toBeTruthy()
      expect(screen.getByText('更新于 2小时前')).toBeTruthy()
      expect(screen.getByText('完成于 3天前')).toBeTruthy()
    } finally {
      spy.mockRestore()
    }
  })

  it('falls back to the absolute time for older activity', () => {
    setup()
    const times = screen.getAllByText(/请求于 /)
    expect(times.length).toBeGreaterThan(0)
    for (const time of times) expect(time.getAttribute('title')).toBeTruthy()
    expect(times[0]!.textContent).not.toContain('前')
  })

  it('uses agent summaries, failed status, and missing turn ids', () => {
    setup({
      agents: [
        {
          agentId: 'builtin.coder',
          source: 'builtin',
          version: 1,
          status: 'published',
          hasDraft: false,
          archived: false,
          updatedAt: 1,
          name: { 'zh-CN': '自定义编程助手' },
          description: {},
          modelMode: 'inherit',
        },
      ],
      activity: {
        approvals: [snapshot.approvals[0]!],
        running: [],
        completed: [
          {
            ...snapshot.completed[0]!,
            turnId: undefined,
            status: 'failed',
            summary: '测试失败',
          },
          {
            ...snapshot.completed[0]!,
            runId: 'r5',
            sessionTitle: '中止的会话',
            status: 'aborted',
            summary: '已中止',
          },
          {
            ...snapshot.completed[0]!,
            runId: 'r6',
            sessionTitle: '限额的会话',
            status: 'limit_reached',
            summary: '达到限额',
          },
        ],
        counts: { approvals: 1, running: 0 },
      },
    })
    expect(screen.getByText('自定义编程助手')).toBeTruthy()
    expect(screen.getByText('失败')).toBeTruthy()
    expect(screen.queryByRole('region', { name: '运行中' })).toBeNull()
    expect(screen.getByRole('article', { name: '最近完成：重构工具' })).toBeTruthy()
  })

  it('refreshes from the header and ignores a second decision while one is pending', async () => {
    const user = userEvent.setup()
    let release: ((value: boolean) => void) | undefined
    const pending = new Promise<boolean>((resolve) => {
      release = resolve
    })
    const { refreshActivity, resolveActivity } = setup({
      resolveActivity: () => pending,
    })
    await user.click(screen.getByRole('button', { name: '刷新活动' }))
    expect(refreshActivity).toHaveBeenCalledTimes(2)
    expect(refreshActivity).toHaveBeenLastCalledWith({ showLoading: true })

    const first = screen.getByRole('article', { name: '修复登录 · run_command 的审批' })
    const second = screen.getByRole('article', { name: '调整布局 · no_checkpoint 的审批' })
    await user.click(within(first).getByRole('button', { name: '允许一次' }))
    await user.click(within(second).getByRole('button', { name: '拒绝' }))
    expect(resolveActivity).toHaveBeenCalledTimes(1)
    release?.(true)
    await waitFor(() => expect(resolveActivity).toHaveBeenCalledTimes(1))
  })

  it('pauses, resumes, retries, and stops auto-fix watches in compact mode', async () => {
    const user = userEvent.setup()
    const { setAutoFixPaused, updateAutoFixWatch, removeAutoFixWatch } = setup({
      autofix: {
        paused: true,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/work/demo',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: false,
            attempts: 3,
            createdAt: 1_700_000_000_000,
          },
          {
            watchId: 'w-idle',
            repo: 'o/r',
            prNumber: 99,
            projectPath: '/work/demo',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            sessionId: 's1',
            trigger: 'ci',
            signature: 'sig',
            status: 'gave_up',
            detail: 'max attempts',
            attempt: 3,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_004_000,
          },
          {
            jobId: 'j2',
            watchId: 'w-missing',
            sessionId: 's2',
            trigger: 'ci',
            signature: 'sig2',
            status: 'queued',
            attempt: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_004_000,
          },
        ],
      },
    })

    await user.click(screen.getByRole('button', { name: '恢复监视' }))
    expect(setAutoFixPaused).toHaveBeenCalledWith(false)

    const item = screen.getByRole('article', { name: '自动修复：o/r#12' })
    await user.click(within(item).getByRole('button', { name: '重试' }))
    expect(updateAutoFixWatch).toHaveBeenCalledWith({ watchId: 'w1', enabled: true })

    await user.click(within(item).getByRole('button', { name: '停止监视' }))
    expect(removeAutoFixWatch).toHaveBeenCalledWith('w1')
  })

  it('renders pure-git branch watches without a PR number', () => {
    setup({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w-git',
            repo: 'private-app',
            branch: 'feat/offline',
            forge: 'git',
            projectPath: '/work/private',
            triggers: ['conflict'],
            maxAttempts: 3,
            enabled: true,
            attempts: 1,
            createdAt: 1_700_000_000_000,
          },
          {
            watchId: 'w-git-idle',
            repo: 'private-app',
            branch: 'feat/idle',
            forge: 'git',
            projectPath: '/work/private',
            triggers: ['conflict'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [
          {
            jobId: 'j-git',
            watchId: 'w-git',
            sessionId: 's-git',
            trigger: 'conflict',
            signature: 'sig',
            status: 'running',
            attempt: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_004_000,
          },
        ],
      },
    })
    expect(screen.getByRole('article', { name: '自动修复：private-app:feat/offline' })).toBeTruthy()
    expect(screen.getByRole('article', { name: '自动修复：private-app:feat/idle' })).toBeTruthy()
  })

  it('renders compact mode and guards repeated clicks while auto-fix mutations are pending', async () => {
    const user = userEvent.setup()
    let releasePause!: () => void
    let releaseRemove!: () => void
    const pendingPause = vi.fn(
      () =>
        new Promise<void>((res) => {
          releasePause = res
        }),
    )
    const pendingRemove = vi.fn(
      () =>
        new Promise<void>((res) => {
          releaseRemove = res
        }),
    )
    const store = createStore<Record<string, unknown>>(() => ({
      activity: snapshot,
      activityLoading: false,
      activityError: undefined,
      agents: [],
      refreshActivity: vi.fn(async () => {}),
      refreshCommands: vi.fn(async () => {}),
      loadCommandOutput: vi.fn(async () => undefined),
      stopCommand: vi.fn(async () => true),
      commands: [],
      commandOutputs: {},
      resolveActivity: vi.fn(async () => true),
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w-c',
            repo: 'o/r',
            prNumber: 12,
            forge: 'github',
            projectPath: '/work/demo',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: false,
            attempts: 3,
            createdAt: 1_700_000_000_000,
          },
        ],
        jobs: [
          {
            jobId: 'j-c',
            watchId: 'w-c',
            sessionId: 's-c',
            trigger: 'ci',
            signature: 'sig',
            status: 'failed',
            attempt: 3,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_001_000,
          },
        ],
      },
      refreshAutofix: vi.fn(async () => {}),
      removeAutoFixWatch: pendingRemove,
      setAutoFixPaused: pendingPause,
      updateAutoFixWatch: pendingRemove,
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <ActivityContent compact onOpenSession={vi.fn()} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    const pauseBtn = screen.getByRole('button', {
      name: i18n.t('session:activity.pauseAutoFix'),
    })
    await user.click(pauseBtn)
    expect(pendingPause).toHaveBeenCalledTimes(1)
    releasePause()

    const retryBtn = screen.getByRole('button', { name: '重试' })
    await user.click(retryBtn)
    expect(pendingRemove).toHaveBeenCalledTimes(1)
    releaseRemove()
  })
})
