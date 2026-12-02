import { describe, expect, it, vi } from 'vitest'
import {
  configureStartupTrace,
  isTracing,
  mark,
  shouldTraceStartup,
  snapshot,
} from './startup-trace.js'

describe('main startup trace', () => {
  it('enables tracing for dev builds or explicit env flags', () => {
    expect(shouldTraceStartup({ CAIRN_STARTUP_TRACE: '1' })).toBe(true)
    expect(shouldTraceStartup({}, false)).toBe(true)
    expect(shouldTraceStartup({}, true)).toBe(false)
    expect(shouldTraceStartup({ CAIRN_STARTUP_TRACE: '0' }, true)).toBe(false)
  })

  it('records marks only while tracing is configured', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    configureStartupTrace(false)
    mark('skip')
    expect(snapshot()).toEqual({ enabled: false, marks: [] })
    configureStartupTrace(true)
    expect(isTracing()).toBe(true)
    mark('boot')
    expect(snapshot().marks.map((entry) => entry.name)).toContain('boot')
    info.mockRestore()
  })
})
