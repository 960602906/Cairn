// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTicker } from './use-ticker.js'

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
})

describe('useTicker', () => {
  it('returns Date.now() immediately and updates on its interval', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { result } = renderHook(() => useTicker(1_000))
    expect(result.current).toBe(1_000)

    act(() => {
      vi.setSystemTime(2_000)
      vi.advanceTimersByTime(1_000)
    })
    expect(result.current).toBe(3_000)
  })

  it('shares one underlying timer for the same interval', () => {
    vi.useFakeTimers()
    const first = renderHook(() => useTicker(1_000))
    const second = renderHook(() => useTicker(1_000))
    expect(vi.getTimerCount()).toBe(1)

    first.unmount()
    expect(vi.getTimerCount()).toBe(1)
    second.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not register when disabled and keeps other intervals separate', () => {
    vi.useFakeTimers()
    const disabled = renderHook(() => useTicker(1_000, { enabled: false }))
    expect(vi.getTimerCount()).toBe(0)
    disabled.unmount()

    renderHook(() => useTicker(1_000))
    renderHook(() => useTicker(250))
    expect(vi.getTimerCount()).toBe(2)
  })

  it('pauses while the document is hidden and refreshes immediately on resume', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { result } = renderHook(() => useTicker(1_000))

    act(() => setHidden(true))
    expect(vi.getTimerCount()).toBe(0)

    act(() => {
      vi.setSystemTime(5_000)
      setHidden(false)
    })
    expect(result.current).toBe(5_000)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('refreshes immediately when resetKey changes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const { result, rerender } = renderHook(
      ({ resetKey }: { resetKey: number }) => useTicker(1_000, { resetKey }),
      { initialProps: { resetKey: 1 } },
    )
    vi.setSystemTime(3_000)
    rerender({ resetKey: 2 })
    expect(result.current).toBe(3_000)
  })

  it('stops the shared timer when all subscribers unmount', () => {
    vi.useFakeTimers()
    const { unmount } = renderHook(() => useTicker(500))
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
