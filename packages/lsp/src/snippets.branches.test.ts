import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatLocationSnippet, formatLocationsWithSnippets } from './snippets.js'

describe('snippets branch coverage', () => {
  it('returns an empty string for an empty location list', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'snippet-empty-list-'))
    expect(
      await formatLocationsWithSnippets(dir, [], (root, fp) => path.relative(root, fp), 3),
    ).toBe('')
  })

  it('clips missing line slots when formatting a sparse line array', () => {
    const lines: string[] = ['first']
    lines[2] = 'third'
    const snippet = formatLocationSnippet(
      {
        filePath: '/ws/a.ts',
        line: 2,
        character: 1,
        endLine: 2,
        endCharacter: 2,
      },
      lines,
      { contextLines: 0, maxLineChars: 80 },
    )
    expect(snippet).toContain('>    2 |')
  })

  it('reuses cached empty line buffers for repeated unreadable files', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'snippet-cache-empty-'))
    const ghost = path.join(dir, 'missing.ts')
    const out = await formatLocationsWithSnippets(
      dir,
      [
        {
          filePath: ghost,
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
        {
          filePath: ghost,
          line: 2,
          character: 1,
          endLine: 2,
          endCharacter: 2,
        },
      ],
      (root, fp) => path.relative(root, fp),
      5,
    )
    expect(out).toContain('missing.ts:1:1')
    expect(out).toContain('missing.ts:2:1')
  })

  it('formats a readable file after warming the cache on a missing path', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'snippet-cache-mix-'))
    const real = path.join(dir, 'ok.ts')
    const ghost = path.join(dir, 'ghost.ts')
    writeFileSync(real, 'alpha\nbeta\n')
    const out = await formatLocationsWithSnippets(
      dir,
      [
        {
          filePath: ghost,
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
        {
          filePath: real,
          line: 2,
          character: 1,
          endLine: 2,
          endCharacter: 2,
        },
      ],
      (root, fp) => path.relative(root, fp),
      5,
    )
    expect(out).toContain('ghost.ts:1:1')
    expect(out).toContain('beta')
  })
})
