import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rgPath } from '@vscode/ripgrep'
import { afterEach, describe, expect, it } from 'vitest'
import { checkBundledSearch } from './smoke-search.js'

let dir: string | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

describe('checkBundledSearch', () => {
  it('searches a temporary workspace and returns the ripgrep version', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cairn-smoke-search-'))
    expect(await checkBundledSearch(rgPath, join(dir, 'ws'))).toMatch(/^ripgrep \d+/)
  })

  it('fails when ripgrep is missing', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cairn-smoke-search-'))
    await expect(checkBundledSearch(join(dir, 'rg'), join(dir, 'ws'))).rejects.toThrow()
  })

  it('fails when search output does not match the smoke needle', async () => {
    const { vi } = await import('vitest')
    const tools = await import('@cairn/tools')
    vi.spyOn(tools, 'createSearchTool').mockReturnValue({
      execute: async () => ({
        content: [{ type: 'text' as const, text: 'no matches here' }],
      }),
    } as never)
    dir = mkdtempSync(join(tmpdir(), 'cairn-smoke-search-'))
    await expect(checkBundledSearch(rgPath, join(dir, 'ws'))).rejects.toThrow(/unexpected result/)
    vi.restoreAllMocks()
  })

  it('ignores non-text content parts when validating search output', async () => {
    const { vi } = await import('vitest')
    const tools = await import('@cairn/tools')
    vi.spyOn(tools, 'createSearchTool').mockReturnValue({
      execute: async () => ({
        content: [
          { type: 'image' as const, data: 'ignored' },
          { type: 'text' as const, text: 'smoke.txt\n  2: smoke needle' },
        ],
      }),
    } as never)
    dir = mkdtempSync(join(tmpdir(), 'cairn-smoke-search-'))
    await expect(checkBundledSearch(rgPath, join(dir, 'ws'))).resolves.toMatch(/^ripgrep /)
    vi.restoreAllMocks()
  })
})
