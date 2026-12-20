import { describe, expect, it } from 'vitest'
import type { LspDiagnostic } from '@cairn/lsp'
import {
  formatDiagnostics,
  formatEmptyLocations,
  formatNotifyDiagnostics,
  formatRelative,
  formatSymbols,
} from './lsp-format.js'

const diag = (message: string, over: Partial<LspDiagnostic> = {}): LspDiagnostic => ({
  filePath: '/ws/src/a.ts',
  line: 1,
  character: 2,
  endLine: 1,
  endCharacter: 3,
  severity: 'error',
  ...over,
  message,
})

describe('lsp-format', () => {
  it('formats relative paths and pending states', () => {
    expect(formatRelative('/ws', '/ws/src/a.ts')).toBe('src/a.ts')
    expect(formatRelative('/ws', '/outside/a.ts')).toBe('/outside/a.ts')
    expect(formatDiagnostics('/ws', 'src/a.ts', [], 10, { pending: true })).toContain(
      'not ready yet',
    )
    expect(formatDiagnostics('/ws', 'src/a.ts', [], 10)).toBe('No diagnostics for src/a.ts.')
    expect(formatDiagnostics('/ws', 'src/a.ts', [diag('boom')], 10)).toBe('ERROR src/a.ts:1:2 boom')
    expect(
      formatDiagnostics('/ws', 'src/a.ts', [diag('boom', { source: 'ts' }), diag('second')], 1),
    ).toBe('ERROR src/a.ts:1:2 [ts] boom\n... (1 more omitted)')
    expect(formatSymbols('/ws', [], 10, { pending: true })).toContain('not ready yet')
    expect(formatEmptyLocations(true)).toContain('indexing')
    expect(formatEmptyLocations(false)).toBe('No locations found.')
  })

  it('formats incremental write summaries for every category', () => {
    expect(
      formatNotifyDiagnostics('/ws', 'src/a.ts', {
        introduced: [],
        resolvedCount: 0,
        preExistingCount: 0,
        related: [],
      }),
    ).toBeUndefined()
    const text = formatNotifyDiagnostics('/ws', 'src/a.ts', {
      introduced: [diag('new one', { source: 'ts' })],
      resolvedCount: 2,
      preExistingCount: 3,
      related: [
        diag('related b', { filePath: '/ws/src/b.ts', line: 4, character: 1, source: 'ts' }),
        diag('related c', { filePath: '/ws/src/c.ts' }),
      ],
    })
    expect(text).toContain('[LSP new errors] 1 new error(s) after editing src/a.ts:')
    expect(text).toContain('ERROR src/a.ts:1:2 [ts] new one')
    expect(text).toContain(
      '[LSP resolved] 2 error(s) from before this edit are no longer reported.',
    )
    expect(text).toContain('[LSP pre-existing] 3 existing error(s) remain unchanged by this edit.')
    expect(text).toContain('[LSP new errors in related files]')
    expect(text).toContain('ERROR src/b.ts:4:1 [ts] related b')
    expect(text).toContain('ERROR src/c.ts:1:2 related c')
  })

  it('omits details beyond the introduced and related limits', () => {
    const many = Array.from({ length: 12 }, (_, index) => diag(`error ${index}`))
    const text = formatNotifyDiagnostics('/ws', 'src/a.ts', {
      introduced: many,
      resolvedCount: 0,
      preExistingCount: 0,
      related: many.slice(0, 7).map((item) => ({ ...item, filePath: '/ws/src/b.ts' })),
    })
    expect(text).toContain('... (2 more omitted)')
    expect(text).toContain('... (2 more omitted)')
    expect(text?.match(/more omitted/g)).toHaveLength(2)
  })
})
