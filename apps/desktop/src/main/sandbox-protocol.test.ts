import { describe, expect, it, vi } from 'vitest'

const { handleMock } = vi.hoisted(() => ({ handleMock: vi.fn() }))
vi.mock('electron', () => ({
  protocol: {
    handle: handleMock,
  },
}))

import { registerSandboxProtocol, SANDBOX_CSP, SANDBOX_HOST_HTML } from './sandbox-protocol.js'

describe('registerSandboxProtocol', () => {
  it('registers cairn-sandbox protocol handler with strict CSP response', async () => {
    registerSandboxProtocol()
    expect(handleMock).toHaveBeenCalledWith('cairn-sandbox', expect.any(Function))
    const handler = handleMock.mock.calls[0]?.[1] as () => Response
    const res = handler()
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('content-security-policy')).toBe(SANDBOX_CSP)
    expect(await res.text()).toBe(SANDBOX_HOST_HTML)
  })
})
