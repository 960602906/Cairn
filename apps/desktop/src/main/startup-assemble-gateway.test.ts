import { describe, expect, it, vi } from 'vitest'
import { installProductionGateway } from './startup-assemble-gateway.js'
import { createStartupDiagnostics } from './startup-diagnostics.js'
import { installStartupGatewayWithChannelWiring } from './startup-gateway.js'

vi.mock('./startup-diagnostics.js', () => ({
  createStartupDiagnostics: vi.fn(() => ({ diagnostics: true })),
}))

vi.mock('./startup-gateway.js', () => ({
  installStartupGatewayWithChannelWiring: vi.fn(() => ({
    gateway: { gateway: true },
    channelWiring: { channelWiring: true },
  })),
}))

vi.mock('electron', () => ({
  shell: { openPath: vi.fn(async () => 'ok') },
}))

describe('installProductionGateway', () => {
  it('wraps diagnostics and maps fallback shell actions', () => {
    const onFallbackAction = vi.fn()
    const scheduleChannelFinishedRef: { notify?: () => void } = {}
    const scheduleNotifierRef: { openSession?: (id: string) => void } = {}
    const result = installProductionGateway({
      gatewayDeps: { onFallbackAction } as never,
      diagnosticsInput: { logsDir: '/logs' } as never,
      scheduleChannelFinishedRef,
      scheduleNotifierRef,
      wiring: { storage: {} } as never,
      paths: { root: '/data', logs: '/logs' },
    })
    expect(createStartupDiagnostics).toHaveBeenCalled()
    expect(installStartupGatewayWithChannelWiring).toHaveBeenCalled()
    const passed = vi.mocked(installStartupGatewayWithChannelWiring).mock.calls[0]![0]
    expect(passed.gatewayDeps.diagnostics).toEqual({ diagnostics: true })
    passed.gatewayDeps.onFallbackAction('retry')
    expect(onFallbackAction).toHaveBeenCalledWith('retry')
    passed.gatewayDeps.onFallbackAction('openLogs')
    passed.gatewayDeps.onFallbackAction('openData')
    expect(result.gateway).toEqual({ gateway: true })
    expect(result.channelWiring).toEqual({ channelWiring: true })
  })
})
