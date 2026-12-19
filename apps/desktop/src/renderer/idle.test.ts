// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onIdle } from './idle.js'

describe('onIdle', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('runs callback immediately in test mode and returns no-op cancel', () => {
    const cb = vi.fn()
    const cancel = onIdle(cb)
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cancel()).toBeUndefined()
  })

  it('uses requestIdleCallback when available outside test mode', () => {
    vi.stubEnv('MODE', 'production')
    const cb = vi.fn()
    const req = vi.fn((fn: IdleRequestCallback) => {
      fn({ didTimeout: false, timeRemaining: () => 10 })
      return 42
    })
    const cancelIdle = vi.fn()
    Object.defineProperty(window, 'requestIdleCallback', { value: req, configurable: true })
    Object.defineProperty(window, 'cancelIdleCallback', { value: cancelIdle, configurable: true })

    const cancel = onIdle(cb, 500)
    expect(req).toHaveBeenCalledWith(expect.any(Function), { timeout: 500 })
    expect(cb).toHaveBeenCalledTimes(1)
    cancel()
    expect(cancelIdle).toHaveBeenCalledWith(42)
  })

  it('falls back to setTimeout when requestIdleCallback is unavailable', () => {
    vi.stubEnv('MODE', 'production')
    Object.defineProperty(window, 'requestIdleCallback', { value: undefined, configurable: true })
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout').mockReturnValue(99 as unknown as number)
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout').mockImplementation(() => undefined)
    const cb = vi.fn()

    const cancel = onIdle(cb)
    expect(setTimeoutSpy).toHaveBeenCalledWith(cb, 200)
    cancel()
    expect(clearTimeoutSpy).toHaveBeenCalledWith(99)
  })
})
