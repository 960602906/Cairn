import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SlashCommandErrorCode,
  expandSlashCommandTemplate,
  parseSlashCommandMarkdown,
  scanSlashCommandRoot,
  slashCommandNameFromPath,
  splitSlashCommandArgs,
} from './slash-command-template.js'

const tempRoots: string[] = []
const tempRoot = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-slash-'))
  tempRoots.push(root)
  return root
}
afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('slashCommandNameFromPath', () => {
  it('maps root files and one subdirectory level to command names', () => {
    expect(slashCommandNameFromPath('review.md')).toBe('review')
    expect(slashCommandNameFromPath('team/review.md')).toBe('team:review')
    expect(slashCommandNameFromPath('docs/team/review.md')).toBe('docs:team:review')
  })

  it('rejects traversal, illegal characters and non-markdown files', () => {
    for (const value of [
      '../escape.md',
      'a/../escape.md',
      'a b.md',
      'bad:name.md',
      '.hidden.md',
      'review.txt',
      'review.md.bak',
      '',
      `a/${'x'.repeat(70)}.md`,
      '.md',
      'a/b/c/d/e.md',
      `${'a'.repeat(25)}/${'b'.repeat(25)}/${'c'.repeat(25)}/x.md`,
    ]) {
      expect(slashCommandNameFromPath(value), value).toBeUndefined()
    }
  })
})

describe('parseSlashCommandMarkdown', () => {
  it('parses optional frontmatter and keeps the template body', () => {
    const parsed = parseSlashCommandMarkdown(
      'review.md',
      `---\ndescription: Review the diff\nargumentHint: "[files]"\nmode: plan\n---\nCheck $ARGUMENTS for issues.\n`,
    )
    expect(parsed).toEqual({
      name: 'review',
      description: 'Review the diff',
      argumentHint: '[files]',
      mode: 'plan',
      body: 'Check $ARGUMENTS for issues.',
    })
  })

  it('falls back to the first body line or the name for a description', () => {
    expect(parseSlashCommandMarkdown('review.md', '# Review code\n\nBody').description).toBe(
      'Review code',
    )
    expect(parseSlashCommandMarkdown('review.md', '   ').description).toBe('review')
    expect(parseSlashCommandMarkdown('team/review.md', 'Body').name).toBe('team:review')
  })

  it('rejects malformed path, YAML and fields', () => {
    expect(() => parseSlashCommandMarkdown('../bad.md', 'body')).toThrowError(
      expect.objectContaining({ code: SlashCommandErrorCode.InvalidName }),
    )
    expect(() => parseSlashCommandMarkdown('a.md', '---\nfoo: [unclosed\n---\nbody')).toThrowError(
      expect.objectContaining({ code: SlashCommandErrorCode.InvalidFrontmatter }),
    )
    expect(() => parseSlashCommandMarkdown('a.md', '---\n- item\n---\nbody')).toThrowError(
      expect.objectContaining({ code: SlashCommandErrorCode.InvalidFrontmatter }),
    )
    expect(() => parseSlashCommandMarkdown('a.md', '---\ndescription: 42\n---\nbody')).toThrowError(
      expect.objectContaining({ code: SlashCommandErrorCode.InvalidFrontmatter }),
    )
    expect(() => parseSlashCommandMarkdown('a.md', '---\nmode: agent\n---\nbody')).toThrowError(
      expect.objectContaining({ code: SlashCommandErrorCode.InvalidFrontmatter }),
    )
    expect(() =>
      parseSlashCommandMarkdown('a.md', `---\ndescription: '${'x'.repeat(501)}'\n---\nbody`),
    ).toThrowError(expect.objectContaining({ code: SlashCommandErrorCode.InvalidFrontmatter }))
  })
})

describe('splitSlashCommandArgs', () => {
  it('splits quoted arguments and keeps escaped characters', () => {
    expect(splitSlashCommandArgs(`a "b c" 'd e' f\\ g ""`)).toEqual(['a', 'b c', 'd e', 'f g', ''])
    expect(splitSlashCommandArgs('')).toEqual([])
    expect(splitSlashCommandArgs('  ')).toEqual([])
  })

  it('turns double-quoted backslash escapes into literal characters', () => {
    expect(splitSlashCommandArgs('"a\\"b" c')).toEqual(['a"b', 'c'])
  })
})

describe('expandSlashCommandTemplate', () => {
  it('replaces $ARGUMENTS and positional placeholders in a single pass', () => {
    const template = 'Review $1 and $2.\nContext: $ARGUMENTS'
    expect(expandSlashCommandTemplate(template, 'first "second $1"')).toBe(
      'Review first and second $1.\nContext: first "second $1"',
    )
    expect(expandSlashCommandTemplate('Fix $3 or $ARGUMENTS', 'one')).toBe('Fix  or one')
  })

  it('replaces missing placeholders with empty strings and appends args without placeholders', () => {
    expect(expandSlashCommandTemplate('Run $1 now', '')).toBe('Run  now')
    expect(expandSlashCommandTemplate('Review the diff', 'with tests')).toBe(
      'Review the diff\n\nwith tests',
    )
    expect(expandSlashCommandTemplate('  Review the diff  ', '')).toBe('Review the diff')
    expect(expandSlashCommandTemplate('   ', 'only args')).toBe('only args')
    expect(expandSlashCommandTemplate('$ARGUMENTS $ARGUMENTS', 'x')).toBe('x x')
  })
})

describe('scanSlashCommandRoot', () => {
  it('reads valid templates, derives nested names and skips invalid files', () => {
    const root = tempRoot()
    fs.mkdirSync(path.join(root, 'team'))
    fs.writeFileSync(path.join(root, 'review.md'), 'Review $ARGUMENTS\n')
    fs.writeFileSync(path.join(root, 'team', 'api.md'), '---\nmode: plan\n---\nCheck $1\n')
    fs.writeFileSync(path.join(root, 'notes.txt'), 'ignored')
    fs.writeFileSync(path.join(root, '.hidden.md'), 'ignored')
    fs.writeFileSync(path.join(root, 'bad name.md'), 'ignored')
    fs.writeFileSync(path.join(root, 'broken.md'), '---\nmode: wrong\n---\nignored')

    const found = scanSlashCommandRoot(root)
    expect(found.map((item) => item.name).sort()).toEqual(['review', 'team:api'])
    expect(found.find((item) => item.name === 'team:api')?.mode).toBe('plan')
  })

  it('skips hidden directories, non-directory roots and missing roots', () => {
    const root = tempRoot()
    fs.mkdirSync(path.join(root, '.hidden'))
    fs.writeFileSync(path.join(root, '.hidden', 'inside.md'), 'skip')
    fs.writeFileSync(path.join(root, 'review.md'), 'Keep')
    expect(scanSlashCommandRoot(root).map((item) => item.name)).toEqual(['review'])
    expect(scanSlashCommandRoot(path.join(root, 'missing'))).toEqual([])
    expect(scanSlashCommandRoot(path.join(root, 'review.md'))).toEqual([])
  })

  it('skips oversized files', () => {
    const root = tempRoot()
    fs.writeFileSync(path.join(root, 'huge.md'), 'x'.repeat(64 * 1024 + 1))
    expect(scanSlashCommandRoot(root)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('skips symlinks pointing outside the root', () => {
    const root = tempRoot()
    const outside = tempRoot()
    fs.writeFileSync(path.join(outside, 'secret.md'), 'Do not read')
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(root, 'linked.md'))
    fs.mkdirSync(path.join(root, 'dir'))
    fs.symlinkSync(outside, path.join(root, 'dir', 'linked'))
    expect(scanSlashCommandRoot(root)).toEqual([])
  })
})
