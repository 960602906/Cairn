import { describe, expect, it, vi } from 'vitest'
import { registerHookSettingsHandlers } from './renderer-gateway-hook-settings.js'

describe('registerHookSettingsHandlers', () => {
  it('forwards hooks.list, setEnabled, and revealFile', async () => {
    const hookSettings = {
      list: vi.fn(() => ({ groups: [] })),
      setEnabled: vi.fn(() => ({ groups: [] })),
      revealFile: vi.fn(() => ({})),
    }
    const handlers = new Map<string, (params: unknown) => unknown>()
    const endpoint = {
      handle: (method: string, handler: (params: unknown) => unknown) => {
        handlers.set(method, handler)
      },
    }
    registerHookSettingsHandlers(endpoint as never, hookSettings)
    expect(handlers.get('hooks.list')!({ sessionId: 's1' })).toEqual({ groups: [] })
    expect(hookSettings.list).toHaveBeenCalledWith({ sessionId: 's1' })
    await handlers.get('hooks.setEnabled')!({
      sessionId: 's1',
      hookId: 'g:1',
      fingerprint: 'fp',
      enabled: false,
    })
    await handlers.get('hooks.revealFile')!({ sessionId: 's1', source: 'global' })
    expect(hookSettings.revealFile).toHaveBeenCalledWith({ sessionId: 's1', source: 'global' })
  })
})
