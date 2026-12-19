import { describe, expect, it, vi } from 'vitest'
import type { LspClient } from './client.js'
import { looksLikeImportOnlyHover, resolveHoverText } from './hover-resolve.js'

describe('hover-resolve branches', () => {
  it('uses the provided symbol name when following import-only hovers', async () => {
    const target = '/ws/util.ts'
    const client = {
      hover: vi
        .fn()
        .mockResolvedValueOnce('import keysOf')
        .mockResolvedValueOnce('function keysOf<T>(): T'),
      definition: vi.fn(async () => [
        { filePath: target, line: 1, character: 17, endLine: 1, endCharacter: 23 },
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
      500,
    )
    expect(text).toContain('function keysOf')
  })

  it('treats markdown fenced import snippets as import-only', () => {
    expect(looksLikeImportOnlyHover('```ts\nimport Foo from "./m"\n```')).toBe(true)
    expect(looksLikeImportOnlyHover('import Foo')).toBe(true)
    expect(looksLikeImportOnlyHover('export function Foo() {}')).toBe(false)
  })

  it('derives the symbol from the usage line when the hint is blank', async () => {
    const target = '/ws/util.ts'
    const client = {
      hover: vi
        .fn()
        .mockResolvedValueOnce('import keysOf')
        .mockResolvedValueOnce('function keysOf(): void'),
      definition: vi.fn(async () => [
        { filePath: target, line: 1, character: 17, endLine: 1, endCharacter: 23 },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      2,
      15,
      '   ',
      async () => 'const v = keysOf()',
      500,
    )
    expect(text).toContain('function keysOf')
  })

  it('returns the original hover when definitions resolve back to the cursor', async () => {
    const client = {
      hover: vi.fn().mockResolvedValue('import Foo'),
      definition: vi.fn(async () => [
        { filePath: '/ws/index.ts', line: 1, character: 9, endLine: 1, endCharacter: 12 },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      1,
      9,
      'Foo',
      async () => 'import { Foo } from "./m"',
      500,
    )
    expect(text).toBe('import Foo')
  })

  it('syncs the target file before re-hovering import-only results', async () => {
    const synced: string[] = []
    const client = {
      hover: vi.fn().mockResolvedValueOnce('import Foo').mockResolvedValueOnce('class Foo {}'),
      definition: vi.fn(async () => [
        { filePath: '/ws/impl.ts', line: 2, character: 7, endLine: 2, endCharacter: 10 },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      1,
      10,
      'Foo',
      async () => 'import { Foo } from "./impl"',
      500,
      async (target) => {
        synced.push(target)
      },
    )
    expect(synced).toEqual(['/ws/impl.ts'])
    expect(text).toContain('class Foo')
  })

  it('returns whitespace hover text without following import stubs', async () => {
    const client = {
      hover: vi.fn(async () => '   '),
    } as unknown as LspClient
    await expect(
      resolveHoverText(client, '/ws/a.ts', 1, 1, undefined, async () => undefined, 100),
    ).resolves.toBe('   ')
    expect(client.hover).toHaveBeenCalledTimes(1)
  })

  it('keeps import-only hover when the usage line cannot be read', async () => {
    const client = {
      hover: vi.fn().mockResolvedValue('import keysOf'),
      definition: vi.fn(async () => []),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const text = await resolveHoverText(
      client,
      '/ws/index.ts',
      2,
      10,
      undefined,
      async () => undefined,
      500,
    )
    expect(text).toBe('import keysOf')
  })

  it('detects fenced import hovers without a language tag', () => {
    expect(looksLikeImportOnlyHover('```\nimport Bar\n```')).toBe(true)
    expect(looksLikeImportOnlyHover('import X from "./m"')).toBe(true)
  })

  it('returns the original hover when follow-up hover is empty', async () => {
    const client = {
      hover: vi.fn().mockResolvedValueOnce('import keysOf').mockResolvedValueOnce(undefined),
      definition: vi.fn(async () => [
        { filePath: '/ws/util.ts', line: 1, character: 1, endLine: 1, endCharacter: 2 },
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
      500,
    )
    expect(text).toBe('import keysOf')
  })
})
