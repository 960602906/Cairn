import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_LINES, checkAll, checkSizes, countLines, sourceFiles } from './check-file-size.mjs'

function entry(lines: number) {
  return { path: 'pkg/src/big.ts', lines, reason: '测试', plan: '2026-12' }
}

describe('countLines', () => {
  it('counts physical lines', () => {
    expect(countLines('')).toBe(0)
    expect(countLines('a\n')).toBe(1)
    expect(countLines('a\nb\n')).toBe(2)
    expect(countLines('a\nb')).toBe(2)
  })
})

describe('checkSizes', () => {
  it('accepts small files and rejects oversized files outside the allowlist', () => {
    expect(checkSizes({ 'pkg/src/small.ts': MAX_LINES }, {})).toEqual([])
    expect(checkSizes({ 'pkg/src/big.ts': MAX_LINES + 1 }, {})).toEqual([
      `pkg/src/big.ts: ${MAX_LINES + 1} 行，超过 ${MAX_LINES} 行且不在豁免清单`,
    ])
  })

  it('allows recorded sizes but not growth beyond the record', () => {
    const allowlist = { 'pkg/src/big.ts': entry(900) }
    expect(checkSizes({ 'pkg/src/big.ts': 900 }, allowlist)).toEqual([])
    expect(checkSizes({ 'pkg/src/big.ts': 901 }, allowlist)).toEqual([
      'pkg/src/big.ts: 901 行，超过豁免记录 900 行（豁免清单只能缩小）',
    ])
  })

  it('requires removing entries that are back under the limit', () => {
    expect(checkSizes({ 'pkg/src/big.ts': MAX_LINES }, { 'pkg/src/big.ts': entry(900) })).toEqual([
      `pkg/src/big.ts: ${MAX_LINES} 行已不超过 ${MAX_LINES} 行，请从豁免清单移除`,
    ])
  })

  it('reports allowlist entries whose file disappeared', () => {
    expect(checkSizes({}, { 'pkg/src/gone.ts': entry(900) })).toEqual([
      'pkg/src/gone.ts: 豁免清单中的文件不存在（记录 900 行）',
    ])
  })
})

describe('sourceFiles / checkAll', () => {
  it('skips tests, declarations, generated output and testing fixtures', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'file-size-'))
    try {
      const files = [
        'packages/README.md',
        'packages/p2/package.json',
        'packages/p1/src/keep.ts',
        'packages/p1/src/keep.tsx',
        'packages/p1/src/keep.mjs',
        'packages/p1/src/keep.txt',
        'packages/p1/src/nested/keep.ts',
        'packages/p1/src/keep.test.ts',
        'packages/p1/src/types.d.ts',
        'packages/p1/src/testing/helper.ts',
        'packages/p1/dist/generated.ts',
        'packages/p1/src/out/generated.ts',
        'apps/a1/src/keep.ts',
        'apps/a1/node_modules/dep.ts',
      ]
      for (const file of files) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
        writeFileSync(path.join(root, file), 'export {}\n')
      }
      expect(sourceFiles(root).sort()).toEqual([
        'apps/a1/src/keep.ts',
        'packages/p1/src/keep.mjs',
        'packages/p1/src/keep.ts',
        'packages/p1/src/keep.tsx',
        'packages/p1/src/nested/keep.ts',
      ])
      expect(sourceFiles(path.join(root, 'missing-root'))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads the allowlist and reports oversized files', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'file-size-'))
    try {
      mkdirSync(path.join(root, 'packages', 'p1', 'src'), { recursive: true })
      mkdirSync(path.join(root, 'scripts'), { recursive: true })
      writeFileSync(path.join(root, 'packages', 'p1', 'src', 'big.ts'), 'x\n'.repeat(MAX_LINES + 1))
      writeFileSync(
        path.join(root, 'scripts', 'file-size-allowlist.json'),
        JSON.stringify({ files: [] }),
      )
      const result = checkAll(root)
      expect(result.files['packages/p1/src/big.ts']).toBe(MAX_LINES + 1)
      expect(result.violations).toHaveLength(1)
      expect(result.violations[0]).toContain('不在豁免清单')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('works without an allowlist file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'file-size-'))
    try {
      mkdirSync(path.join(root, 'packages', 'p1', 'src'), { recursive: true })
      writeFileSync(path.join(root, 'packages', 'p1', 'src', 'big.ts'), 'x\n'.repeat(MAX_LINES + 1))
      expect(checkAll(root).allowlist).toEqual({})
      expect(checkAll(root).violations[0]).toContain('不在豁免清单')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
