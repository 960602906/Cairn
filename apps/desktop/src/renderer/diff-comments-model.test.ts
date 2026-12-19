import { describe, expect, it } from 'vitest'
import {
  codeLangFromPath,
  DIFF_COMMENT_MAX_BODY_CHARS,
  DIFF_COMMENT_MAX_PROMPT_COMMENTS,
  DIFF_COMMENT_MAX_PROMPT_SNIPPET_TOTAL_CHARS,
  DIFF_COMMENT_MAX_SNIPPET_CHARS,
  DIFF_COMMENT_MAX_SNIPPET_LINES,
  extractSnippet,
  fenceForSnippet,
  formatDiffCommentsPrompt,
  isCommentAnchored,
  normalizeLineRange,
  rowSideAndLine,
  type DiffInlineComment,
} from './diff-comments-model.js'
import type { DiffRow } from './diff-model.js'

function makeComment(overrides: Partial<DiffInlineComment> = {}): DiffInlineComment {
  return {
    id: 'c1',
    sessionId: 's1',
    path: 'src/a.ts',
    source: 'session-change',
    side: 'new',
    startLine: 10,
    endLine: 10,
    codeSnippet: 'const x = 1',
    body: '请加上类型标注',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

describe('diff-comments-model', () => {
  describe('normalizeLineRange', () => {
    it('sorts valid positive integers and rejects invalid inputs', () => {
      expect(normalizeLineRange(5, 5)).toEqual({ startLine: 5, endLine: 5 })
      expect(normalizeLineRange(12, 4)).toEqual({ startLine: 4, endLine: 12 })
      expect(normalizeLineRange(0, 3)).toBeUndefined()
      expect(normalizeLineRange(-1, 2)).toBeUndefined()
      expect(normalizeLineRange(1.5, 2)).toBeUndefined()
      expect(normalizeLineRange(Number.NaN, 2)).toBeUndefined()
      expect(normalizeLineRange(1, Number.POSITIVE_INFINITY)).toBeUndefined()
    })
  })

  describe('rowSideAndLine', () => {
    it('maps del rows to old side and add/context rows to new side', () => {
      expect(rowSideAndLine({ type: 'del', oldNo: 7, text: 'a' })).toEqual({
        side: 'old',
        line: 7,
      })
      expect(rowSideAndLine({ type: 'add', newNo: 8, text: 'b' })).toEqual({
        side: 'new',
        line: 8,
      })
      expect(rowSideAndLine({ type: 'context', oldNo: 3, newNo: 4, text: 'c' })).toEqual({
        side: 'new',
        line: 4,
      })
      expect(rowSideAndLine({ type: 'del', text: 'missing' })).toBeUndefined()
      expect(rowSideAndLine({ type: 'add', text: 'missing' })).toBeUndefined()
    })
  })

  describe('isCommentAnchored & extractSnippet', () => {
    const rows: DiffRow[] = [
      { type: 'context', oldNo: 1, newNo: 1, text: 'line 1' },
      { type: 'del', oldNo: 2, text: 'old line 2' },
      { type: 'add', newNo: 2, text: 'new line 2' },
      { type: 'add', newNo: 3, text: 'new line 3' },
      { type: 'context', oldNo: 3, newNo: 4, text: 'line 4' },
    ]

    it('detects anchored vs orphaned comments on both sides', () => {
      expect(isCommentAnchored(rows, { side: 'old', startLine: 2, endLine: 2 })).toBe(true)
      expect(isCommentAnchored(rows, { side: 'new', startLine: 2, endLine: 3 })).toBe(true)
      expect(isCommentAnchored(rows, { side: 'old', startLine: 10, endLine: 12 })).toBe(false)
      expect(isCommentAnchored(rows, { side: 'new', startLine: 0, endLine: 2 })).toBe(false)
    })

    it('extracts single-line and multi-line snippets for old and new sides', () => {
      expect(extractSnippet(rows, { side: 'old', startLine: 2, endLine: 2 })).toBe('old line 2')
      expect(extractSnippet(rows, { side: 'new', startLine: 2, endLine: 4 })).toBe(
        'new line 2\nnew line 3\nline 4',
      )
      expect(extractSnippet(rows, { side: 'new', startLine: 4, endLine: 2 })).toBe(
        'new line 2\nnew line 3\nline 4',
      )
      expect(extractSnippet(rows, { side: 'new', startLine: 99, endLine: 100 })).toBe('')
      expect(extractSnippet(rows, { side: 'new', startLine: 0, endLine: 1 })).toBe('')
    })

    it('truncates snippets exceeding line limit or character limit', () => {
      const manyRows: DiffRow[] = Array.from(
        { length: DIFF_COMMENT_MAX_SNIPPET_LINES + 5 },
        (_, i) => ({
          type: 'add',
          newNo: i + 1,
          text: `row-${i + 1}`,
        }),
      )
      const byLines = extractSnippet(manyRows, { side: 'new', startLine: 1, endLine: 100 })
      expect(byLines.split('\n')).toHaveLength(DIFF_COMMENT_MAX_SNIPPET_LINES + 1)
      expect(byLines.endsWith('\n…')).toBe(true)

      const hugeRows: DiffRow[] = [
        { type: 'add', newNo: 1, text: 'a'.repeat(DIFF_COMMENT_MAX_SNIPPET_CHARS + 50) },
      ]
      const byChars = extractSnippet(hugeRows, { side: 'new', startLine: 1, endLine: 1 })
      expect(byChars.length).toBe(DIFF_COMMENT_MAX_SNIPPET_CHARS)
      expect(byChars.endsWith('…')).toBe(true)
    })
  })

  describe('fenceForSnippet & codeLangFromPath', () => {
    it('expands backtick fence length when snippet contains backticks', () => {
      expect(fenceForSnippet('const a = 1')).toBe('```')
      expect(fenceForSnippet('const s = `hi`')).toBe('```')
      expect(fenceForSnippet('```ts\ncode\n```')).toBe('````')
      expect(fenceForSnippet('````md\n```')).toBe('`````')
    })

    it('detects fence language from posix and windows paths', () => {
      expect(codeLangFromPath('apps/desktop/src/DiffCard.tsx')).toBe('tsx')
      expect(codeLangFromPath('C:\\repo\\packages\\core\\index.MTS')).toBe('ts')
      expect(codeLangFromPath('README')).toBe('')
      expect(codeLangFromPath('.gitignore')).toBe('')
      expect(codeLangFromPath('file.unknownext')).toBe('')
    })
  })

  describe('formatDiffCommentsPrompt', () => {
    it('returns empty string when no non-empty comments exist', () => {
      expect(formatDiffCommentsPrompt([])).toBe('')
      expect(formatDiffCommentsPrompt([makeComment({ body: '   \n\t  ' })])).toBe('')
    })

    it('groups by path, sorts deterministically, and formats single & range lines', () => {
      const output = formatDiffCommentsPrompt([
        makeComment({
          id: 'c3',
          path: 'src/b.ts',
          side: 'new',
          startLine: 20,
          endLine: 22,
          codeSnippet: 'line20\nline21',
          body: '拆成独立函数',
        }),
        makeComment({
          id: 'c2',
          path: 'src/a.ts',
          side: 'new',
          startLine: 5,
          endLine: 5,
          codeSnippet: 'const a = 2',
          body: '命名更清晰一点',
          createdAt: 2000,
        }),
        makeComment({
          id: 'c1',
          path: 'src/a.ts',
          side: 'old',
          startLine: 5,
          endLine: 5,
          codeSnippet: 'const a = 1',
          body: '别删掉这个校验',
          createdAt: 3000,
        }),
      ])

      expect(output).toContain(
        'Please address the following inline review comments on the current changes:',
      )
      expect(output.indexOf('### `src/a.ts`')).toBeLessThan(output.indexOf('### `src/b.ts`'))
      expect(output.indexOf('1. **Line 5 (old)**:')).toBeLessThan(
        output.indexOf('2. **Line 5 (new)**:'),
      )
      expect(output).toContain('3. **Lines 20-22 (new)**:')
      expect(output).toContain('   ```ts\n   line20\n   line21\n   ```')
    })

    it('safely upgrades fence when snippet contains triple backticks', () => {
      const output = formatDiffCommentsPrompt([
        makeComment({
          path: 'docs/guide.md',
          codeSnippet: '```ts\nconst x = 1\n```',
          body: '更新示例',
        }),
      ])
      expect(output).toContain('   ````md\n   ```ts\n   const x = 1\n   ```\n   ````')
    })

    it('includes change-set metadata in header when reviewing a change set', () => {
      const withMeta = formatDiffCommentsPrompt([
        makeComment({
          source: 'change-set',
          changeSetId: 'cs-42',
          agentLabel: 'Refactorer',
          body: '请补单测',
        }),
      ])
      expect(withMeta).toContain(
        'Please address the following inline review comments on the pending change set (change set cs-42 from Refactorer):',
      )

      const withoutMeta = formatDiffCommentsPrompt([
        makeComment({
          source: 'change-set',
          body: '补充边界检查',
        }),
      ])
      expect(withoutMeta).toContain(
        'Please address the following inline review comments on the pending change set:',
      )
    })

    it('enforces max comments per message and total snippet budget without dropping bodies', () => {
      const many = Array.from({ length: DIFF_COMMENT_MAX_PROMPT_COMMENTS + 3 }, (_, i) =>
        makeComment({
          id: `c-${i}`,
          startLine: i + 1,
          endLine: i + 1,
          codeSnippet: 'x'.repeat(600),
          body: `comment body ${i}`,
          createdAt: i,
        }),
      )
      const output = formatDiffCommentsPrompt(many)
      expect(output).toContain('3 additional inline comment(s) omitted')
      // All included bodies are present even after snippet budget is exhausted.
      expect(output).toContain(`comment body ${DIFF_COMMENT_MAX_PROMPT_COMMENTS - 1}`)
      expect(output).not.toContain(`comment body ${DIFF_COMMENT_MAX_PROMPT_COMMENTS}`)
      // Snippet chars included stay within budget.
      const fencedMatches = output.match(/x{600}/g) ?? []
      expect(fencedMatches.length * 600).toBeLessThanOrEqual(
        DIFF_COMMENT_MAX_PROMPT_SNIPPET_TOTAL_CHARS,
      )
    })

    it('handles invalid line ranges gracefully and trims oversized bodies', () => {
      const output = formatDiffCommentsPrompt([
        makeComment({
          startLine: 0,
          endLine: 0,
          codeSnippet: '',
          body: 'b'.repeat(DIFF_COMMENT_MAX_BODY_CHARS + 100),
        }),
      ])
      expect(output).toContain('1. **(new)**:')
      expect(output).toContain('b'.repeat(DIFF_COMMENT_MAX_BODY_CHARS))
      expect(output).not.toContain('b'.repeat(DIFF_COMMENT_MAX_BODY_CHARS + 1))
    })

    it('orders ties by path, side, endLine, createdAt, and id', () => {
      const output = formatDiffCommentsPrompt([
        makeComment({
          id: 'b',
          path: 'src/a.ts',
          side: 'new',
          startLine: 2,
          endLine: 2,
          createdAt: 100,
          body: 'id-b',
        }),
        makeComment({
          id: 'a',
          path: 'src/a.ts',
          side: 'new',
          startLine: 2,
          endLine: 2,
          createdAt: 100,
          body: 'id-a',
        }),
        makeComment({
          id: 'a',
          path: 'src/a.ts',
          side: 'new',
          startLine: 2,
          endLine: 2,
          createdAt: 100,
          body: 'id-a-dup',
        }),
        makeComment({
          id: 'old1',
          path: 'src/a.ts',
          side: 'old',
          startLine: 2,
          endLine: 2,
          createdAt: 200,
          body: 'side-old',
        }),
        makeComment({
          id: 'c',
          path: 'src/a.ts',
          side: 'new',
          startLine: 2,
          endLine: 4,
          createdAt: 50,
          body: 'range-2-4',
        }),
        makeComment({
          id: 'd',
          path: 'src/a.ts',
          side: 'new',
          startLine: 2,
          endLine: 2,
          createdAt: 50,
          body: 'earlier',
        }),
        makeComment({
          id: 'z',
          path: 'src/0.ts',
          side: 'new',
          startLine: 1,
          endLine: 1,
          createdAt: 999,
          body: 'first-file',
        }),
      ])
      expect(output.indexOf('first-file')).toBeLessThan(output.indexOf('side-old'))
      expect(output.indexOf('side-old')).toBeLessThan(output.indexOf('earlier'))
      expect(output.indexOf('earlier')).toBeLessThan(output.indexOf('id-a'))
      expect(output.indexOf('id-a')).toBeLessThan(output.indexOf('id-b'))
      expect(output.indexOf('id-b')).toBeLessThan(output.indexOf('range-2-4'))
    })
  })
})
