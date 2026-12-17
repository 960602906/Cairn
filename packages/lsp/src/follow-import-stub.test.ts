import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LspClient } from './client.js'
import { resolveDefinitionLocations } from './definition-resolve.js'
import { readFileLine } from './snippets.js'

describe('followImportStub internal paths', () => {
  it('returns the original location when the stub line is not an import', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stub-not-import-'))
    const file = path.join(root, 'a.ts')
    writeFileSync(file, 'export const x = 1\n')
    const client = {
      definition: vi.fn(async () => [
        {
          filePath: file,
          line: 1,
          character: 14,
          endLine: 1,
          endCharacter: 15,
        },
      ]),
      declaration: vi.fn(async () => []),
    } as unknown as LspClient
    const result = await resolveDefinitionLocations(client, file, 1, 14, 'x', readFileLine, 500)
    expect(result[0]?.line).toBe(1)
  })

  it('returns raw target LSP rows when import filtering removes every line', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stub-raw-target-'))
    const barrel = path.join(root, 'barrel.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(barrel, "export { keysOf } from './real.ts'\n")
    writeFileSync(index, "import { keysOf } from './barrel.ts'\n")
    const barrelStub = {
      filePath: barrel,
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
        if (fp.endsWith('barrel.ts')) return [barrelStub]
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
    expect(result[0]).toMatchObject({ filePath: barrel, line: 1, character: 10 })
  })

  it('uses inner definition on the import column when module resolution fails', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stub-inner-col-'))
    const utilities = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(utilities, 'export const keysOf = () => []\n')
    writeFileSync(index, "import { keysOf } from './missing.ts'\n")
    const client = {
      definition: vi.fn(async (fp: string, line: number) => {
        if (fp.endsWith('index.ts') && line === 1) {
          return [
            {
              filePath: utilities,
              line: 1,
              character: 17,
              endLine: 1,
              endCharacter: 23,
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
      12,
      'keysOf',
      readFileLine,
      500,
    )
    expect(result[0]?.filePath).toBe(utilities)
  })
})
