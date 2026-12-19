import { describe, expect, it } from 'vitest'
import type { ContentPart } from '@cairn/protocol'
import { expandPromptInput, type PromptExpansionDeps } from './renderer-gateway-prompt.js'

const deps = (patch: Partial<PromptExpansionDeps> = {}): PromptExpansionDeps =>
  ({
    commands: {} as never,
    skills: {},
    agents: {} as never,
    ...patch,
  }) as PromptExpansionDeps

describe('expandPromptInput: optional dependencies（M13-02）', () => {
  it('ignores skills when the catalog is unavailable', async () => {
    await expect(
      expandPromptInput('s1', { skills: [{ name: 'missing' }] }, [], deps()),
    ).resolves.toEqual({})
  })

  it('ignores commands without an expander or expansion context', async () => {
    await expect(
      expandPromptInput('s1', { commands: [{ name: 'review', args: 'a.ts' }] }, [], deps()),
    ).resolves.toEqual({})
    await expect(
      expandPromptInput(
        's1',
        { commands: [{ name: 'review', args: 'a.ts' }] },
        [],
        deps({ slashCommands: { expand: () => ({}) } }),
      ),
    ).resolves.toEqual({})
  })

  it('drops attachment context when extraction returns nothing', async () => {
    const file: ContentPart = {
      type: 'file',
      blobRef: 'blob-1',
      name: 'a.txt',
      mimeType: 'text/plain',
      size: 3,
    }
    await expect(
      expandPromptInput('s1', {}, [file], deps({ attachments: { expand: async () => undefined } })),
    ).resolves.toEqual({})
  })
})
