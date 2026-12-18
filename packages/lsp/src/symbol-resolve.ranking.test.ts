import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

describe('resolvePositionBySymbolName ranking edge cases', () => {
  it('matches workspace symbol names case-insensitively', async () => {
    const client = mockClient({
      workspace: [{ name: 'KeysOf', kind: 12, filePath: '/ws/util.ts', line: 2, character: 4 }],
    })
    const pos = await resolvePositionBySymbolName(client, '/ws/index.ts', 'keysOf', 200, {
      indexWaitMs: 20,
    })
    expect(pos).toMatchObject({ line: 2, character: 4 })
  })

  it('prefers shallower container names over deeply nested containers', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-depth-'))
    const shallow = path.join(root, 'shallow.rs')
    const deep = path.join(root, 'deep.rs')
    writeFileSync(shallow, 'fn Target() {}\n')
    writeFileSync(deep, 'fn Target() {}\n')
    const client = mockClient({
      workspace: [
        {
          name: 'Target',
          kind: 12,
          filePath: deep,
          line: 1,
          character: 4,
          containerName: 'a::b::c',
        },
        {
          name: 'Target',
          kind: 12,
          filePath: shallow,
          line: 1,
          character: 4,
          containerName: 'a::b',
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(
      client,
      path.join(root, 'ctx.rs'),
      'Target',
      400,
      {
        indexWaitMs: 20,
      },
    )
    expect(pos?.filePath).toBe(shallow)
  })

  it('uses document symbols when workspace search returns none', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-doc-only-'))
    const file = path.join(root, 'mod.ts')
    writeFileSync(file, 'export function OnlyDoc() {}\n')
    const client = mockClient({
      doc: [{ name: 'OnlyDoc', kind: 12, filePath: file, line: 1, character: 17 }],
      workspace: [],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'OnlyDoc', 400, { indexWaitMs: 20 })
    expect(pos?.line).toBe(1)
  })

  it('returns a re-export line when no better ranked symbol exists', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-reexp-'))
    const index = path.join(root, 'index.ts')
    writeFileSync(index, "export { Remote } from './remote.ts'\n")
    const client = mockClient({
      doc: [{ name: 'Remote', kind: 13, filePath: index, line: 1, character: 10 }],
    })
    const pos = await resolvePositionBySymbolName(client, index, 'Remote', 400, { indexWaitMs: 20 })
    expect(pos?.line).toBe(1)
  })

  it('anchors symbols without filePath to the query file', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-nopath-'))
    const file = path.join(root, 'mod.go')
    writeFileSync(file, 'func Orphan() {}\n')
    const client = mockClient({
      doc: [{ name: 'Orphan', kind: 12, line: 1, character: 6, filePath: file }],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Orphan', 200, { indexWaitMs: 20 })
    expect(pos?.filePath).toBe(file)
    expect(pos?.line).toBe(1)
  })

  it('rejects workspace hits in node_modules', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-nm-'))
    const file = path.join(root, 'index.ts')
    writeFileSync(file, 'export const Local = 1\n')
    const client = mockClient({
      workspace: [
        {
          name: 'Local',
          kind: 12,
          filePath: path.join(root, 'node_modules', 'pkg', 'index.ts'),
          line: 1,
          character: 1,
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Local', 400, { indexWaitMs: 20 })
    expect(pos?.filePath).toBe(file)
  })

  it('scores export function lines above class stubs', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-class-'))
    const file = path.join(root, 'mod.py')
    writeFileSync(file, 'class escape: pass\n')
    const client = mockClient({
      workspace: [
        { name: 'escape', kind: 5, filePath: file, line: 1, character: 7 },
        { name: 'escape', kind: 12, filePath: path.join(root, 'other.py'), line: 3, character: 5 },
      ],
    })
    writeFileSync(path.join(root, 'other.py'), 'def escape():\n    pass\n')
    const pos = await resolvePositionBySymbolName(client, file, 'escape', 400, { indexWaitMs: 20 })
    expect(pos?.filePath).toContain('other.py')
  })

  it('returns undefined when every candidate scores negative', async () => {
    const client = mockClient({
      workspace: [{ name: 'Other', kind: 12, filePath: '/ws/a.ts', line: 1, character: 1 }],
    })
    expect(
      await resolvePositionBySymbolName(client, '/ws/b.ts', 'Wanted', 200, { indexWaitMs: 20 }),
    ).toBeUndefined()
  })

  it('retries workspace symbols until the index fills in', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-retry-'))
    const query = path.join(root, 'empty.ts')
    const impl = path.join(root, 'impl.ts')
    writeFileSync(query, '//\n')
    writeFileSync(impl, 'export function Delayed() {}\n')
    let attempts = 0
    const client = {
      documentSymbols: vi.fn(async () => []),
      workspaceSymbols: vi.fn(async () => {
        attempts += 1
        return attempts < 2
          ? []
          : [{ name: 'Delayed', kind: 12, filePath: impl, line: 1, character: 17 }]
      }),
    } as unknown as LspClient
    const pos = await resolvePositionBySymbolName(client, query, 'Delayed', 400, {
      indexWaitMs: 250,
    })
    expect(pos?.filePath).toBe(impl)
    expect(attempts).toBeGreaterThanOrEqual(2)
  })

  it('prefers exact-case symbol names over case-insensitive hits', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-exact-'))
    const exact = path.join(root, 'exact.ts')
    const loose = path.join(root, 'loose.ts')
    writeFileSync(exact, 'export function Foo() {}\n')
    writeFileSync(loose, 'export function foo() {}\n')
    const client = mockClient({
      workspace: [
        { name: 'foo', kind: 12, filePath: loose, line: 1, character: 17 },
        { name: 'Foo', kind: 12, filePath: exact, line: 1, character: 17 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, path.join(root, 'ctx.ts'), 'Foo', 400, {
      indexWaitMs: 20,
    })
    expect(pos?.filePath).toBe(exact)
  })

  it('follows ranked import re-exports to the implementing file', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-rank-import-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const Shared = 1\n')
    writeFileSync(index, "export { Shared } from './utilities.ts'\n")
    const client = mockClient({
      doc: [{ name: 'Shared', kind: 13, filePath: index, line: 1, character: 10 }],
    })
    const pos = await resolvePositionBySymbolName(client, index, 'Shared', 400, { indexWaitMs: 20 })
    expect(pos?.filePath).toBe(utilities)
  })
})
