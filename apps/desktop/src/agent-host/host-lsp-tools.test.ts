import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, type ToolContext } from '@cairn/core'
import { createHostLspFileNotifier, registerHostLspTool } from './host-lsp-tools.js'

type HostEndpoint = Parameters<typeof registerHostLspTool>[1]

function fakeEndpoint(requestImpl: (method: string, params: unknown) => Promise<unknown>) {
  const request = vi.fn(requestImpl)
  return { endpoint: { request } as unknown as HostEndpoint, request }
}

describe('host LSP tool wiring', () => {
  it('registers the read-only lsp tool once and routes queries through the endpoint', async () => {
    const registry = createToolRegistry()
    const { endpoint, request } = fakeEndpoint(async () => ({
      available: true,
      serverName: 'mock-ts',
      text: 'src/a.ts:2:5',
    }))

    registerHostLspTool(registry, endpoint)
    registerHostLspTool(registry, endpoint)
    expect(registry.get('lsp')?.category).toBe('read')

    const tool = registry.get('lsp')
    const ctx = {
      workspaceRoot: '/ws',
      resolvePath: async () => ({
        ok: true,
        path: { absolute: '/ws/src/a.ts', relative: 'src/a.ts' },
      }),
    } as unknown as ToolContext
    const normalized = await tool!.normalize!({ operation: 'definition', path: 'src/a.ts' }, ctx)
    const output = await tool!.execute(normalized.input, ctx)
    expect(request).toHaveBeenCalledWith('host.lsp.query', {
      workspacePath: '/ws',
      operation: 'definition',
      filePath: 'src/a.ts',
    })
    expect(output.content[0]).toEqual({ type: 'text', text: '[LSP:mock-ts] src/a.ts:2:5' })
  })

  it('forwards diagnostics from file-change notifications', async () => {
    const withDiagnostics = fakeEndpoint(async () => ({ diagnosticsText: 'ERROR a.ts:1:1 boom' }))
    const notify = createHostLspFileNotifier(withDiagnostics.endpoint, '/ws')
    expect(await notify('a.ts', 'BAD')).toBe('ERROR a.ts:1:1 boom')
    expect(withDiagnostics.request).toHaveBeenCalledWith('host.lsp.notifyFileChanged', {
      workspacePath: '/ws',
      filePath: 'a.ts',
      content: 'BAD',
    })

    const withoutDiagnostics = fakeEndpoint(async () => ({}))
    expect(await createHostLspFileNotifier(withoutDiagnostics.endpoint, '/ws')('a.ts', 'ok')).toBe(
      undefined,
    )

    const pending = fakeEndpoint(async () => ({ diagnosticsPending: true }))
    expect(await createHostLspFileNotifier(pending.endpoint, '/ws')('a.ts', 'ok')).toContain(
      'not ready yet',
    )
  })
})
