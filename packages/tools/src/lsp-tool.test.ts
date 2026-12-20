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
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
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

  it('rejects invalid paths and forwards optional query fields', async () => {
    const dir = tempDir()
    const query = vi
      .fn()
      .mockResolvedValueOnce({ available: true, text: 'ok' })
      .mockResolvedValueOnce({ available: true, text: 'ok' })
    const tool = createLspTool({ query })
    const ctx = toolContext(dir)

    await expect(
      tool.execute({ operation: 'hover', path: '../outside.ts', line: 1, character: 1 }, ctx),
    ).rejects.toThrow(/Invalid workspace path/)
    expect(query).not.toHaveBeenCalled()

    await tool.execute({ operation: 'hover', path: 'src/a.ts' }, ctx)
    expect(query).toHaveBeenLastCalledWith({
      workspacePath: dir,
      operation: 'hover',
      filePath: 'src/a.ts',
    })

    await tool.execute(
      {
        operation: 'symbols',
        path: 'src/a.ts',
        line: 2,
        character: 3,
        query: 'Foo',
        limit: 5,
        symbol: 'Bar',
        language: 'rust',
      },
      ctx,
    )
    expect(query).toHaveBeenLastCalledWith({
      workspacePath: dir,
      operation: 'symbols',
      filePath: 'src/a.ts',
      line: 2,
      character: 3,
      query: 'Foo',
      limit: 5,
      symbol: 'Bar',
      language: 'rust',
    })
  })

  it('turns LSP query errors into tool errors with or without a server name', async () => {
    const dir = tempDir()
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        available: true,
        serverName: 'mock-ts',
        text: 'boom',
        isError: true,
      })
      .mockResolvedValueOnce({ available: true, text: 'plain boom', isError: true })
    const tool = createLspTool({ query })
    const ctx = toolContext(dir)

    await expect(tool.execute({ operation: 'hover', path: 'src/a.ts' }, ctx)).rejects.toThrow(
      '[LSP:mock-ts] boom',
    )
    await expect(tool.execute({ operation: 'hover', path: 'src/a.ts' }, ctx)).rejects.toThrow(
      'plain boom',
    )
  })
})

describe('write tools post-write LSP notifications', () => {
  it('ignores missing or failing diagnostics and still records the change', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'index.ts')
    writeFileSync(file, 'const x: number = 1\n')
    const ctx = toolContext(dir)
    const recordChange = vi.fn(async () => {})
    const edit = createEditFileTool()

    const withoutDiagnostics = await edit.execute(
      { path: 'index.ts', oldText: '1', newText: '2' },
      { ...ctx, recordChange, notifyFileChanged: async () => undefined },
    )
    expect((withoutDiagnostics.content[0] as { text: string }).text).not.toContain('[LSP errors]')
    expect(recordChange).toHaveBeenCalledTimes(1)

    const withFailure = await edit.execute(
      { path: 'index.ts', oldText: '2', newText: '3' },
      {
        ...ctx,
        recordChange,
        notifyFileChanged: async () => {
          throw new Error('lsp unavailable')
        },
      },
    )
    expect((withFailure.content[0] as { text: string }).text).not.toContain('[LSP errors]')
    expect(recordChange).toHaveBeenCalledTimes(2)
  })

  it('keeps LSP diagnostics when recording the change fails', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'index.ts')
    writeFileSync(file, 'const x: number = 1\n')
    const ctx = toolContext(dir)
    const output = await createEditFileTool().execute(
      { path: 'index.ts', oldText: '1', newText: '"oops"' },
      {
        ...ctx,
        recordChange: async () => {
          throw new Error('disk full')
        },
        notifyFileChanged: async () => 'ERROR index.ts:1:19 Type mismatch.',
      },
    )
    const text = (output.content[0] as { text: string }).text
    expect(text).toContain('could not be recorded')
    expect(text).toContain('[LSP errors]')
    expect(text).toContain('Type mismatch.')
  })
})

describe('edit_file post-edit LSP diagnostics', () => {
  it('keeps the incremental [LSP new errors] prefix without double wrapping', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'index.ts')
    writeFileSync(file, 'const x: number = 1\n')

    const edit = createEditFileTool()
    const output = await edit.execute(
      { path: 'index.ts', oldText: '1', newText: '"oops"' },
      {
        ...toolContext(dir),
        notifyFileChanged: async () =>
          '[LSP new errors] 1 new error(s) after editing index.ts:\nERROR index.ts:1:19 Type mismatch.',
      },
    )
    const text = (output.content[0] as { type: 'text'; text: string }).text
    expect(text).toContain('[LSP new errors]')
    expect(text).not.toContain('[LSP errors]')
  })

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
