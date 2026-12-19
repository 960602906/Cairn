import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, type ToolContext } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { mainFileReason, registerMainFileTool } from './host-main-file-tools.js'

const ctx = {} as ToolContext

describe('mainFileReason', () => {
  it('maps main-file error codes to readable reasons', () => {
    expect(mainFileReason('main_file.outside_workspace')).toContain('outside the project')
    expect(mainFileReason('main_file.not_found')).toContain('does not exist')
    expect(mainFileReason('main_file.is_directory')).toContain('directory')
    expect(mainFileReason('main_file.binary')).toContain('binary')
    expect(mainFileReason('main_file.not_conflict')).toContain('not a conflicted file')
    expect(mainFileReason('run.unsupported')).toContain('does not support')
    expect(mainFileReason('weird.code')).toBe('weird.code')
  })
})

describe('registerMainFileTool', () => {
  it('registers read_main_file and forwards host.mainFile.read', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => ({
      content: 'main version\n',
      size: 13,
      truncated: false,
    }))
    registerMainFileTool(registry, { request } as never)
    const tool = registry.get('read_main_file')!
    expect(tool).toBeDefined()
    const output = await tool.execute({ path: 'src/a.ts' }, ctx)
    expect(request).toHaveBeenCalledWith('host.mainFile.read', { path: 'src/a.ts' })
    expect(
      output.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    ).toContain('main version')
  })

  it('turns main-process rejections into readable tool errors', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => {
      throw new RpcError('main_file.not_found', { path: 'src/a.ts' })
    })
    registerMainFileTool(registry, { request } as never)
    const tool = registry.get('read_main_file')!
    await expect(tool.execute({ path: 'src/a.ts' }, ctx)).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: expect.stringContaining('does not exist in the main workspace'),
      params: { path: 'src/a.ts', code: 'main_file.not_found' },
    })
  })

  it('propagates unexpected failures', async () => {
    const registry = createToolRegistry()
    const failure = new Error('socket closed')
    registerMainFileTool(registry, {
      request: async () => {
        throw failure
      },
    } as never)
    await expect(registry.get('read_main_file')!.execute({ path: 'a.ts' }, ctx)).rejects.toBe(
      failure,
    )
  })
})
