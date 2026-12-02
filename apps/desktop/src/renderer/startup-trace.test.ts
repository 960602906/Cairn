// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('renderer startup trace', () => {
  beforeEach(() => {
    vi.stubEnv('DEV', true)
    delete document.documentElement.dataset['cairnReady']
    delete (globalThis as typeof globalThis & { __cairnStartupMarks?: unknown }).__cairnStartupMarks
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('records dev marks, readiness, and instruments slow IPC in development', async () => {
    const mod = await import('./startup-trace.js')
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    mod.mark('boot')
    const marks = (globalThis as { __cairnStartupMarks?: { name: string }[] }).__cairnStartupMarks
    expect(marks).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'boot' })]))
    mod.markReady()
    expect(document.documentElement.dataset['cairnReady']).toMatch(/^\d+$/)
    mod.markFirstPaint()
    const slow = mod.instrumentRequests({
      request: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 55))
        return { ok: true }
      }),
    })
    await (slow as { request: (method: string) => Promise<unknown> }).request('slow.method')
    await (slow as { request: (...args: unknown[]) => Promise<unknown> }).request(42)
    expect(info.mock.calls.some(([line]) => String(line).includes('ipc slow.method'))).toBe(true)
    expect(info.mock.calls.some(([line]) => String(line).includes('ipc ?'))).toBe(true)
    info.mockRestore()
  })

  it('skips long-task observation when PerformanceObserver is unavailable', async () => {
    const original = globalThis.PerformanceObserver
    // @ts-expect-error test doubles
    delete globalThis.PerformanceObserver
    const mod = await import('./startup-trace.js')
    expect(() => mod.observeLongTasks()).not.toThrow()
    globalThis.PerformanceObserver = original
  })

  it('ignores unsupported longtask observer errors', async () => {
    class BrokenObserver {
      observe() {
        throw new Error('no longtask')
      }
    }
    globalThis.PerformanceObserver = BrokenObserver as never
    const mod = await import('./startup-trace.js')
    expect(() => mod.observeLongTasks()).not.toThrow()
  })

  it('does not record marks when not in development', async () => {
    vi.stubEnv('DEV', false)
    vi.resetModules()
    const mod = await import('./startup-trace.js')
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    mod.mark('skip')
    mod.markFirstPaint()
    mod.observeLongTasks()
    const same = mod.instrumentRequests({ request: async () => ({}) })
    expect(same.request).toBeDefined()
    expect((globalThis as { __cairnStartupMarks?: unknown }).__cairnStartupMarks).toBeUndefined()
    expect(info).not.toHaveBeenCalled()
  })
})
