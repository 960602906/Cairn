import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clipLine,
  formatLocationBlock,
  formatLocationsWithSnippets,
  formatLocationSnippet,
  readFileLine,
} from './snippets.js'

describe('snippets', () => {
  it('clips long lines and formats context', async () => {
    const long = 'x'.repeat(200)
    expect(clipLine('short', 20)).toBe('short')
    expect(clipLine(long, 20).endsWith('…')).toBe(true)
    await expect(readFileLine(path.join(tmpdir(), 'missing-file'), 1)).resolves.toBeUndefined()
    const emptyContext = formatLocationSnippet(
      {
        filePath: '/ws/a.ts',
        line: 1,
        character: 1,
        endLine: 1,
        endCharacter: 2,
      },
      ['only'],
      { contextLines: 0, maxLineChars: 80 },
    )
    expect(emptyContext).toContain('>    1 | only')

    const snippet = formatLocationSnippet(
      {
        filePath: '/ws/a.ts',
        line: 2,
        character: 5,
        endLine: 2,
        endCharacter: 6,
      },
      ['first', 'second line', 'third'],
      { contextLines: 1, maxLineChars: 80 },
    )
    expect(snippet).toContain('>    2 | second line')
    expect(snippet).toContain('    1 | first')
  })

  it('formats location blocks from disk', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lsp-snippet-'))
    const file = path.join(dir, 'a.ts')
    writeFileSync(file, 'one\ntwo\nthree\n')
    const block = await formatLocationBlock(
      dir,
      {
        filePath: file,
        line: 2,
        character: 1,
        endLine: 2,
        endCharacter: 2,
      },
      (root, fp) => path.relative(root, fp),
    )
    expect(block).toContain('a.ts:2:1')
    expect(block).toContain('two')

    const multi = await formatLocationsWithSnippets(
      dir,
      [
        {
          filePath: file,
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
      ],
      (root, fp) => path.relative(root, fp),
      10,
    )
    expect(multi).toContain('a.ts:1:1')
    expect(multi).toContain('one')

    const unreadableBatch = await formatLocationsWithSnippets(
      dir,
      [
        {
          filePath: path.join(dir, 'ghost.ts'),
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
      ],
      (root, fp) => path.relative(root, fp),
      5,
    )
    expect(unreadableBatch).toBe('ghost.ts:1:1')

    const ghost = path.join(dir, 'ghost.ts')
    const doubleGhost = await formatLocationsWithSnippets(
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
    expect(doubleGhost).toContain('ghost.ts:2:1')

    const missing = await formatLocationBlock(
      dir,
      {
        filePath: path.join(dir, 'missing.ts'),
        line: 1,
        character: 1,
        endLine: 1,
        endCharacter: 2,
      },
      (root, fp) => path.relative(root, fp),
    )
    expect(missing).toBe('missing.ts:1:1')

    const truncated = await formatLocationsWithSnippets(
      dir,
      [
        {
          filePath: file,
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
        {
          filePath: file,
          line: 2,
          character: 1,
          endLine: 2,
          endCharacter: 2,
        },
      ],
      (root, fp) => path.relative(root, fp),
      1,
    )
    expect(truncated).toContain('more omitted')

    expect(
      await formatLocationsWithSnippets(dir, [], (root, fp) => path.relative(root, fp), 5),
    ).toBe('')

    const cached = await formatLocationsWithSnippets(
      dir,
      [
        {
          filePath: file,
          line: 1,
          character: 1,
          endLine: 1,
          endCharacter: 2,
        },
        {
          filePath: file,
          line: 2,
          character: 1,
          endLine: 2,
          endCharacter: 2,
        },
      ],
      (root, fp) => path.relative(root, fp),
      5,
    )
    expect(cached).toContain('a.ts:1:1')
    expect(cached).toContain('a.ts:2:1')
  })
})
