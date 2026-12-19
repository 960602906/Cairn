import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '@cairn/core'
import { READ_MAIN_FILE_TOOL, createReadMainFileTool } from './read-main-file.js'

const ctx = {} as ToolContext

const textOf = (result: { content: readonly { type: string; text?: string }[] }) =>
  result.content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('')

describe('read_main_file 工具（ADR-0067 §6）', () => {
  it('reads a path through the injected reader and formats the content', async () => {
    const read = vi.fn(async () => ({ content: 'main content\n', size: 13, truncated: false }))
    const tool = createReadMainFileTool({ read })
    expect(tool.name).toBe(READ_MAIN_FILE_TOOL)
    expect(tool.category).toBe('read')
    const output = textOf(await tool.execute({ path: '  src/a.ts  ' }, ctx))
    expect(read).toHaveBeenCalledWith('src/a.ts')
    expect(output).toBe('Main workspace file: src/a.ts (13 bytes)\n\nmain content\n')
    expect(tool.description).toContain('conflict')
  })

  it('notes truncation and reads read-only paths without changing them', async () => {
    const tool = createReadMainFileTool({
      read: async () => ({ content: 'abcd', size: 100, truncated: true }),
    })
    const output = textOf(await tool.execute({ path: 'src/big.ts' }, ctx))
    expect(output).toContain('(100 bytes, truncated to 4 characters)')
    expect(output).toContain('abcd')
  })

  it('rejects a missing path before calling the reader', async () => {
    const read = vi.fn()
    const tool = createReadMainFileTool({ read })
    await expect(tool.execute({}, ctx)).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(tool.execute(null, ctx)).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(tool.execute({ path: '   ' }, ctx)).rejects.toMatchObject({
      code: 'tool.invalid_input',
    })
    expect(read).not.toHaveBeenCalled()
  })

  it('propagates reader failures', async () => {
    const failure = new Error('denied')
    const tool = createReadMainFileTool({
      read: async () => {
        throw failure
      },
    })
    await expect(tool.execute({ path: 'secret.txt' }, ctx)).rejects.toBe(failure)
  })
})
