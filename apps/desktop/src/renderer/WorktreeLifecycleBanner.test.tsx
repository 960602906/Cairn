// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { WorktreeLifecycleState } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { WorktreeLifecycleBanner } from './WorktreeLifecycleBanner.js'

afterEach(() => {
  cleanup()
  clearBridge()
  vi.restoreAllMocks()
})

const HASH = 'a'.repeat(64)

function installBridge(handler: (method: string, params: unknown) => unknown | Promise<unknown>) {
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const request = vi.fn(async (method: string, params: unknown) => ({
    ok: true,
    result: await handler(method, params),
  }))
  const on = vi.fn((event: string, listener: (data: unknown) => void) => {
    const set = listeners.get(event) ?? new Set()
    set.add(listener)
    listeners.set(event, set)
    return () => set.delete(listener)
  })
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request,
    on,
  }
  return {
    request,
    on,
    emit(event: string, data: unknown) {
      for (const listener of listeners.get(event) ?? []) listener(data)
    },
  }
}

function clearBridge() {
  delete (window as { cairn?: unknown }).cairn
}

describe('WorktreeLifecycleBanner (M15-04)', () => {
  it('renders untrusted review banner, trusts & retries, and reacts to live lifecycle events', async () => {
    const listeners = new Set<(state: WorktreeLifecycleState) => void>()
    const request = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'worktree.script.status') {
        return {
          safeMode: false,
          path: '/repo/.cairn/worktree.json',
          relPath: '.cairn/worktree.json',
          sha256: HASH,
          trustStatus: 'untrusted',
          sessionState: {
            sessionId: 's1',
            projectId: 'p1',
            stage: 'skipped_untrusted',
            sha256: HASH,
            updatedAt: 100,
          },
        }
      }
      if (method === 'worktree.script.trust') {
        return { ok: true, trustStatus: 'trusted' }
      }
      if (method === 'worktree.script.retry') {
        return {
          sessionId: 's1',
          projectId: 'p1',
          stage: 'failed',
          output: 'npm ERR! offline',
          error: 'Setup script exited with code 1',
          sha256: HASH,
          updatedAt: 200,
        }
      }
      return {}
    })
    const on = vi.fn((_event: string, listener: (state: WorktreeLifecycleState) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    })
    const api = { request, on } as unknown as MainApi

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <WorktreeLifecycleBanner projectId="p1" sessionId="s1" api={api} />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('worktree-lifecycle-banner')).toBeTruthy()
      expect(screen.getByText(/检测到未信任或已变更/)).toBeTruthy()
    })

    // Click trust & run -> transitions to failed with logs
    fireEvent.click(screen.getByRole('button', { name: '信任并运行' }))
    await waitFor(() => {
      expect(screen.getByText(/Worktree 初始化失败/)).toBeTruthy()
    })
    expect(request).toHaveBeenCalledWith('worktree.script.trust', { projectId: 'p1', sha256: HASH })
    expect(request).toHaveBeenCalledWith('worktree.script.retry', { sessionId: 's1' })

    // Toggle collapsible logs
    fireEvent.click(screen.getByRole('button', { name: '日志' }))
    expect(screen.getByText('npm ERR! offline')).toBeTruthy()

    // Live copying & running_setup events
    act(() => {
      for (const l of listeners) {
        l({ sessionId: 's1', projectId: 'p1', stage: 'copying', updatedAt: 300 })
      }
    })
    expect(screen.getByText('正在复制 Worktree 本地文件…')).toBeTruthy()

    act(() => {
      for (const l of listeners) {
        l({ sessionId: 's1', projectId: 'p1', stage: 'running_setup', updatedAt: 310 })
      }
    })
    expect(screen.getByText('正在执行 Worktree 初始化脚本…')).toBeTruthy()

    // Failed again -> retry error -> dismiss
    act(() => {
      for (const l of listeners) {
        l({ sessionId: 's1', projectId: 'p1', stage: 'failed', error: 'err', updatedAt: 320 })
      }
    })
    request.mockRejectedValueOnce(new Error('retry fail'))
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(screen.getByText('执行 Worktree 脚本操作失败，请重试。')).toBeTruthy()
    })

    // Successful retry transitions to ready
    request.mockResolvedValueOnce({
      sessionId: 's1',
      projectId: 'p1',
      stage: 'ready',
      output: '',
      error: '',
      sha256: HASH,
      updatedAt: 325,
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()
    })

    // Re-open with failed state and dismiss
    act(() => {
      for (const l of listeners) {
        l({ sessionId: 's1', projectId: 'p1', stage: 'failed', error: 'err2', updatedAt: 326 })
      }
    })
    fireEvent.click(screen.getByRole('button', { name: '跳过' }))
    expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()

    // Ignore events for other sessions; hide on ready; handle trust failure and missing sessionId
    act(() => {
      for (const l of listeners) {
        l({ sessionId: 'other', projectId: 'p1', stage: 'failed', error: 'x', updatedAt: 330 })
      }
    })
    expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()

    act(() => {
      for (const l of listeners) {
        l({
          sessionId: 's1',
          projectId: 'p1',
          stage: 'skipped_untrusted',
          sha256: HASH,
          updatedAt: 340,
        })
      }
    })
    request.mockRejectedValueOnce(new Error('trust fail'))
    fireEvent.click(screen.getByRole('button', { name: '信任并运行' }))
    await waitFor(() => {
      expect(screen.getByText('执行 Worktree 脚本操作失败，请重试。')).toBeTruthy()
    })

    act(() => {
      for (const l of listeners) {
        l({ sessionId: 's1', projectId: 'p1', stage: 'ready', updatedAt: 350 })
      }
    })
    expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()
  })

  it('renders nothing when sessionId is omitted', () => {
    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <WorktreeLifecycleBanner projectId="p1" />
      </I18nextProvider>,
    )
    expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()
  })

  it('falls back to the window bridge, uses the status hash, and handles error-less failures', async () => {
    let retries = 0
    const bridge = installBridge((method) => {
      if (method === 'worktree.script.status') {
        return {
          safeMode: false,
          path: '/repo/.cairn/worktree.json',
          relPath: '.cairn/worktree.json',
          sha256: HASH,
          trustStatus: 'untrusted',
          sessionState: {
            sessionId: 's1',
            projectId: 'p1',
            stage: 'skipped_untrusted',
            updatedAt: 100,
          },
        }
      }
      if (method === 'worktree.script.trust') return { ok: true, trustStatus: 'trusted' }
      if (method === 'worktree.script.retry') {
        retries += 1
        return retries === 1
          ? { sessionId: 's1', projectId: 'p1', stage: 'failed', updatedAt: 200 }
          : { sessionId: 's1', projectId: 'p1', stage: 'ready', updatedAt: 300 }
      }
      return {}
    })
    const methods = () => bridge.request.mock.calls.map((call) => call[0])

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <WorktreeLifecycleBanner projectId="p1" sessionId="s1" />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('worktree-lifecycle-banner')).toBeTruthy()
    })
    expect(methods()).toContain('worktree.script.status')

    fireEvent.click(screen.getByRole('button', { name: '信任并运行' }))
    await waitFor(() => {
      expect(screen.getByText(/Worktree 初始化失败/)).toBeTruthy()
    })
    expect(bridge.request).toHaveBeenCalledWith(
      'worktree.script.trust',
      { projectId: 'p1', sha256: HASH },
      undefined,
    )
    expect(bridge.request).toHaveBeenCalledWith(
      'worktree.script.retry',
      { sessionId: 's1' },
      undefined,
    )

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => {
      expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()
    })
  })

  it('returns early when the bridge or hash is missing', async () => {
    const bridge = installBridge((method) => {
      if (method === 'worktree.script.status') {
        return {
          safeMode: false,
          path: '/repo/.cairn/worktree.json',
          relPath: '.cairn/worktree.json',
          trustStatus: 'untrusted',
          sessionState: {
            sessionId: 's1',
            projectId: 'p1',
            stage: 'skipped_untrusted',
            updatedAt: 100,
          },
        }
      }
      return {}
    })
    const methods = () => bridge.request.mock.calls.map((call) => call[0])

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <WorktreeLifecycleBanner projectId="p1" sessionId="s1" />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('worktree-lifecycle-banner')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '信任并运行' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(methods()).not.toContain('worktree.script.trust')

    clearBridge()
    fireEvent.click(screen.getByRole('button', { name: '信任并运行' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(methods()).not.toContain('worktree.script.trust')

    act(() => {
      bridge.emit('worktree.lifecycle.changed', {
        sessionId: 's1',
        projectId: 'p1',
        stage: 'failed',
        updatedAt: 200,
      })
    })
    await waitFor(() => {
      expect(screen.getByText(/Worktree 初始化失败/)).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(methods()).not.toContain('worktree.script.retry')
  })

  it('ignores a status response that resolves after unmount', async () => {
    let resolveStatus: ((value: unknown) => void) | undefined
    const bridge = installBridge((method) => {
      if (method === 'worktree.script.status') {
        return new Promise((resolve) => {
          resolveStatus = resolve
        })
      }
      return {}
    })
    const { unmount } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <WorktreeLifecycleBanner projectId="p1" sessionId="s1" />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(resolveStatus).toBeTypeOf('function')
    })
    unmount()
    await act(async () => {
      resolveStatus?.({
        safeMode: false,
        path: '/repo/.cairn/worktree.json',
        relPath: '.cairn/worktree.json',
        trustStatus: 'untrusted',
        sessionState: {
          sessionId: 's1',
          projectId: 'p1',
          stage: 'skipped_untrusted',
          updatedAt: 100,
        },
      })
      await Promise.resolve()
    })
    expect(bridge.request).toHaveBeenCalled()
    expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()
  })

  it('renders nothing without a bridge and accepts status without session state', async () => {
    clearBridge()
    const first = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <WorktreeLifecycleBanner projectId="p1" sessionId="s1" />
      </I18nextProvider>,
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(first.container.querySelector('[data-testid="worktree-lifecycle-banner"]')).toBeNull()
    first.unmount()

    const request = vi.fn(async () => ({
      safeMode: false,
      path: '/repo/.cairn/worktree.json',
      relPath: '.cairn/worktree.json',
      sha256: HASH,
      trustStatus: 'none',
    }))
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <WorktreeLifecycleBanner
          projectId="p1"
          sessionId="s1"
          api={{ request, on: () => () => undefined } as unknown as MainApi}
        />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(request).toHaveBeenCalled()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByTestId('worktree-lifecycle-banner')).toBeNull()
  })
})
