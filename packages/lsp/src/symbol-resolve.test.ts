import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LspClient, LspSymbol } from './client.js'
import { resolvePositionFromImportLine } from './source-symbol-scan.js'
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
  it('prefers a concrete implementation over a same-file re-export stub', async () => {
    const client = mockClient({
      doc: [{ name: 'keysOf', kind: 12, filePath: '/ws/src/index.ts', line: 30, character: 9 }],
      workspace: [
        {
          name: 'keysOf',
          kind: 14,
          filePath: '/ws/src/utilities.ts',
          line: 1,
          character: 17,
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/src/index.ts', 'keysOf', 1_000, {
      indexWaitMs: 100,
    })
    expect(pos).toEqual({
      filePath: '/ws/src/utilities.ts',
      line: 1,
      character: 17,
    })
  })

  it('ranks export async function and class context lines', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-ts-rank-'))
    const mod = path.join(root, 'mod.ts')
    writeFileSync(
      mod,
      'export class FooAliasProtocol {}\nexport async function Foo() {}\nclass Foo {}\n',
    )
    const client = mockClient({
      workspace: [
        { name: 'Foo', kind: 5, filePath: mod, line: 1, character: 14 },
        { name: 'Foo', kind: 12, filePath: mod, line: 2, character: 31 },
        { name: 'Foo', kind: 5, filePath: mod, line: 3, character: 7 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, mod, 'Foo', 1_000, { indexWaitMs: 50 })
    expect(pos?.line).toBe(2)
  })

  it('prefers Go func symbols over a type with the same name', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-go-'))
    const go = path.join(root, 'list.go')
    writeFileSync(go, 'package list\n\ntype list_t int\n\nfunc list_new() list_t { return 0 }\n')
    const client = mockClient({
      workspace: [
        { name: 'list_new', kind: 5, filePath: go, line: 3, character: 6 },
        { name: 'list_new', kind: 12, filePath: go, line: 5, character: 6 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, go, 'list_new', 1_000, {
      indexWaitMs: 50,
    })
    expect(pos).toMatchObject({ line: 5, character: 6 })
  })

  it('prefers a Python def over a same-name type alias line', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-py-'))
    const init = path.join(root, '__init__.py')
    writeFileSync(init, 'class _TPEscape: pass\n\ndef escape(x):\n    return x\n')
    const client = mockClient({
      workspace: [
        { name: 'escape', kind: 5, filePath: init, line: 1, character: 7 },
        { name: 'escape', kind: 12, filePath: init, line: 3, character: 5 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, init, 'escape', 1_000, {
      indexWaitMs: 50,
    })
    expect(pos).toMatchObject({ filePath: init, line: 3, character: 5 })
  })

  it('deprioritizes deeply nested container names', async () => {
    const client = mockClient({
      workspace: [
        {
          name: 'Target',
          kind: 12,
          filePath: '/ws/a.rs',
          line: 1,
          character: 1,
          containerName: 'a::b::c',
        },
        {
          name: 'Target',
          kind: 12,
          filePath: '/ws/a.rs',
          line: 5,
          character: 1,
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/a.rs', 'Target', 500, {
      indexWaitMs: 50,
    })
    expect(pos?.line).toBe(5)
  })

  it('ranks struct Buffer above nested associated types', async () => {
    const client = mockClient({
      workspace: [
        {
          name: 'Buffer',
          kind: 23,
          filePath: '/ws/lib.rs',
          line: 72,
          character: 12,
        },
        {
          name: 'Buffer',
          kind: 26,
          filePath: '/ws/lib.rs',
          line: 10,
          character: 1,
          containerName: 'itoa::private::Sealed',
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/lib.rs', 'Buffer', 1_000, {
      indexWaitMs: 100,
    })
    expect(pos).toEqual({ filePath: '/ws/lib.rs', line: 72, character: 12 })
  })

  it('follows import lines to the implementing module when only doc symbols exist', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-import-'))
    const index = path.join(root, 'index.ts')
    writeFileSync(path.join(root, 'utilities.ts'), 'export const keysOf = () => []\n')
    const importLine = "import { keysOf } from './utilities.ts'"
    writeFileSync(index, `${importLine}\n`)
  const imported = await resolvePositionFromImportLine(index, importLine, 'keysOf')
    expect(imported?.filePath).toContain('utilities.ts')
    const client = mockClient({
      doc: [{ name: 'keysOf', kind: 13, filePath: index, line: 1, character: 10 }],
    })
    const pos = await resolvePositionBySymbolName(client, index, 'keysOf', 1_000, {
      indexWaitMs: 50,
    })
    expect(pos?.filePath).toContain('utilities.ts')
    expect(pos).toMatchObject({ line: 1, character: 14 })
  })

  it('matches symbol names case-insensitively', async () => {
    const client = mockClient({
      workspace: [{ name: 'KeysOf', kind: 12, filePath: '/ws/util.ts', line: 2, character: 4 }],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/index.ts', 'keysOf', 500, {
      indexWaitMs: 50,
    })
    expect(pos).toMatchObject({ line: 2, character: 4 })
  })

  it('ignores workspace symbols with a different name', async () => {
    const client = mockClient({
      workspace: [{ name: 'Other', kind: 12, filePath: '/ws/a.ts', line: 1, character: 1 }],
    })
    expect(
      await resolvePositionBySymbolName(client, '/ws/a.ts', 'Wanted', 200, { indexWaitMs: 20 }),
    ).toBeUndefined()
  })

  it('returns a local stub position when symbols are absent but the name appears in source', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-stub-'))
    const file = path.join(root, 'app.go')
    writeFileSync(file, 'package main\nfunc main() { helper() }\n')
    const client = mockClient({ doc: [], workspace: [] })
    const pos = await resolvePositionBySymbolName(client, file, 'helper', 200, { indexWaitMs: 20 })
    expect(pos).toMatchObject({ filePath: file, line: 2 })
  })
})
