import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryMaintenanceService } from './memory-maintenance-service.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('createMemoryMaintenanceService', () => {
  it('启动后延迟执行，并按间隔重复整理', () => {
    vi.useFakeTimers()
    const consolidate = vi.fn(() => ({ merged: 1, decayed: 2 }))
    const service = createMemoryMaintenanceService({
      consolidate,
      initialDelayMs: 1_000,
      intervalMs: 5_000,
    })
    expect(consolidate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(consolidate).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5_000)
    expect(consolidate).toHaveBeenCalledTimes(2)
    service.stop()
    vi.advanceTimersByTime(20_000)
    expect(consolidate).toHaveBeenCalledTimes(2)
  })

  it('整理失败时交给 onError，不抛出', () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    const service = createMemoryMaintenanceService({
      consolidate: () => {
        throw new Error('boom')
      },
      initialDelayMs: 0,
      onError,
    })
    expect(() => vi.advanceTimersByTime(0)).not.toThrow()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
    service.run()
    expect(onError).toHaveBeenCalledTimes(2)
    service.stop()
  })
})
