import { describe, expect, it, vi } from 'vitest'
import type { LspClient, LspSymbol } from './client.js'
import { resolvePositionBySymbolName } from './symbol-resolve.js'

function mockClient(symbols: {
  readonly doc?: readonly LspSymbol[]
  readonly workspace?: readonly LspSymbol[]
}): LspClient {
  return {
    documentSymbols: vi.fn(async () => symbols.doc ?? []),
    workspaceSymbols: vi.fn(async () => symbols.workspace ?? []),
  } as unknown as LspClient
}

describe('resolvePositionBySymbolName', () => {
  it('prefers document symbols in the target file', async () => {
    const client = mockClient({
      doc: [
        {
          name: 'keysOf',
          kind: 12,
          filePath: '/ws/src/utilities.ts',
          line: 1,
          character: 17,
        },
        { name: 'keysOf', kind: 12, filePath: '/ws/src/index.ts', line: 30, character: 9 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/src/utilities.ts', 'keysOf', 1_000)
    expect(pos).toEqual({ line: 1, character: 17 })
  })

  it('falls back to workspace symbols', async () => {
    const client = mockClient({
      workspace: [
        {
          name: 'Buffer',
          kind: 5,
          filePath: '/ws/lib.rs',
          line: 10,
          character: 1,
          containerName: 'itoa',
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/lib.rs', 'Buffer', 1_000)
    expect(pos).toEqual({ line: 10, character: 1 })
  })
})
