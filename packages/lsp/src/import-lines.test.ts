import { describe, expect, it } from 'vitest'
import {
  columnOfIdentifier,
  importBindingNames,
  looksLikeImportOrReexportLine,
  resolveStubSymbolName,
  wordAtPosition,
} from './import-lines.js'

describe('import-lines', () => {
  it('covers re-export variants', () => {
    expect(looksLikeImportOrReexportLine("export type { T } from 'm'")).toBe(true)
    expect(looksLikeImportOrReexportLine("export * from 'm'")).toBe(true)
    expect(looksLikeImportOrReexportLine('export { a };')).toBe(true)
    expect(looksLikeImportOrReexportLine('export { a, b }')).toBe(true)
    expect(looksLikeImportOrReexportLine('const x = 1')).toBe(false)
    expect(looksLikeImportOrReexportLine('export * only')).toBe(false)
    expect(looksLikeImportOrReexportLine('export type { T } only')).toBe(false)
    expect(columnOfIdentifier('not found', 'nope')).toBeUndefined()
  })

  it('reads words at the cursor and import bindings', () => {
    expect(wordAtPosition('const names = keysOf(x)', 15)).toBe('keysOf')
    expect(importBindingNames("import { keysOf, bar as baz } from './m'")).toEqual([
      'keysOf',
      'baz',
    ])
    expect(
      resolveStubSymbolName(undefined, "import { keysOf } from './utilities.ts'", undefined),
    ).toBe('keysOf')
    expect(
      resolveStubSymbolName(undefined, "import { a, b } from './m'", undefined),
    ).toBeUndefined()
    expect(resolveStubSymbolName(undefined, "import { a, b } from './m'", 'keysOf')).toBe('keysOf')
    expect(wordAtPosition('x', 0)).toBeUndefined()
    expect(importBindingNames("import Foo from './m'")).toContain('Foo')
    expect(resolveStubSymbolName('explicit', "import { a } from './m'", 'cursor')).toBe('explicit')
    expect(columnOfIdentifier('export { keysOf } from "./utilities.ts"', 'keysOf')).toBe(10)
    expect(wordAtPosition('( )', 2)).toBeUndefined()
    expect(importBindingNames("import Default, { x } from './m'")).toEqual(
      expect.arrayContaining(['Default', 'x']),
    )
    expect(importBindingNames("import { a, , b } from './m'")).toEqual(['a', 'b'])
    expect(resolveStubSymbolName('   ', "import { solo } from './m'", undefined)).toBe('solo')
    expect(looksLikeImportOrReexportLine("import type { T } from 'm'")).toBe(true)
    expect(columnOfIdentifier('keysOf', 'keysOf')).toBe(1)
    expect(resolveStubSymbolName(undefined, "import { only } from './m'", 'fromCursor')).toBe(
      'fromCursor',
    )
    expect(importBindingNames("import type { T } from './m'")).toEqual(['T'])
  })
})
