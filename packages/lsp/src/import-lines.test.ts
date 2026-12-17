import { describe, expect, it } from 'vitest'
import { columnOfIdentifier, looksLikeImportOrReexportLine } from './import-lines.js'

describe('import-lines', () => {
  it('covers re-export variants', () => {
    expect(looksLikeImportOrReexportLine("export type { T } from 'm'")).toBe(true)
    expect(looksLikeImportOrReexportLine("export * from 'm'")).toBe(true)
    expect(looksLikeImportOrReexportLine('export { a };')).toBe(true)
    expect(looksLikeImportOrReexportLine('export { a, b }')).toBe(true)
    expect(looksLikeImportOrReexportLine('const x = 1')).toBe(false)
    expect(columnOfIdentifier('not found', 'nope')).toBeUndefined()
  })
})