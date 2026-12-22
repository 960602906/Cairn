import { describe, expect, it, vi } from 'vitest'
import { ToolError, createToolRegistry } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { createMemoryClient, registerMemoryTools } from './host-memory-tools.js'

const AGENT = { id: 'builtin.coder', version: 1 }

describe('host-memory-tools', () => {
  it('maps RpcError codes to ToolError and rethrows non-RpcError across remember/recall/forget/update', async () => {
    const request = vi.fn()
    const client = createMemoryClient({ request })

    // remember: scope_not_allowed, disabled, other RpcError, non-RpcError
    request.mockRejectedValueOnce(new RpcError('memory.scope_not_allowed', {}))
    await expect(client.remember('r1', AGENT, { scope: 'project', content: 'x' })).rejects.toThrow(
      ToolError,
    )

    request.mockRejectedValueOnce(new RpcError('memory.disabled', {}))
    await expect(client.remember('r1', AGENT, { scope: 'project', content: 'x' })).rejects.toThrow(
      /turned off/,
    )

    request.mockRejectedValueOnce(new RpcError('memory.other', {}))
    await expect(client.remember('r1', AGENT, { scope: 'project', content: 'x' })).rejects.toThrow(
      /memory\.other/,
    )

    request.mockRejectedValueOnce(new Error('network'))
    await expect(client.remember('r1', AGENT, { scope: 'project', content: 'x' })).rejects.toThrow(
      'network',
    )

    // recall: success with & without limit, RpcError variants, non-RpcError
    request.mockResolvedValueOnce({ entries: [] })
    expect(await client.recall(AGENT, 'q')).toEqual({ entries: [] })

    request.mockResolvedValueOnce({ entries: [] })
    expect(await client.recall(AGENT, 'q', 5)).toEqual({ entries: [] })

    for (const code of [
      'memory.scope_not_allowed',
      'memory.disabled',
      'memory.not_found',
      'memory.not_active',
      'memory.unknown',
    ]) {
      request.mockRejectedValueOnce(new RpcError(code, {}))
      await expect(client.recall(AGENT, 'q')).rejects.toThrow(ToolError)
    }

    request.mockRejectedValueOnce(new Error('boom'))
    await expect(client.recall(AGENT, 'q')).rejects.toThrow('boom')

    // forget: RpcError & non-RpcError
    request.mockRejectedValueOnce(new RpcError('memory.not_found', {}))
    await expect(client.forget('r1', AGENT, { memoryId: 'm1' })).rejects.toThrow(ToolError)
    request.mockRejectedValueOnce(new Error('boom-forget'))
    await expect(client.forget('r1', AGENT, { memoryId: 'm1' })).rejects.toThrow('boom-forget')

    // update: RpcError & non-RpcError
    request.mockRejectedValueOnce(new RpcError('memory.not_active', {}))
    await expect(client.update('r1', AGENT, { memoryId: 'm1', content: 'c' })).rejects.toThrow(
      ToolError,
    )
    request.mockRejectedValueOnce(new Error('boom-update'))
    await expect(client.update('r1', AGENT, { memoryId: 'm1', content: 'c' })).rejects.toThrow(
      'boom-update',
    )
  })

  it('registers remember/forget/update/recall tools according to memory policy', () => {
    const client = createMemoryClient({ request: vi.fn() })

    const regNone = createToolRegistry()
    expect(
      registerMemoryTools({
        registry: regNone,
        client,
        runId: 'r1',
        agent: AGENT,
        policy: undefined,
        mode: 'interactive',
      }),
    ).toEqual({ rememberEnabled: false, recallEnabled: false })

    const regReadOnly = createToolRegistry()
    expect(
      registerMemoryTools({
        registry: regReadOnly,
        client,
        runId: 'r1',
        agent: AGENT,
        policy: { scopes: ['project'], write: 'never' },
        mode: 'interactive',
      }),
    ).toEqual({ rememberEnabled: false, recallEnabled: true })

    const regFull = createToolRegistry()
    expect(
      registerMemoryTools({
        registry: regFull,
        client,
        runId: 'r1',
        agent: AGENT,
        policy: { scopes: ['session', 'project'], write: 'auto' },
        mode: 'interactive',
      }),
    ).toEqual({ rememberEnabled: true, recallEnabled: true })
  })
})
