import { describe, expect, it, vi } from 'vitest'
import type { McpManager } from '@cairn/mcp'
import { createPluginMcpBridge } from './plugin-mcp-bridge.js'

describe('plugin-mcp-bridge (M16-01)', () => {
  it('reports ownership for plugin server ids', () => {
    const manager = {
      get: vi.fn(),
      add: vi.fn(async () => ({ serverId: 'plugin:acme', status: 'connected', tools: [] })),
      remove: vi.fn(),
      call: vi.fn(async () => ({ text: 'ok', isError: false })),
    } as unknown as McpManager
    const bridge = createPluginMcpBridge({ manager })
    expect(bridge.owns('plugin:acme')).toBe(true)
    expect(bridge.owns('srv-1')).toBe(false)
  })
})
