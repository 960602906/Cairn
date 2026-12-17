import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LspClient, LspSymbol } from './client.js'
import { resolvePositionBySymbolName } from './symbol-resolve.js'

function mockClient(
  symbols: readonly LspSymbol[],
  docSymbols: readonly LspSymbol[] = [],
): LspClient {
  return {
    documentSymbols: vi.fn(async () => [...docSymbols]),
    workspaceSymbols: vi.fn(async () => [...symbols]),
  } as unknown as LspClient
}

describe('resolvePositionBySymbolName edge ranking', () => {
  it('merges document symbols into the ranking pool', async () => {
    const client = mockClient(
      [],
      [{ name: 'Local', kind: 12, filePath: '/ws/a.ts', line: 4, character: 7 }],
    )
    const pos = await resolvePositionBySymbolName(client, '/ws/a.ts', 'Local', 500, {
      indexWaitMs: 30,
    })
    expect(pos).toMatchObject({ line: 4, character: 7 })
  })

  it('rejects empty symbol names', async () => {
    const client = mockClient([])
    expect(await resolvePositionBySymbolName(client, '/ws/a.ts', '  ', 100)).toBeUndefined()
  })

  it('skips rustlib stdlib paths', async () => {
    const client = mockClient([
      {
        name: 'Sized',
        kind: 11,
        filePath: '/usr/lib/rustlib/src/rust/library/core/src/lib.rs',
        line: 1,
        character: 1,
      },
      { name: 'Sized', kind: 11, filePath: '/ws/lib.rs', line: 10, character: 1 },
    ])
    const pos = await resolvePositionBySymbolName(client, '/ws/lib.rs', 'Sized', 500, {
      indexWaitMs: 30,
    })
    expect(pos?.line).toBe(10)
  })

  it('skips node_modules and stdlib workspace symbols', async () => {
    const client = mockClient([
      {
        name: 'Target',
        kind: 12,
        filePath: '/ws/node_modules/lib/index.d.ts',
        line: 1,
        character: 1,
      },
      {
        name: 'Target',
        kind: 12,
        filePath: '/usr/local/go/src/builtin/builtin.go',
        line: 1,
        character: 1,
      },
      { name: 'Target', kind: 12, filePath: '/ws/pkg/real.go', line: 4, character: 6 },
    ])
    const pos = await resolvePositionBySymbolName(client, '/ws/pkg/real.go', 'Target', 500, {
      indexWaitMs: 30,
    })
    expect(pos).toMatchObject({ line: 4, character: 6 })
  })

  it('uses struct and enum line bonuses from real source text', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-edge-'))
    const rs = path.join(root, 'lib.rs')
    writeFileSync(rs, 'struct Wrapper {}\nenum Kind { A }\n')
    const client = mockClient([
      { name: 'Wrapper', kind: 23, filePath: rs, line: 1, character: 8 },
      { name: 'Kind', kind: 10, filePath: rs, line: 2, character: 6 },
    ])
    const wrap = await resolvePositionBySymbolName(client, rs, 'Wrapper', 500, { indexWaitMs: 30 })
    const kind = await resolvePositionBySymbolName(client, rs, 'Kind', 500, { indexWaitMs: 30 })
    expect(wrap?.line).toBe(1)
    expect(kind?.line).toBe(2)
  })

  it('recognizes Rust fn lines in source context scoring', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-rust-fn-'))
    const rs = path.join(root, 'lib.rs')
    writeFileSync(rs, 'fn run() {}\n')
    const client = mockClient([{ name: 'run', kind: 12, filePath: rs, line: 1, character: 4 }])
    const pos = await resolvePositionBySymbolName(client, rs, 'run', 500, { indexWaitMs: 30 })
    expect(pos?.line).toBe(1)
  })

  it('boosts Go type definitions when picking between symbol kinds', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-go-type-'))
    const go = path.join(root, 'types.go')
    writeFileSync(go, 'type list_t int\nfunc list_new() list_t { return 0 }\n')
    const client = mockClient([
      { name: 'list_t', kind: 5, filePath: go, line: 1, character: 6 },
    ])
    const pos = await resolvePositionBySymbolName(client, go, 'list_t', 500, { indexWaitMs: 30 })
    expect(pos?.line).toBe(1)
  })

  it('penalizes private containers and shallow nested modules', async () => {
    const client = mockClient([
      {
        name: 'Secret',
        kind: 12,
        filePath: '/ws/lib.rs',
        line: 1,
        character: 1,
        containerName: 'crate::private',
      },
      {
        name: 'Secret',
        kind: 12,
        filePath: '/ws/lib.rs',
        line: 3,
        character: 1,
        containerName: 'a::b',
      },
      { name: 'Secret', kind: 12, filePath: '/ws/lib.rs', line: 5, character: 1 },
    ])
    const pos = await resolvePositionBySymbolName(client, '/ws/lib.rs', 'Secret', 500, {
      indexWaitMs: 30,
    })
    expect(pos?.line).toBe(5)
  })
})