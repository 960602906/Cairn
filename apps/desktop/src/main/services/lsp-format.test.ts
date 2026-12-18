import { describe, expect, it } from 'vitest'
import {
  formatDiagnostics,
  formatEmptyLocations,
  formatRelative,
  formatSymbols,
} from './lsp-format.js'

describe('lsp-format', () => {
  it('formats relative paths and pending states', () => {
    expect(formatRelative('/ws', '/ws/src/a.ts')).toBe('src/a.ts')
    expect(formatDiagnostics('/ws', 'src/a.ts', [], 10, { pending: true })).toContain(
      'not ready yet',
    )
    expect(formatSymbols('/ws', [], 10, { pending: true })).toContain('not ready yet')
    expect(formatEmptyLocations(true)).toContain('indexing')
    expect(formatEmptyLocations(false)).toBe('No locations found.')
  })
})
