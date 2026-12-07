// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { AutoFixHandoffCard, AutoFixHandoffTurnCards } from './AutoFixHandoffCard.js'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import type { SessionAutoFixHandoff } from './auto-fix-handoff.js'

const i18n = createI18n('zh-CN')

const handoff: SessionAutoFixHandoff = {
  key: 'w1',
  turnId: 't1',
  repo: '960602906/Cairn',
  prNumber: 409,
}

const watch = {
  watchId: 'w1',
  repo: '960602906/Cairn',
  prNumber: 409,
  projectPath: '/w',
  triggers: ['ci' as const],
  maxAttempts: 3,
  enabled: true,
  attempts: 0,
  createdAt: 1,
}

afterEach(cleanup)

describe('AutoFixHandoffCard', () => {
  it('renders watching and running states and opens the sidebar', () => {
    const onOpen = vi.fn()
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{ paused: false, watches: [watch], jobs: [] }}
          sidebarActive={false}
          onOpen={onOpen}
        />
      </I18nextProvider>,
    )
    expect(screen.getByTestId('compact-autofix-handoff-card')).toBeTruthy()
    expect(screen.queryByText('自动修复')).toBeNull()
    expect(screen.getByText('监视中')).toBeTruthy()
    expect(screen.getByText('960602906/Cairn#409')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /960602906\/Cairn#409/ }))
    expect(onOpen).toHaveBeenCalledWith({
      repo: '960602906/Cairn',
      prNumber: 409,
      watchId: 'w1',
      jobId: undefined,
      sessionId: undefined,
    })

    rerender(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{
            paused: false,
            watches: [watch],
            jobs: [
              {
                jobId: 'j1',
                watchId: 'w1',
                sessionId: 'fix',
                trigger: 'ci',
                signature: 's',
                status: 'running',
                attempt: 1,
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }}
          sidebarActive
          onOpen={onOpen}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('修复中')).toBeTruthy()
    expect(screen.getByText(/正在后台修复/)).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{
            paused: false,
            watches: [watch],
            jobs: [
              {
                jobId: 'j1',
                watchId: 'w1',
                sessionId: 'fix',
                trigger: 'ci',
                signature: 's',
                status: 'failed',
                attempt: 2,
                detail: 'm3-full-flow timeout',
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }}
          sidebarActive={false}
          onOpen={onOpen}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('m3-full-flow timeout')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{
            paused: false,
            watches: [watch],
            jobs: [
              {
                jobId: 'j-gave',
                watchId: 'w1',
                trigger: 'ci',
                signature: 's',
                status: 'gave_up',
                attempt: 3,
                detail: 'max attempts',
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }}
          sidebarActive={false}
          onOpen={onOpen}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('max attempts')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{ paused: false, watches: [], jobs: [] }}
          sidebarActive={false}
          onOpen={onOpen}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('已停止')).toBeTruthy()
    expect(screen.getByText(/监视已停止/)).toBeTruthy()
  })

  it('shows paused instead of watching when auto-fix is paused', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{ paused: true, watches: [watch], jobs: [] }}
          sidebarActive={false}
          onOpen={vi.fn()}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('已暂停')).toBeTruthy()
    expect(screen.queryByText('监视中')).toBeNull()
    expect(screen.getByText(/自动修复已全局暂停/)).toBeTruthy()
  })

  it('keeps the last job result and marks a stopped watch', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{
            paused: false,
            watches: [{ ...watch, enabled: false }],
            jobs: [
              {
                jobId: 'j-passed',
                watchId: 'w1',
                trigger: 'ci',
                signature: 's',
                status: 'passed',
                attempt: 1,
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }}
          sidebarActive={false}
          onOpen={vi.fn()}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('检查通过')).toBeTruthy()
    expect(screen.getByText('已停止')).toBeTruthy()
    expect(screen.getByText('检查已通过。')).toBeTruthy()
  })

  it('renders pushed, passed, and cancelled detail lines', () => {
    const onOpen = vi.fn()
    for (const status of ['pushed', 'passed', 'cancelled', 'gave_up'] as const) {
      const { unmount } = render(
        <I18nextProvider i18n={i18n}>
          <AutoFixHandoffCard
            handoff={handoff}
            projectPath="/w"
            autofix={{
              paused: false,
              watches: [watch],
              jobs: [
                {
                  jobId: `j-${status}`,
                  watchId: 'w1',
                  trigger: 'ci',
                  signature: 's',
                  status,
                  attempt: 1,
                  createdAt: 1,
                  updatedAt: 2,
                },
              ],
            }}
            sidebarActive={false}
            onOpen={onOpen}
          />
        </I18nextProvider>,
      )
      expect(screen.getByTestId('compact-autofix-handoff-card')).toBeTruthy()
      expect(screen.queryByText('自动修复')).toBeNull()
      unmount()
    }
  })

  it('opens from the expand control and shows queued job copy', () => {
    const onOpen = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <AutoFixHandoffCard
          handoff={handoff}
          projectPath="/w"
          autofix={{
            paused: false,
            watches: [watch],
            jobs: [
              {
                jobId: 'j-q',
                watchId: 'w1',
                trigger: 'ci',
                signature: 's',
                status: 'queued',
                attempt: 1,
                createdAt: 1,
                updatedAt: 2,
              },
            ],
          }}
          sidebarActive={false}
          onOpen={onOpen}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '在侧栏打开自动修复' }))
    expect(onOpen).toHaveBeenCalled()
    expect(screen.getByText(/正在后台修复/)).toBeTruthy()
  })

  it('updates from the session store in turn cards', () => {
    const store = createStore<Record<string, unknown>>(() => ({
      autofix: { paused: false, watches: [watch], jobs: [] },
    })) as unknown as SessionStore
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <AutoFixHandoffTurnCards
            handoffs={[handoff]}
            projectPath="/w"
            sidebarSelection={undefined}
            onOpen={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('监视中')).toBeTruthy()
    rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <AutoFixHandoffTurnCards
            handoffs={[handoff]}
            projectPath="/w"
            sidebarSelection={{
              watchId: 'w1',
              jobId: undefined,
              sessionId: undefined,
              repo: '960602906/Cairn',
              prNumber: 409,
            }}
            onOpen={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByRole('button', { name: '在侧栏打开自动修复' }).className).toContain(
      'bg-sunk',
    )
  })
})
