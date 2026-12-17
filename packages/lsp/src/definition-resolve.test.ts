import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LspClient, LspLocation } from './client.js'
import { readFileLine } from './snippets.js'
import {
  columnOfIdentifier,
  looksLikeImportOrReexportLine,
  resolveDefinitionLocations,
} from './definition-resolve.js'

describe('import heuristics', () => {
  it('skips re-export stubs when collecting destinations', async () => {
    const locations = [
      {
        filePath: '/ws/index.ts',
        line: 2,
        character: 1,
        endLine: 2,
        endCharacter: 2,
      },
      {
        filePath: '/ws/util.ts',
        line: 1,
        character: 1,
        endLine: 1,
        endCharacter: 2,
      },
    ]
    const client = {
      definition: vi.fn(async () => locations),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/index.ts',
      1,
      1,
      undefined,
      async (file, line) => {
        if (file.endsWith('index.ts') && line === 2) {
          return "export { x } from './util.ts'"
        }
        return 'export const x = 1'
      },
      1_000,
    )
    expect(result.some((loc) => loc.filePath.endsWith('util.ts'))).toBe(true)
  })
  it('detects import and re-export lines', () => {
    expect(looksLikeImportOrReexportLine("import { keysOf } from './utilities.ts'")).toBe(true)
    expect(looksLikeImportOrReexportLine("export { keysOf } from './utilities.ts'")).toBe(true)
    expect(looksLikeImportOrReexportLine('export function keysOf() {}')).toBe(false)
  })

  it('finds identifier columns', () => {
    expect(columnOfIdentifier("export { keysOf } from './utilities.ts'", 'keysOf')).toBe(10)
  })
})

describe('resolveDefinitionLocations', () => {
  it('dedupes identical locations from the language server', async () => {
    const loc: LspLocation = {
      filePath: '/ws/a.ts',
      line: 2,
      character: 4,
      endLine: 2,
      endCharacter: 5,
    }
    const client = {
      definition: vi.fn(async () => [loc, loc]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/a.ts',
      2,
      4,
      undefined,
      async () => 'const x = 1',
      1_000,
    )
    expect(result).toHaveLength(1)
  })

  it('returns empty when definition and declaration are both empty', async () => {
    const client = {
      definition: vi.fn(async () => []),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/a.ts',
      1,
      1,
      undefined,
      async () => undefined,
      1_000,
    )
    expect(result).toEqual([])
  })

  it('ignores declaration failures', async () => {
    const impl: LspLocation = {
      filePath: '/ws/a.ts',
      line: 2,
      character: 1,
      endLine: 2,
      endCharacter: 2,
    }
    const client = {
      definition: vi.fn(async () => [impl]),
      declaration: vi.fn(async () => {
        throw new Error('unsupported')
      }),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/a.ts',
      1,
      1,
      undefined,
      async () => undefined,
      1_000,
    )
    expect(result).toEqual([impl])
  })
  it('filters node_modules and Go builtin results', async () => {
    const impl: LspLocation = {
      filePath: '/ws/pkg/util.ts',
      line: 2,
      character: 4,
      endLine: 2,
      endCharacter: 8,
    }
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: '/ws/node_modules/lib/index.d.ts',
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
        impl,
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/main.go',
      1,
      1,
      undefined,
      async () => undefined,
      1_000,
    )
    expect(result).toEqual([impl])
  })

  it('uses definition first and does not short-circuit on typeDefinition alone', async () => {
    const impl: LspLocation = {
      filePath: '/ws/src/utilities.ts',
      line: 1,
      character: 17,
      endLine: 1,
      endCharacter: 23,
    }
    const client = {
      definition: vi.fn(async () => [impl]),
      typeDefinition: vi.fn(async () => [
        {
          filePath: '/usr/lib/go/src/builtin/builtin.go',
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient

    const result = await resolveDefinitionLocations(
      client,
      '/ws/version4.go',
      14,
      15,
      'NewRandom',
      async () => undefined,
      1_000,
    )
    expect(result).toEqual([impl])
    expect(client.typeDefinition).not.toHaveBeenCalled()
  })

  it('leaves combined import and concrete locations in the same response', async () => {
    const concrete: LspLocation = {
      filePath: '/ws/util.ts',
      line: 5,
      character: 1,
      endLine: 5,
      endCharacter: 2,
    }
    const stub: LspLocation = {
      filePath: '/ws/index.ts',
      line: 2,
      character: 1,
      endLine: 2,
      endCharacter: 2,
    }
    const client = {
      definition: vi.fn(async () => [stub, concrete]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      '/ws/index.ts',
      1,
      1,
      'keysOf',
      async (file, line) => {
        if (file.endsWith('index.ts') && line === 2) {
          return "export { keysOf } from './util.ts'"
        }
        return 'export const keysOf = 1'
      },
      1_000,
    )
    expect(result.some((loc) => loc.filePath.endsWith('util.ts'))).toBe(true)
  })

  it('short-circuits on import lines when definition leaves the stub immediately', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-import-now-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")
    const impl: LspLocation = {
      filePath: utilities,
      line: 1,
      character: 14,
      endLine: 1,
      endCharacter: 20,
    }
    const client = {
      definition: vi.fn(async () => [impl]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      'keysOf',
      readFileLine,
      1_000,
    )
    expect(result).toEqual([impl])
    expect(client.definition).toHaveBeenCalledTimes(1)
  })

  it('keeps the stub when the re-export target module is missing on disk', async () => {
    const index = '/ws/src/index.ts'
    const stub: LspLocation = {
      filePath: index,
      line: 1,
      character: 10,
      endLine: 1,
      endCharacter: 16,
    }
    const client = {
      definition: vi.fn(async () => [stub]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      'keysOf',
      async () => "export { keysOf } from './missing-module.ts'",
      1_000,
    )
    expect(result).toEqual([stub])
  })

  it('keeps stub results when import follow has no symbol name', async () => {
    const index = '/ws/src/index.ts'
    const stub: LspLocation = {
      filePath: index,
      line: 1,
      character: 10,
      endLine: 1,
      endCharacter: 16,
    }
    const client = {
      definition: vi.fn(async () => [stub]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      undefined,
      async () => "export { keysOf } from './utilities.ts'",
      1_000,
    )
    expect(result).toEqual([stub])
  })

  it('returns raw target results when filtering removes only stdlib noise', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-stdlib-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")
    const noisy: LspLocation = {
      filePath: '/usr/local/go/src/builtin/builtin.go',
      line: 1,
      character: 1,
      endLine: 1,
      endCharacter: 2,
    }
    const client = {
      definition: vi.fn(async (filePath: string) => {
        if (filePath.endsWith('index.ts')) {
          return [
            {
              filePath: index,
              line: 1,
              character: 10,
              endLine: 1,
              endCharacter: 16,
            },
          ]
        }
        return [noisy]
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
      1_000,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })

  it('returns the scanned export position when the target file has no LSP definition', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-scan-only-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "export { keysOf } from './utilities.ts'\n")
    const client = {
      definition: vi.fn(async (filePath: string) => {
        if (filePath.endsWith('index.ts')) {
          return [
            {
              filePath: index,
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
      1_000,
    )
    expect(result[0]).toMatchObject({ filePath: utilities, line: 1 })
  })

  it('follows re-export stubs via module scan when the server never leaves the stub', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-reexp-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "export { keysOf } from './utilities.ts'\n")

    const client = {
      definition: vi.fn(async (filePath: string) => {
        if (filePath.endsWith('index.ts')) {
          return [
            {
              filePath: index,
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
      1_000,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })

  it('uses target definitions when they only point at implementation files', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-target-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "export { keysOf } from './utilities.ts'\n")
    const impl: LspLocation = {
      filePath: utilities,
      line: 1,
      character: 17,
      endLine: 1,
      endCharacter: 20,
    }
    const client = {
      definition: vi
        .fn()
        .mockResolvedValueOnce([
          {
            filePath: index,
            line: 1,
            character: 10,
            endLine: 1,
            endCharacter: 16,
          },
        ])
        .mockResolvedValueOnce([impl]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      10,
      'keysOf',
      readFileLine,
      1_000,
    )
    expect(result).toEqual([impl])
  })

  it('follows one level through a re-export line', async () => {
    const inner: LspLocation = {
      filePath: '/ws/src/utilities.ts',
      line: 1,
      character: 17,
      endLine: 1,
      endCharacter: 23,
    }
    const client = {
      definition: vi
        .fn()
        .mockResolvedValueOnce([
          {
            filePath: '/ws/src/index.ts',
            line: 30,
            character: 9,
            endLine: 30,
            endCharacter: 15,
          },
        ])
        .mockResolvedValueOnce([inner]),
      typeDefinition: vi.fn(async () => []),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient

    const result = await resolveDefinitionLocations(
      client,
      '/ws/src/index.ts',
      5,
      10,
      'keysOf',
      async (file, line) => {
        if (file.endsWith('index.ts') && line === 30) {
          return "export { keysOf } from './utilities.ts'"
        }
        if (file.endsWith('utilities.ts') && line === 1) {
          return 'export const keysOf = () => {}'
        }
        return undefined
      },
      1_000,
    )
    expect(result).toEqual([inner])
  })

  it('follows a TypeScript import via source scan when the server stays on the stub', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-import-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")

    const inner: LspLocation = {
      filePath: utilities,
      line: 1,
      character: 17,
      endLine: 1,
      endCharacter: 23,
    }

    const client = {
      definition: vi.fn(async (filePath: string) => {
        if (filePath.endsWith('index.ts')) {
          return [
            {
              filePath: index,
              line: 1,
              character: 10,
              endLine: 1,
              endCharacter: 16,
            },
          ]
        }
        return [inner]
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
      1_000,
    )
    expect(result[0]?.filePath).toBe(utilities)
    expect(result[0]?.line).toBe(1)
  })

  it('resolves import origins without a symbol name via cursor word', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'def-cursor-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "import { keysOf } from './utilities.ts'\n")

    const inner: LspLocation = {
      filePath: utilities,
      line: 1,
      character: 14,
      endLine: 1,
      endCharacter: 20,
    }
    const client = {
      definition: vi.fn(async (filePath: string) =>
        filePath.endsWith('utilities.ts') ? [inner] : [],
      ),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient

    const result = await resolveDefinitionLocations(
      client,
      index,
      1,
      11,
      undefined,
      readFileLine,
      1_000,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })
})
