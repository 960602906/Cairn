// @vitest-environment jsdom
/**
 * 后台命令输出的订阅：收起时不订阅，展开时订阅一次，卸载时退订；
 * 输出由 `command.output` 推送写入 store，hook 只负责渲染。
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
  const subscribeCommandOutput = vi.fn(async () => undefined)
  const unsubscribeCommandOutput = vi.fn()
  const store = createStore<Record<string, unknown>>((set) => ({
    commandOutputs: state.output === undefined ? {} : { cmd1: state.output },
    subscribeCommandOutput,
    unsubscribeCommandOutput,
    setOutput: (next: BackgroundCommandOutput) => set({ commandOutputs: { cmd1: next } }),
  })) as unknown as SessionStore
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <SessionStoreProvider store={store}>{children}</SessionStoreProvider>
  )
  return { subscribeCommandOutput, unsubscribeCommandOutput, store, wrapper }
}

afterEach(() => {
  cleanup()
})

describe('useCommandOutput', () => {
  it('does not subscribe while collapsed', () => {
    const { subscribeCommandOutput, wrapper } = setup()
    const { result } = renderHook(() => useCommandOutput('cmd1', false, true), { wrapper })

    expect(result.current).toBeUndefined()
    expect(subscribeCommandOutput).not.toHaveBeenCalled()
  })

  it('subscribes once while expanded and unsubscribes on unmount', () => {
    const { subscribeCommandOutput, unsubscribeCommandOutput, wrapper } = setup({ output })
    const { result, unmount } = renderHook(() => useCommandOutput('cmd1', true, true), {
      wrapper,
    })

    expect(result.current).toEqual(output)
    expect(subscribeCommandOutput).toHaveBeenCalledTimes(1)
    unmount()
    expect(unsubscribeCommandOutput).toHaveBeenCalledWith('cmd1')
  })

  it('renders pushed chunks from the store', () => {
    const { store, wrapper } = setup({ output })
    const { result } = renderHook(() => useCommandOutput('cmd1', true, true), { wrapper })

    act(() => {
      const withChunk = {
        ...output,
        chunks: [{ stream: 'stdout' as const, text: 'hello\n' }],
      }
      ;(
        store.getState() as unknown as { setOutput(next: BackgroundCommandOutput): void }
      ).setOutput(withChunk)
    })
    expect(result.current?.chunks).toEqual([{ stream: 'stdout', text: 'hello\n' }])
  })
})
