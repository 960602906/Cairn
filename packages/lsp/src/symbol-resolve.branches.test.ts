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

describe('resolvePositionBySymbolName branch coverage', () => {
  it('follows source-text import stubs when ranked symbols are absent', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-src-stub-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const Shared = 1\n')
    writeFileSync(index, "export { Shared } from './utilities.ts'\n")
    const client = mockClient({ doc: [], workspace: [] })
    const pos = await resolvePositionBySymbolName(client, index, 'Shared', 400, { indexWaitMs: 30 })
    expect(pos?.filePath).toBe(utilities)
  })

  it('skips import follow when the ranked symbol is not on an import line', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-no-follow-'))
    const file = path.join(root, 'mod.ts')
    writeFileSync(file, 'export function Foo() {}\n')
    const client = mockClient({
      doc: [{ name: 'Foo', kind: 12, filePath: file, line: 1, character: 17 }],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Foo', 300, { indexWaitMs: 20 })
    expect(pos).toEqual({ filePath: file, line: 1, character: 17 })
  })

  it('prefers a foreign implementation when the query file only re-exports it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-foreign-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export function Target() {}\n')
    writeFileSync(index, "export { Target } from './utilities.ts'\n")
    const client = mockClient({
      doc: [{ name: 'Target', kind: 13, filePath: index, line: 1, character: 10 }],
      workspace: [{ name: 'Target', kind: 12, filePath: utilities, line: 1, character: 17 }],
    })
    const pos = await resolvePositionBySymbolName(client, index, 'Target', 400, { indexWaitMs: 30 })
    expect(pos?.filePath).toBe(utilities)
  })

  it('prefers shallow container names over deeply nested ones', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-depth-'))
    const file = path.join(root, 'lib.rs')
    writeFileSync(file, 'fn nested_run() {}\nfn run() {}\n')
    const client = mockClient({
      workspace: [
        {
          name: 'run',
          kind: 12,
          filePath: file,
          line: 1,
          character: 4,
          containerName: 'outer::inner::more',
        },
        {
          name: 'run',
          kind: 12,
          filePath: file,
          line: 2,
          character: 4,
          containerName: 'crate',
        },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'run', 400, { indexWaitMs: 20 })
    expect(pos?.line).toBe(2)
  })

  it('includes case-insensitive workspace symbol matches in the ranking pool', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-case-'))
    const file = path.join(root, 'mod.ts')
    writeFileSync(file, 'export function target() {}\n')
    const client = mockClient({
      workspace: [{ name: 'target', kind: 12, filePath: file, line: 1, character: 17 }],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Target', 400, { indexWaitMs: 20 })
    expect(pos?.line).toBe(1)
  })

  it('prefers export async function definitions when ranking workspace symbols', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-async-fn-'))
    const mod = path.join(root, 'remote.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(mod, 'export async function run() {}\nexport const run = 1\n')
    writeFileSync(index, "import { run } from './remote.ts'\n")
    const client = mockClient({
      doc: [],
      workspace: [
        { name: 'run', kind: 12, filePath: mod, line: 1, character: 23 },
        { name: 'run', kind: 12, filePath: mod, line: 2, character: 14 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, index, 'run', 400, { indexWaitMs: 30 })
    expect(pos?.filePath).toBe(mod)
    expect(pos?.line).toBe(1)
  })

  it('follows ranked re-export symbols to the implementation module', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-rank-import-'))
    const remote = path.join(root, 'remote.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(remote, 'export async function run() {}\n')
    writeFileSync(index, "export { run } from './remote.ts'\n")
    const client = mockClient({
      doc: [{ name: 'run', kind: 12, filePath: index, line: 1, character: 10 }],
      workspace: [{ name: 'run', kind: 12, filePath: remote, line: 1, character: 23 }],
    })
    const pos = await resolvePositionBySymbolName(client, index, 'run', 400, { indexWaitMs: 30 })
    expect(pos?.filePath).toBe(remote)
  })

  it('scores interface and type-parameter symbols lower than functions', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-kinds-'))
    const file = path.join(root, 'types.ts')
    writeFileSync(
      file,
      'export interface Box {}\nexport type Box = number\nexport function Box() {}\n',
    )
    const client = mockClient({
      workspace: [
        { name: 'Box', kind: 11, filePath: file, line: 1, character: 18 },
        { name: 'Box', kind: 26, filePath: file, line: 2, character: 13 },
        { name: 'Box', kind: 12, filePath: file, line: 3, character: 17 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Box', 400, { indexWaitMs: 20 })
    expect(pos?.line).toBe(3)
  })

  it('anchors symbols without a file path and uses the default index wait', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-no-file-'))
    const file = path.join(root, 'mod.ts')
    writeFileSync(file, 'const Orphan = () => {}\n')
    const client = mockClient({
      workspace: [{ name: 'Orphan', kind: 12, filePath: '', line: 1, character: 7 }],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Orphan', 300)
    expect(pos).toEqual({ filePath: file, line: 1, character: 7 })
  })

  it('breaks ranking ties by later symbol line', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sym-tie-'))
    const file = path.join(root, 'mod.ts')
    writeFileSync(file, '// one\n// two\n')
    const client = mockClient({
      workspace: [
        { name: 'Tie', kind: 12, filePath: file, line: 1, character: 3 },
        { name: 'Tie', kind: 12, filePath: file, line: 2, character: 3 },
      ],
    })
    const pos = await resolvePositionBySymbolName(client, file, 'Tie', 300, { indexWaitMs: 20 })
    expect(pos?.line).toBe(2)
  })
})
