import { describe, expect, it } from 'vitest'
import {
  assembleScopedRules,
  formatInlineScopedRulesNotice,
  matchScopedRule,
  normalizeRulePath,
  parseRuleFrontmatter,
  type ScopedRuleEntry,
} from './scoped-rules.js'

function makeEntry(overrides: Partial<ScopedRuleEntry> = {}): ScopedRuleEntry {
  return {
    relPath: '.cairn/rules/ui.md',
    kind: 'path',
    origin: 'cairn',
    sha256: 'abc',
    body: 'Use semantic tokens.',
    bytes: 20,
    truncated: false,
    ...overrides,
  }
}

describe('scoped-rules', () => {
  describe('parseRuleFrontmatter', () => {
    it('returns plain body when no frontmatter is present and strips BOM/CRLF', () => {
      const parsed = parseRuleFrontmatter('\uFEFF# Rule\r\nKeep it clean.\r\n')
      expect(parsed).toEqual({ body: '# Rule\nKeep it clean.' })
    })

    it('parses block paths, description, and alwaysApply', () => {
      const raw = [
        '---',
        '# comment',
        'description: "Renderer rules"',
        'alwaysApply: false',
        'paths:',
        '  - "apps/desktop/src/renderer/**"',
        "  - '**/*.tsx'",
        '---',
        'Follow WCAG AA contrast.',
      ].join('\n')
      expect(parseRuleFrontmatter(raw)).toEqual({
        description: 'Renderer rules',
        alwaysApply: false,
        paths: ['apps/desktop/src/renderer/**', '**/*.tsx'],
        body: 'Follow WCAG AA contrast.',
      })
    })

    it('parses inline array and comma-separated globs and alwaysApply true', () => {
      const inline = parseRuleFrontmatter(
        '---\npaths: ["src/**", "!src/gen/**"]\nalwaysApply: true\n---\nBody 1',
      )
      expect(inline).toEqual({
        paths: ['src/**', '!src/gen/**'],
        alwaysApply: true,
        body: 'Body 1',
      })

      const comma = parseRuleFrontmatter('---\nglobs: a/*.ts, b/*.ts\n---\nBody 2')
      expect(comma).toEqual({
        paths: ['a/*.ts', 'b/*.ts'],
        body: 'Body 2',
      })

      const emptyList = parseRuleFrontmatter('---\npaths: []\n---\nBody 3')
      expect(emptyList).toEqual({ body: 'Body 3' })
    })

    it('degrades gracefully with warnings on unclosed or malformed frontmatter', () => {
      const unclosed = parseRuleFrontmatter('---\npaths: ["src/**"]\nNo closing fence')
      expect(unclosed.warning).toBe('unclosed_frontmatter')
      expect(unclosed.body).toContain('No closing fence')

      const malformed = parseRuleFrontmatter(
        '---\nnot-a-kv-line\nalwaysApply: maybe\n---\nSafe body',
      )
      expect(malformed.warning).toBe('malformed_frontmatter')
      expect(malformed.body).toBe('Safe body')

      const badBool = parseRuleFrontmatter('---\nalwaysApply: yes\n---\nBody')
      expect(badBool.warning).toBe('invalid_always_apply')
    })
  })

  describe('normalizeRulePath & matchScopedRule', () => {
    it('normalizes slashes and leading dots', () => {
      expect(normalizeRulePath('./apps\\desktop\\src/App.tsx')).toBe('apps/desktop/src/App.tsx')
      expect(normalizeRulePath('/packages/core/index.ts')).toBe('packages/core/index.ts')
    })

    it('matches positive globs, negation exclusions, and case sensitivity', () => {
      expect(matchScopedRule('', ['**'])).toBe(false)
      expect(matchScopedRule('src/a.ts', [])).toBe(false)
      expect(matchScopedRule('src/a.ts', ['  ', 'src/**'])).toBe(true)
      expect(matchScopedRule('src/gen/a.ts', ['src/**', '!src/gen/**'])).toBe(false)
      expect(matchScopedRule('src/gen/keep.ts', ['src/**', '!src/gen/**', 'src/gen/keep.ts'])).toBe(
        true,
      )
      expect(matchScopedRule('SRC/App.TSX', ['src/**/*.tsx'], false)).toBe(false)
      expect(matchScopedRule('SRC/App.TSX', ['src/**/*.tsx'], true)).toBe(true)
    })
  })

  describe('assembleScopedRules & formatInlineScopedRulesNotice', () => {
    it('orders directory (shallow to deep, override after agents-md), then path (cairn before claude), then always', () => {
      const assembled = assembleScopedRules([
        makeEntry({
          relPath: '.claude/rules/a.md',
          kind: 'path',
          origin: 'claude',
          body: 'claude-a',
        }),
        makeEntry({ relPath: '.cairn/rules/b.md', kind: 'path', origin: 'cairn', body: 'cairn-b' }),
        makeEntry({
          relPath: '.cairn/rules/always.md',
          kind: 'always',
          origin: 'cairn',
          body: 'always-rule',
        }),
        makeEntry({
          relPath: 'packages/core/AGENTS.override.md',
          kind: 'directory',
          origin: 'agents-override',
          body: 'dir-override',
        }),
        makeEntry({
          relPath: 'packages/core/AGENTS.md',
          kind: 'directory',
          origin: 'agents-md',
          body: 'dir-deep',
        }),
        makeEntry({
          relPath: 'packages/AGENTS.md',
          kind: 'directory',
          origin: 'agents-md',
          body: 'dir-shallow',
        }),
        // duplicate path & blank body should be ignored
        makeEntry({
          relPath: './packages/AGENTS.md',
          kind: 'directory',
          origin: 'agents-md',
          body: 'dup',
        }),
        makeEntry({ relPath: '.cairn/rules/empty.md', kind: 'path', origin: 'cairn', body: '   ' }),
      ])

      expect(assembled.included.map((e) => e.relPath)).toEqual([
        'packages/AGENTS.md',
        'packages/core/AGENTS.md',
        'packages/core/AGENTS.override.md',
        '.cairn/rules/b.md',
        '.claude/rules/a.md',
        '.cairn/rules/always.md',
      ])
      expect(assembled.droppedCount).toBe(0)
      expect(assembled.truncated).toBe(false)
      expect(assembled.text).toContain('## packages/AGENTS.md\ndir-shallow')
    })

    it('enforces maxFiles and maxTotalBytes with UTF-8 multi-byte byte accounting', () => {
      const entries = [
        makeEntry({ relPath: '.cairn/rules/1.md', body: '中文规则🚀' }),
        makeEntry({ relPath: '.cairn/rules/2.md', body: 'x'.repeat(200) }),
        makeEntry({ relPath: '.cairn/rules/3.md', body: 'y'.repeat(10) }),
      ]
      const byBytes = assembleScopedRules(entries, { maxTotalBytes: 80 })
      expect(byBytes.included.map((e) => e.relPath)).toEqual([
        '.cairn/rules/1.md',
        '.cairn/rules/3.md',
      ])
      expect(byBytes.droppedCount).toBe(1)
      expect(byBytes.truncated).toBe(true)
      expect(byBytes.text).toContain('1 additional scoped rule file(s) omitted')

      const byFiles = assembleScopedRules(entries, { maxFiles: 1 })
      expect(byFiles.included).toHaveLength(1)
      expect(byFiles.droppedCount).toBe(2)

      const empty = assembleScopedRules(entries, { maxTotalBytes: 5 })
      expect(empty.text).toBeUndefined()
      expect(empty.included).toEqual([])
      expect(empty.truncated).toBe(true)
    })

    it('formats inline applicable rules notice wrapped in XML boundary tags', () => {
      expect(formatInlineScopedRulesNotice([])).toBeUndefined()
      const notice = formatInlineScopedRulesNotice([
        makeEntry({
          relPath: 'packages/core/AGENTS.md',
          kind: 'directory',
          origin: 'agents-md',
          body: 'Stay pure.',
        }),
      ])
      expect(notice).toContain('<cairn-applicable-rules files="packages/core/AGENTS.md">')
      expect(notice).toContain('not file contents')
      expect(notice).toContain('Stay pure.')
      expect(notice).toContain('</cairn-applicable-rules>')
    })
  })
})
