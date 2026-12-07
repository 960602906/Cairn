// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from './api.js'
import { AutoFixPanel, pickAutoFixSessionId } from './AutoFixPanel.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(cleanup)

describe('pickAutoFixSessionId', () => {
  it('resolves session id from jobs', () => {
    expect(
      pickAutoFixSessionId(
        [
          {
            jobId: 'j1',
            watchId: 'w',
            sessionId: 's-fix',
            trigger: 'ci',
            signature: 's',
            status: 'running',
            attempt: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        { jobId: 'j1' },
      ),
    ).toBe('s-fix')
    expect(pickAutoFixSessionId(undefined)).toBeUndefined()
    expect(pickAutoFixSessionId([], { sessionId: 's-explicit' })).toBeUndefined()
  })
})

describe('AutoFixPanel', () => {
  it('renders header and messages for the watched repair session', () => {
    const base = createSessionView('s-fix')
    const view = {
      ...base,
      messages: [
        ...base.messages,
        {
          messageId: 'm1',
          role: 'assistant' as const,
          runId: 'r1',
          turnId: 't1',
          seq: 2,
          ts: 2,
          content: [{ type: 'text' as const, text: '补齐测试并通过检查' }],
          toolCalls: [],
          reasoning: undefined,
          incomplete: false,
          model: { providerId: 'p', modelId: 'm' },
        },
      ],
    }
    const store = createSessionStore({
      request: vi.fn(async (method: string) => {
        if (method === 'session.subscribe') return { events: [], lastSeq: 0 }
        return undefined
      }),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      views: { 's-fix': view },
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
            status: 'pushed',
            attempt: 2,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    const watchSession = vi.spyOn(store.getState(), 'watchSession').mockResolvedValue()
    const unwatchSession = vi.spyOn(store.getState(), 'unwatchSession').mockResolvedValue()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixSessionId="s-fix"
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByRole('region', { name: '自动修复' })).toBeTruthy()
    expect(screen.getByText('o/r#12')).toBeTruthy()
    expect(screen.getByText('补齐测试并通过检查')).toBeTruthy()
    expect(watchSession).toHaveBeenCalledWith('s-fix')
    cleanup()
    expect(unwatchSession).toHaveBeenCalledWith('s-fix')
  })

  it('shows loading until the repair view is hydrated', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            sessionId: 's-fix',
            trigger: 'ci',
            signature: 's',
            status: 'running',
            attempt: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixSessionId="s-fix"
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('正在读取修复会话…')).toBeTruthy()
  })

  it('shows empty when the selected repair job is missing from the snapshot', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({ autofix: { paused: false, watches: [], jobs: [] } })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixSessionId="missing"
            selectedAutoFixJobId="j-missing"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('未选择自动修复')).toBeTruthy()
  })

  it('shows a waiting state when only a watch is selected', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
        ],
        jobs: [],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixWatchId="w1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('监视中')).toBeTruthy()
    expect(screen.getByText(/正在监视该 PR/)).toBeTruthy()
  })

  it('shows waiting instead of a stale failed job from another watch', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w-421',
            repo: '960602906/Cairn',
            prNumber: 421,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
        ],
        jobs: [
          {
            jobId: 'j390',
            watchId: 'w-390',
            sessionId: 's-390',
            trigger: 'ci',
            signature: 'sig',
            status: 'failed',
            attempt: 1,
            detail: 'PR #390',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixWatchId="w-421"
            selectedAutoFixRepo="960602906/Cairn"
            selectedAutoFixPrNumber={421}
            selectedAutoFixSessionId="s-390"
            selectedAutoFixJobId="j390"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('监视中')).toBeTruthy()
    expect(screen.queryByText('失败')).toBeNull()
    expect(screen.queryByText(/PR #390/)).toBeNull()
  })

  it('shows waiting when opened by repo and pr without a job', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: '960602906/Cairn',
            prNumber: 414,
            projectPath: '/other/path',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
        ],
        jobs: [],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={{
              ...createSessionView('host'),
              info: { ...createSessionView('host').info!, projectPath: '/w/test' },
            }}
            status="idle"
            active
            selectedAutoFixRepo="960602906/Cairn"
            selectedAutoFixPrNumber={414}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('监视中')).toBeTruthy()
    expect(screen.getByText(/正在监视该 PR/)).toBeTruthy()
  })

  it('does not show another watch’s job or session under the selected watch', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    const base = createSessionView('s-424')
    const view424 = {
      ...base,
      messages: [
        ...base.messages,
        {
          messageId: 'm1',
          role: 'assistant' as const,
          runId: 'r1',
          turnId: 't1',
          seq: 2,
          ts: 2,
          content: [{ type: 'text' as const, text: '来自 424 的修复会话' }],
          toolCalls: [],
          reasoning: undefined,
          incomplete: false,
          model: { providerId: 'p', modelId: 'm' },
        },
      ],
    }
    store.setState({
      views: { 's-424': view424 },
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w-425',
            repo: 'o/r',
            prNumber: 425,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
          {
            watchId: 'w-424',
            repo: 'o/r',
            prNumber: 424,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: false,
            attempts: 2,
            createdAt: 1,
          },
        ],
        jobs: [
          {
            jobId: 'j-424',
            watchId: 'w-424',
            sessionId: 's-424',
            trigger: 'ci',
            signature: 'sig',
            status: 'running',
            attempt: 2,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixWatchId="w-425"
            selectedAutoFixSessionId="s-424"
            selectedAutoFixRepo="o/r"
            selectedAutoFixPrNumber={425}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('监视中')).toBeTruthy()
    expect(screen.queryByText(/o\/r#424/)).toBeNull()
    expect(screen.queryByText('来自 424 的修复会话')).toBeNull()
  })

  it('shows stopped state instead of another job when the selected watch was removed', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w-other',
            repo: 'o/r',
            prNumber: 424,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 1,
            createdAt: 1,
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
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixWatchId="w-gone"
            selectedAutoFixRepo="o/r"
            selectedAutoFixPrNumber={999}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('已停止')).toBeTruthy()
    expect(screen.getByText('o/r#999')).toBeTruthy()
    expect(screen.queryByText(/o\/r#424/)).toBeNull()
  })

  it('shows stopped state when the watch was disabled in settings', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: false,
            attempts: 1,
            createdAt: 1,
          },
        ],
        jobs: [],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixWatchId="w1"
            selectedAutoFixRepo="o/r"
            selectedAutoFixPrNumber={12}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('已停止')).toBeTruthy()
  })

  it('shows stopped state when the watch was removed but the card still references the pr', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({ autofix: { paused: false, watches: [], jobs: [] } })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixRepo="960602906/Cairn"
            selectedAutoFixPrNumber={414}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('已停止')).toBeTruthy()
    expect(screen.getByText(/监视已停止/)).toBeTruthy()
  })

  it('shows empty state and opens change sets from the header', async () => {
    const onOpenPanel = vi.fn()
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({ autofix: { paused: false, watches: [], jobs: [] } })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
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
    expect(screen.getByText('未选择自动修复')).toBeTruthy()
    cleanup()

    const base = createSessionView('s-fix')
    store.setState({
      views: { 's-fix': base },
      changeSets: {
        's-fix': [
          {
            changeSetId: 'cs1',
            runId: 'r1',
            status: 'applied',
            createdAt: 1,
            files: 1,
            added: 1,
            removed: 0,
            conflicts: 0,
          },
        ],
      },
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 1,
            projectPath: '/p',
            triggers: ['ci'],
            maxAttempts: 1,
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
            signature: 's',
            status: 'passed',
            attempt: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixSessionId="s-fix"
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={onOpenPanel}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: '查看改动' }))
    expect(onOpenPanel).toHaveBeenCalledWith('diff', {
      changeSetId: 'cs1',
      changeSetSessionId: 's-fix',
    })
  })

  it.each(['failed', 'cancelled', 'queued'] as const)(
    'renders the %s status tone with the job detail',
    (status) => {
      const store = createSessionStore({
        request: vi.fn(async () => undefined),
        on: () => () => {},
        ready: async () => {},
      } as unknown as MainApi)
      store.setState({
        views: { 's-fix': createSessionView('s-fix') },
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
              status,
              attempt: 2,
              detail: '重试细节',
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        },
      })
      render(
        <I18nextProvider i18n={createI18n('zh-CN')}>
          <SessionStoreProvider store={store}>
            <AutoFixPanel
              sessionId="host"
              view={undefined}
              status="idle"
              active
              selectedAutoFixSessionId="s-fix"
              selectedAutoFixJobId="j1"
              selectedPlanId={undefined}
              selectedChangeSetId={undefined}
              selectedRunId={undefined}
              onOpenPanel={vi.fn()}
            />
          </SessionStoreProvider>
        </I18nextProvider>,
      )
      expect(screen.getByRole('region', { name: '自动修复' })).toBeTruthy()
      expect(screen.getByText(/重试细节/)).toBeTruthy()
    },
  )

  it('falls back to the job attempt and hides an empty detail when the watch is gone', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      views: { 's-fix': createSessionView('s-fix') },
      autofix: {
        paused: false,
        watches: [],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'gone',
            sessionId: 's-fix',
            trigger: 'ci',
            signature: 'sig',
            status: 'passed',
            attempt: 4,
            detail: '',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={undefined}
            status="idle"
            active
            selectedAutoFixSessionId="s-fix"
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('gone')).toBeTruthy()
    expect(screen.getByText('第 4 次')).toBeTruthy()
    expect(screen.getByText('触发：CI 失败')).toBeTruthy()
  })

  it('shows job status and localized detail when there is no repair session', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 2,
            createdAt: 1,
          },
        ],
        jobs: [
          {
            jobId: 'j1',
            watchId: 'w1',
            trigger: 'ci',
            signature: 'sig',
            status: 'failed',
            attempt: 2,
            detail: '修复完成但未推送提交',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('o/r#12')).toBeTruthy()
    expect(screen.getByText('失败')).toBeTruthy()
    expect(screen.getByText('第 2/3 次')).toBeTruthy()
    expect(screen.getByText('修复已结束但未推送提交')).toBeTruthy()
    expect(screen.getByText('修复未能开始或已中断，详情见上方。')).toBeTruthy()
  })

  it('shows the paused state while waiting for a watch', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: true,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: true,
            attempts: 0,
            createdAt: 1,
          },
        ],
        jobs: [],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixWatchId="w1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('已暂停')).toBeTruthy()
    expect(screen.getByText(/自动修复已全局暂停/)).toBeTruthy()
  })

  it('marks a stopped watch alongside the last job result', () => {
    const store = createSessionStore({
      request: vi.fn(async () => undefined),
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({
      autofix: {
        paused: false,
        watches: [
          {
            watchId: 'w1',
            repo: 'o/r',
            prNumber: 12,
            projectPath: '/w',
            triggers: ['ci'],
            maxAttempts: 3,
            enabled: false,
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
            status: 'passed',
            attempt: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <AutoFixPanel
            sessionId="host"
            view={createSessionView('host')}
            status="idle"
            active
            selectedAutoFixSessionId="s-fix"
            selectedAutoFixJobId="j1"
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('检查通过')).toBeTruthy()
    expect(screen.getByText('已停止')).toBeTruthy()
    expect(screen.getByText('监视已停止，不再自动修复该 PR 新的失败。')).toBeTruthy()
  })
})
