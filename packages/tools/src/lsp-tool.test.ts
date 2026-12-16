import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLspTool } from './lsp-tool.js'
import { toolContext } from './testing/fixture.js'
import { createEditFileTool } from './write-tools.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-lsp-tool-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('createLspTool', () => {
  it('registers as a read tool, normalizes path, and formats server results', async () => {
    const dir = tempDir()
    const query = vi.fn(async () => ({
      available: true,
      serverName: 'typescript-language-server',
      text: 'src/index.ts:10:5',
    }))
    const tool = createLspTool({ query })
    expect(tool.category).toBe('read')

    const ctx = toolContext(dir)
    const normalized = await tool.normalize!(
      { operation: 'definition', path: 'src/../src/app.ts', line: 3, character: 8 },
      ctx,
    )
    expect(normalized.input.path).toBe('src/app.ts')
    expect(normalized.targets?.paths).toEqual(['src/app.ts'])

    const output = await tool.execute(normalized.input, ctx)
    expect(query).toHaveBeenCalledWith({
      workspacePath: dir,
      operation: 'definition',
      filePath: 'src/app.ts',
      line: 3,
      character: 8,
    })
    expect(output.content[0]).toEqual({
      type: 'text',
      text: '[LSP:typescript-language-server] src/index.ts:10:5',
    })
  })

  it('surfaces unavailable fallback message cleanly without isError', async () => {
    const dir = tempDir()
    const tool = createLspTool({
      query: async () => ({
        available: false,
        text: 'No LSP server found for this file type; fall back to search/read_file.',
      }),
    })
    const ctx = toolContext(dir)
    const output = await tool.execute(
      { operation: 'hover', path: 'notes.md', line: 1, character: 1 },
      ctx,
    )
    expect(output.content[0]).toEqual({
      type: 'text',
      text: 'No LSP server found for this file type; fall back to search/read_file.',
    })
  })
})

describe('edit_file post-edit LSP diagnostics', () => {
  it('appends LSP error diagnostics when notifyFileChanged returns them', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'index.ts')
    writeFileSync(file, 'const x: number = 1\n')

    const ctx = toolContext(dir)
    const notifyFileChanged = vi.fn(
      async () => "ERROR index.ts:1:19 Type 'string' is not assignable to type 'number'.",
    )
    const edit = createEditFileTool()
    const output = await edit.execute(
      { path: 'index.ts', oldText: '1', newText: '"oops"' },
      { ...ctx, notifyFileChanged },
    )
    expect(notifyFileChanged).toHaveBeenCalledWith('index.ts', 'const x: number = "oops"\n')
    expect((output.content[0] as { text: string }).text).toContain('[LSP errors]')
    expect((output.content[0] as { text: string }).text).toContain(
      "Type 'string' is not assignable",
    )
  })
})
