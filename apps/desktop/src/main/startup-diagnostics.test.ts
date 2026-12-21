import { describe, expect, it, vi } from 'vitest'
import { createAppDiagnostics } from './app-diagnostics.js'
import { createStartupDiagnostics } from './startup-diagnostics.js'

vi.mock('./app-diagnostics.js', () => ({
  createAppDiagnostics: vi.fn(() => ({ kind: 'diagnostics' })),
}))

const base = {
  appInfo: { version: '0.0.0', channel: 'dev' } as never,
  getSettings: () => ({}) as never,
  getSandboxStatus: async () => ({}) as never,
  listMcpServers: () => ({ servers: [] }),
  storageStats: () => ({}) as never,
  logsDir: '/tmp/logs',
  knownSecrets: () => [] as const,
}

describe('createStartupDiagnostics', () => {
  it('enables hardware acceleration when Electron and settings allow it', () => {
    createStartupDiagnostics({
      ...base,
      app: { isHardwareAccelerationEnabled: () => true } as never,
      hardwareAccelerationSetting: () => true,
    })
    expect(createAppDiagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ hardwareAcceleration: true }),
    )
  })

  it('disables hardware acceleration when the user turns it off in settings', () => {
    createStartupDiagnostics({
      ...base,
      app: { isHardwareAccelerationEnabled: () => true } as never,
      hardwareAccelerationSetting: () => false,
    })
    expect(createAppDiagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ hardwareAcceleration: false }),
    )
  })

  it('disables hardware acceleration when Electron has turned it off', () => {
    createStartupDiagnostics({
      ...base,
      app: { isHardwareAccelerationEnabled: () => false } as never,
      hardwareAccelerationSetting: () => true,
    })
    expect(createAppDiagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ hardwareAcceleration: false }),
    )
  })

  it('treats an unset settings value as enabled when Electron allows it', () => {
    createStartupDiagnostics({
      ...base,
      app: { isHardwareAccelerationEnabled: () => true } as never,
      hardwareAccelerationSetting: () => undefined,
    })
    expect(createAppDiagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ hardwareAcceleration: true }),
    )
  })
})
