import { toFolderVirtualPath } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import { createLspTool } from './lsp-tool.js'

describe('lsp tool with secondary folders', () => {
  it('uses the folder itself as the LSP root without changing the main workspace', async () => {
    const query = vi.fn(async () => ({ available: true, text: 'ok' }))
    const tool = createLspTool({ query })
    const virtual = toFolderVirtualPath('/folder', 'a.ts')
    const ctx = {
      workspaceRoot: '/main',
      resolvePath: async (input: string) =>
        input === virtual
          ? {
              ok: true,
              path: {
                absolute: '/folder/a.ts',
                relative: virtual,
                root: '/folder',
                rootRelative: 'a.ts',
              },
            }
          : { ok: true, path: { absolute: '/main/a.ts', relative: 'a.ts' } },
      signal: { aborted: false },
      progress: () => undefined,
      maxOutputTokens: 1000,
    }
    await tool.execute!({ operation: 'hover', path: virtual }, ctx as never)
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: '/folder',
        filePath: 'a.ts',
      }),
    )
  })
})
