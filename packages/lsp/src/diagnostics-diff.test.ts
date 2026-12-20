import { describe, expect, it } from 'vitest'
import type { LspDiagnostic } from './client.js'
import {
  diagnosticFingerprint,
  diffErrorDiagnostics,
  diffRelatedDiagnostics,
} from './diagnostics-diff.js'

const diag = (over: Partial<LspDiagnostic> & { message: string }): LspDiagnostic => ({
  filePath: '/ws/a.ts',
  line: 1,
  character: 1,
  endLine: 1,
  endCharacter: 2,
  severity: 'error',
  ...over,
})

describe('diagnostics-diff（M13-06）', () => {
  it('builds location-independent fingerprints', () => {
    const a = diag({ message: 'Type mismatch', source: 'ts', line: 1, character: 2 })
    const b = diag({ message: 'Type mismatch', source: 'ts', line: 99, character: 8 })
    expect(diagnosticFingerprint(a)).toBe(diagnosticFingerprint(b))
    expect(diagnosticFingerprint(a)).not.toBe(
      diagnosticFingerprint(diag({ message: 'Type mismatch', source: 'eslint' })),
    )
    expect(diagnosticFingerprint(a)).not.toBe(
      diagnosticFingerprint(diag({ message: 'Type mismatch', source: 'ts', severity: 'warning' })),
    )
  })

  it('classifies introduced, resolved and pre-existing errors by multiset counts', () => {
    const same = diag({ message: 'Same error' })
    const another = diag({ message: 'Another error', line: 10 })
    const diff = diffErrorDiagnostics([same, another], [same, same, diag({ message: 'New error' })])
    expect(diff.introduced.map((item) => item.message)).toEqual(['Same error', 'New error'])
    expect(diff.resolvedCount).toBe(1)
    expect(diff.preExistingCount).toBe(1)
  })

  it('treats line shifts as pre-existing and ignores warnings and hints', () => {
    const before = [
      diag({ message: 'Top error', line: 3, character: 1 }),
      diag({ message: 'Note', severity: 'warning' }),
    ]
    const after = [
      diag({ message: 'Top error', line: 13, character: 7 }),
      diag({ message: 'Note', severity: 'warning' }),
      diag({ message: 'Hint', severity: 'hint' }),
    ]
    const diff = diffErrorDiagnostics(before, after)
    expect(diff.introduced).toEqual([])
    expect(diff.resolvedCount).toBe(0)
    expect(diff.preExistingCount).toBe(1)
  })

  it('reports resolutions and ignores non-error removals', () => {
    const diff = diffErrorDiagnostics(
      [diag({ message: 'Gone' }), diag({ message: 'Warn', severity: 'warning' })],
      [],
    )
    expect(diff.introduced).toEqual([])
    expect(diff.resolvedCount).toBe(1)
    expect(diff.preExistingCount).toBe(0)
  })

  it('collects newly introduced errors from related files up to the limit', () => {
    const before = new Map<string, readonly LspDiagnostic[]>([
      ['/ws/a.ts', [diag({ message: 'A existing' })]],
      ['/ws/b.ts', [diag({ message: 'B existing', filePath: '/ws/b.ts' })]],
    ])
    const after = new Map<string, readonly LspDiagnostic[]>([
      ['/ws/a.ts', [diag({ message: 'A existing' }), diag({ message: 'A introduced' })]],
      [
        '/ws/b.ts',
        [
          diag({ message: 'B existing', filePath: '/ws/b.ts' }),
          diag({ message: 'B new 1', filePath: '/ws/b.ts' }),
          diag({ message: 'B new 2', filePath: '/ws/b.ts' }),
        ],
      ],
      ['/ws/new.ts', [diag({ message: 'New file', filePath: '/ws/new.ts' })]],
    ])
    expect(diffRelatedDiagnostics(before, after, '/ws/a.ts', 2).map((d) => d.message)).toEqual([
      'B new 1',
      'B new 2',
    ])
    expect(diffRelatedDiagnostics(before, after, '/ws/a.ts').map((d) => d.message)).toEqual([
      'B new 1',
      'B new 2',
      'New file',
    ])
  })
})
