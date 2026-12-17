import { describe, expect, it, vi } from 'vitest'
import type { LspClient } from './client.js'
import { looksLikeImportOnlyHover, resolveHoverText } from './hover-resolve.js'

describe('hover-resolve', () => {
  it('detects import-only hover markdown', () => {
    expect(looksLikeImportOnlyHover('```typescript\nimport keysOf\n```')).toBe(true)
    expect(looksLikeImportOnlyHover('export const keysOf = () => []')).toBe(false)
  })

  it('re-hovers at the resolved definition when the first hover is import-only', async () => {
    const utilities = '/ws/utilities.ts'
    const client = {
      hover: vi
        .fn()
        .mockResolvedValueOnce('import keysOf')
        .mockResolvedValueOnce('const keysOf: <T extends object>(object: T) => (keyof T)[]'),
      definition: vi.fn(async () => [
        {
          filePath: utilities,
          line: 1,
          character: 17,
          endLine: 1,
          endCharacter: 23,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      2,
      15,
      undefined,
      async (file, line) => {
        if (file.endsWith('index.ts') && line === 2) {
          return 'const names = keysOf({ id: 1 })'
        }
        if (file.endsWith('utilities.ts') && line === 1) {
          return 'export const keysOf = () => []'
        }
        return undefined
      },
      500,
    )
    expect(text).toContain('keyof')
    expect(client.hover).toHaveBeenCalledTimes(2)
  })

  it('returns undefined when the language server has no hover payload', async () => {
    const client = {
      hover: vi.fn(async () => undefined),
    } as unknown as LspClient
    await expect(
      resolveHoverText(client, '/ws/a.ts', 1, 1, undefined, async () => 'x', 100),
    ).resolves.toBeUndefined()
  })

  it('returns the first hover when it is already informative', async () => {
    const client = {
      hover: vi.fn(async () => 'export const keysOf = () => []'),
    } as unknown as LspClient
    const text = await resolveHoverText(client, '/ws/a.ts', 1, 1, undefined, async () => 'x', 100)
    expect(text).toContain('export const')
    expect(client.hover).toHaveBeenCalledTimes(1)
  })

  it('keeps the import hover when definition follow finds no target', async () => {
    const client = {
      hover: vi.fn(async () => 'import keysOf'),
      definition: vi.fn(async () => []),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      2,
      10,
      undefined,
      async () => 'keysOf()',
      100,
    )
    expect(text).toBe('import keysOf')
  })

  it('does not re-hover when the definition is the same position', async () => {
    const client = {
      hover: vi.fn(async () => 'import keysOf'),
      definition: vi.fn(async () => [
        { filePath: '/ws/a.ts', line: 2, character: 5, endLine: 2, endCharacter: 6 },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/a.ts',
      2,
      5,
      undefined,
      async () => 'import x',
      100,
    )
    expect(text).toBe('import keysOf')
    expect(client.hover).toHaveBeenCalledTimes(1)
  })

  it('falls back to the import hover when the target hover is still import-only', async () => {
    const utilities = '/ws/utilities.ts'
    const client = {
      hover: vi.fn().mockResolvedValueOnce('import keysOf').mockResolvedValueOnce('import keysOf'),
      definition: vi.fn(async () => [
        { filePath: utilities, line: 1, character: 1, endLine: 1, endCharacter: 2 },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      2,
      10,
      'keysOf',
      async () => 'keysOf()',
      100,
    )
    expect(text).toBe('import keysOf')
  })

  it('calls ensureSynced before re-hovering', async () => {
    const utilities = '/ws/utilities.ts'
    const client = {
      hover: vi.fn().mockResolvedValueOnce('import keysOf').mockResolvedValueOnce('const keysOf'),
      definition: vi.fn(async () => [
        { filePath: utilities, line: 1, character: 1, endLine: 1, endCharacter: 2 },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const synced: string[] = []
    await resolveHoverText(
      client,
      '/ws/index.ts',
      2,
      10,
      'keysOf',
      async () => 'keysOf()',
      100,
      async (fp) => {
        synced.push(fp)
      },
    )
    expect(synced).toEqual([utilities])
  })
})
