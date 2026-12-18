import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LspClient, LspLocation } from './client.js'
import { areOnlyImportStubLocations, resolveDefinitionLocations } from './definition-resolve.js'
import { readFileLine } from './snippets.js'

describe('resolveDefinitionLocations branch coverage', () => {
  it('keeps a concrete file result when import stubs appear alongside it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-mixed-'))
    const impl = path.join(root, 'impl.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(impl, 'export const x = 1\n')
    writeFileSync(index, "export { x } from './impl.ts'\nconst v = x()\n")
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: index,
          line: 1,
          character: 10,
          endLine: 1,
          endCharacter: 11,
        },
        {
          filePath: impl,
          line: 1,
          character: 14,
          endLine: 1,
          endCharacter: 15,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(client, index, 2, 5, 'x', readFileLine, 500)
    expect(result.some((loc) => loc.filePath === impl)).toBe(true)
    expect(result.every((loc) => !loc.filePath.endsWith('index.ts') || loc.line !== 1)).toBe(true)
  })

  it('keeps the original stub when followImportStub cannot resolve a symbol name', async () => {
    const stub: LspLocation = {
      filePath: '/ws/index.ts',
      line: 1,
      character: 1,
      endLine: 1,
      endCharacter: 2,
    }
    const client = {
      definition: vi.fn(async () => [stub]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/index.ts',
      1,
      1,
      undefined,
      async () => 'import { a, b } from "./m"',
      500,
    )
    expect(result[0]?.filePath).toBe(stub.filePath)
  })

  it('returns unscanned target definitions when filtering removes only import-shaped noise', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-target-raw-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, "export { keysOf } from './real.ts'\n")
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")
    const reexportStub: LspLocation = {
      filePath: utilities,
      line: 1,
      character: 10,
      endLine: 1,
      endCharacter: 16,
    }
    const client = {
      definition: vi.fn(async (fp: string) => {
        if (fp.endsWith('index.ts')) {
          return [
            {
              filePath: index,
              line: 1,
              character: 9,
              endLine: 1,
              endCharacter: 15,
            },
          ]
        }
        return [reexportStub]
      }),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      'keysOf',
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })

  it('synthesizes a module position when the final pass only has import stubs', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-final-synth-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "const v = keysOf({})\nimport { keysOf } from './utilities.ts'\n")
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: index,
          line: 2,
          character: 9,
          endLine: 2,
          endCharacter: 15,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      12,
      undefined,
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })

  it('returns deduped stubs from the import-line resolver when module targets are only re-exports', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-import-reexp-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, "export { keysOf } from './real.ts'\n")
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")
    const client = {
      definition: vi.fn(async (fp: string) => {
        if (fp.endsWith('utilities.ts')) {
          return [
            {
              filePath: utilities,
              line: 1,
              character: 10,
              endLine: 1,
              endCharacter: 16,
            },
          ]
        }
        return [
          {
            filePath: index,
            line: 1,
            character: 9,
            endLine: 1,
            endCharacter: 15,
          },
        ]
      }),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      'keysOf',
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })

  it('uses the cursor word as the effective symbol when no symbol hint is provided', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-usage-word-'))
    const impl = path.join(root, 'impl.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(impl, 'export const keysOf = () => []\n')
    writeFileSync(index, 'const v = keysOf()\n')
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: impl,
          line: 1,
          character: 14,
          endLine: 1,
          endCharacter: 20,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      12,
      undefined,
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(impl)
  })

  it('follows module imports when the cursor sits on an import statement', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-import-line-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export function keysOf<T>() {}\n')
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")
    const client = {
      definition: vi.fn(async (fp: string) => {
        if (fp.endsWith('index.ts')) {
          return [
            {
              filePath: index,
              line: 1,
              character: 9,
              endLine: 1,
              endCharacter: 15,
            },
          ]
        }
        return [
          {
            filePath: utilities,
            line: 1,
            character: 17,
            endLine: 1,
            endCharacter: 23,
          },
        ]
      }),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      12,
      undefined,
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(utilities)
    expect(result[0]?.character).toBe(17)
  })

  it('returns deduped target stubs from import follow when every target line is import-shaped', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-dedupe-stub-'))
    const real = path.join(root, 'real.ts')
    const barrel = path.join(root, 'barrel.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(real, 'export const keysOf = () => []\n')
    writeFileSync(barrel, "export { keysOf } from './real.ts'\n")
    writeFileSync(index, "import { keysOf } from './barrel.ts'\n")
    const client = {
      definition: vi.fn(async (fp: string) => {
        if (fp.endsWith('index.ts')) {
          return [
            {
              filePath: index,
              line: 1,
              character: 9,
              endLine: 1,
              endCharacter: 15,
            },
          ]
        }
        if (fp.endsWith('barrel.ts')) {
          return [
            {
              filePath: barrel,
              line: 1,
              character: 10,
              endLine: 1,
              endCharacter: 16,
            },
          ]
        }
        return []
      }),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      'keysOf',
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(barrel)
  })

  it('passes through non-import locations without calling followImportStub', async () => {
    const concrete: LspLocation = {
      filePath: '/ws/a.ts',
      line: 10,
      character: 4,
      endLine: 10,
      endCharacter: 8,
    }
    const client = {
      definition: vi.fn(async () => [concrete]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/a.ts',
      10,
      4,
      undefined,
      async () => 'export function concrete() {}',
      500,
    )
    expect(result).toEqual([concrete])
    expect(client.definition).toHaveBeenCalledTimes(1)
  })

  it('tolerates language servers without declaration support', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-no-decl-'))
    const file = path.join(root, 'a.ts')
    writeFileSync(file, 'export const x = 1\n')
    const concrete: LspLocation = {
      filePath: file,
      line: 1,
      character: 14,
      endLine: 1,
      endCharacter: 15,
    }
    const client = {
      definition: vi.fn(async () => [concrete]),
      declaration: vi.fn(async () => {
        throw new Error('declaration unsupported')
      }),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(client, file, 1, 14, 'x', readFileLine, 500)
    expect(result).toEqual([concrete])
  })

  it('ignores node_modules and Go builtin locations before falling back to local scans', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-filter-stdlib-'))
    const file = path.join(root, 'main.go')
    writeFileSync(file, 'func New() {}\n')
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: path.join(root, 'node_modules', 'lib', 'index.go'),
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
        {
          filePath: '/usr/local/go/src/builtin/builtin.go',
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(client, file, 1, 6, 'New', readFileLine, 500)
    expect(result[0]?.filePath).toBe(file)
  })

  it('uses the cursor column when an import line omits the requested symbol name', async () => {
    const client = {
      definition: vi.fn(async () => []),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/index.ts',
      1,
      3,
      'keysOf',
      async () => "import './side-effect'\n",
      500,
    )
    expect(result).toEqual([])
  })

  it('uses the location column when a re-export line omits the symbol name', async () => {
    const stub: LspLocation = {
      filePath: '/ws/index.ts',
      line: 1,
      character: 5,
      endLine: 1,
      endCharacter: 6,
    }
    const client = {
      definition: vi.fn(async () => [stub]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/index.ts',
      1,
      5,
      'keysOf',
      async () => "export * from './missing.ts'",
      500,
    )
    expect(result).toEqual([stub])
  })
})

describe('areOnlyImportStubLocations', () => {
  it('returns false for an empty location list', async () => {
    expect(await areOnlyImportStubLocations([], async () => undefined)).toBe(false)
  })
})
