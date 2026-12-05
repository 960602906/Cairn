// @vitest-environment jsdom
/**
 * 后台命令输出的读取与刷新：收起时不读，展开时读一次，运行中每秒刷新，卸载后停止。
 */
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { BackgroundCommandOutput } from '@cairn/protocol'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { useCommandOutput } from './use-command-output.js'

const output: BackgroundCommandOutput = {
  command: {
    commandId: 'cmd1',
    sessionId: 's1',
    runId: 'r1',
    command: 'npm run dev',
    cwd: '/work',
    startedAt: 1,
    status: 'running',
  },
  chunks: [],
  omittedChars: 0,
}

function setup(state: { readonly output?: BackgroundCommandOutput } = {}) {
  const loadCommandOutput = vi.fn(async () => undefined)
  const store = createStore<Record<string, unknown>>(() => ({
    commandOutputs: state.output === undefined ? {} : { cmd1: state.output },
    loadCommandOutput,
  })) as unknown as SessionStore
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <SessionStoreProvider store={store}>{children}</SessionStoreProvider>
  )
  return { loadCommandOutput, wrapper }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useCommandOutput', () => {
  it('reads nothing while the output is collapsed', () => {
    const { loadCommandOutput, wrapper } = setup()
    const { result } = renderHook(() => useCommandOutput('cmd1', false, true), { wrapper })

    expect(result.current).toBeUndefined()
    expect(loadCommandOutput).not.toHaveBeenCalled()
  })

  it('reads once for a finished command and does not poll', async () => {
    vi.useFakeTimers()
    const { loadCommandOutput, wrapper } = setup({ output })
    const { result } = renderHook(() => useCommandOutput('cmd1', true, false), { wrapper })

    expect(result.current).toEqual(output)
    expect(loadCommandOutput).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(3_000))
    expect(loadCommandOutput).toHaveBeenCalledTimes(1)
  })

  it('polls every second while running and stops after unmount', async () => {
    vi.useFakeTimers()
    const { loadCommandOutput, wrapper } = setup({ output })
    const { unmount } = renderHook(() => useCommandOutput('cmd1', true, true), { wrapper })
    expect(loadCommandOutput).toHaveBeenCalledTimes(1)

    await act(() => vi.advanceTimersByTimeAsync(3_000))
    expect(loadCommandOutput).toHaveBeenCalledTimes(4)

    unmount()
    await act(() => vi.advanceTimersByTimeAsync(3_000))
    expect(loadCommandOutput).toHaveBeenCalledTimes(4)
  })
})
