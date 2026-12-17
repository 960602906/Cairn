import { describe, expect, it, vi } from 'vitest'
import type { LspClient, LspLocation } from './client.js'
import {
  columnOfIdentifier,
  looksLikeImportOrReexportLine,
  resolveDefinitionLocations,
} from './definition-resolve.js'

describe('import heuristics', () => {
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
  it('prefers typeDefinition over import stub locations', async () => {
    const typeLoc: LspLocation = {
      filePath: '/ws/src/utilities.ts',
      line: 1,
      character: 17,
      endLine: 1,
      endCharacter: 23,
    }
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: '/ws/src/index.ts',
          line: 30,
          character: 9,
          endLine: 30,
          endCharacter: 15,
        },
      ]),
      typeDefinition: vi.fn(async () => [typeLoc]),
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
        return undefined
      },
      1_000,
    )
    expect(result).toEqual([typeLoc])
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
})
