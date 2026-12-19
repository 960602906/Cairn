import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SCOPED_RULE_MAX_FILE_BYTES } from '@cairn/core'
import { inspectProjectRules, resolveScopedRules } from './scoped-rules-service.js'

const dirs: string[] = []
function makeTempDir(prefix = 'cairn-rules-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writeFile(root: string, relPath: string, content: string): void {
  const abs = join(root, relPath)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('scoped-rules-service', () => {
  it('returns empty result when disabled or workspace does not exist', () => {
    const root = makeTempDir()
    writeFile(root, '.cairn/rules/always.md', 'Always apply')
    expect(
      resolveScopedRules(root, { readScopedRules: false, accessedPaths: ['src/a.ts'] }),
    ).toEqual({ rules: [], dropped: 0, totalBytes: 0, truncated: false })

    expect(
      resolveScopedRules(join(root, 'missing'), { readScopedRules: true, accessedPaths: [] }),
    ).toEqual({ rules: [], dropped: 0, totalBytes: 0, truncated: false })

    expect(
      inspectProjectRules(join(root, 'missing'), {
        readAgentsMd: true,
        readScopedRules: true,
      }),
    ).toEqual({ rootFiles: [], scopedFiles: [] })
  })

  it('loads always-apply rules, path-scoped rules, and subdirectory AGENTS.md / AGENTS.override.md', () => {
    const root = makeTempDir()
    writeFile(root, '.cairn/rules/always.md', 'Always active.')
    writeFile(
      root,
      '.cairn/rules/ui.md',
      '---\ndescription: UI rules\npaths:\n  - "apps/ui/**"\n  - "!apps/ui/gen/**"\n---\nUse tokens.',
    )
    writeFile(root, '.claude/rules/ui.md', '---\npaths: ["apps/ui/**"]\n---\nShadowed by cairn.')
    writeFile(
      root,
      '.claude/rules/backend.md',
      '---\npaths: ["packages/api/**"]\n---\nValidate input.',
    )
    writeFile(root, 'packages/AGENTS.md', 'Packages root rule.')
    writeFile(root, 'packages/api/AGENTS.md', 'API dir rule.')
    writeFile(root, 'packages/api/AGENTS.override.md', 'API override rule.')

    // Touching apps/ui/Button.tsx triggers always + cairn ui.md (NOT claude ui.md, NOT api)
    const uiRes = resolveScopedRules(root, {
      readScopedRules: true,
      claudeCompatMode: 'fallback',
      accessedPaths: ['apps/ui/Button.tsx'],
    })
    expect(uiRes.rules.map((r) => r.relPath)).toEqual([
      '.cairn/rules/ui.md',
      '.cairn/rules/always.md',
    ])
    expect(uiRes.text).toContain('Use tokens.')
    expect(uiRes.text).not.toContain('Shadowed by cairn.')

    // Excluded by !apps/ui/gen/**
    const genRes = resolveScopedRules(root, {
      readScopedRules: true,
      claudeCompatMode: 'fallback',
      accessedPaths: ['apps/ui/gen/types.ts'],
    })
    expect(genRes.rules.map((r) => r.relPath)).toEqual(['.cairn/rules/always.md'])

    // Touching packages/api/index.ts triggers directory chain + claude backend.md + always
    const apiRes = resolveScopedRules(root, {
      readScopedRules: true,
      claudeCompatMode: 'fallback',
      accessedPaths: [join(root, 'packages/api/index.ts')],
    })
    expect(apiRes.rules.map((r) => r.relPath)).toEqual([
      'packages/AGENTS.md',
      'packages/api/AGENTS.md',
      'packages/api/AGENTS.override.md',
      '.claude/rules/backend.md',
      '.cairn/rules/always.md',
    ])

    // claudeCompatMode = 'off' ignores .claude/rules
    const offRes = resolveScopedRules(root, {
      readScopedRules: true,
      claudeCompatMode: 'off',
      accessedPaths: ['packages/api/index.ts'],
    })
    expect(offRes.rules.map((r) => r.relPath)).not.toContain('.claude/rules/backend.md')
  })

  it('rejects symlinks escaping the workspace and guards against symlink directory cycles', () => {
    const root = makeTempDir()
    const outside = makeTempDir('cairn-outside-')
    writeFile(outside, 'secret.md', 'TOP SECRET')
    writeFile(root, '.cairn/rules/ok.md', 'Safe rule.')
    mkdirSync(join(root, '.cairn/rules/sub'), { recursive: true })
    symlinkSync(join(outside, 'secret.md'), join(root, '.cairn/rules/escape.md'))
    symlinkSync(join(root, '.cairn/rules'), join(root, '.cairn/rules/sub/loop'))

    const res = resolveScopedRules(root, {
      readScopedRules: true,
      accessedPaths: [],
    })
    expect(res.rules.map((r) => r.relPath)).toEqual(['.cairn/rules/ok.md'])
    expect(res.text).not.toContain('TOP SECRET')
  })

  it('truncates oversized rule files at 8 KB and inspects root + scoped rules', () => {
    const root = makeTempDir()
    writeFile(root, 'CLAUDE.md', 'Root claude guide.\nLine 2')
    writeFile(root, '.cairn/rules/big.md', 'a'.repeat(SCOPED_RULE_MAX_FILE_BYTES + 200))
    writeFile(root, '.cairn/rules/warn.md', '---\nmalformed_line\n---\nWarn body')

    const inspected = inspectProjectRules(root, {
      readAgentsMd: true,
      readScopedRules: true,
      claudeCompatMode: 'fallback',
    })
    expect(inspected.rootFiles).toHaveLength(1)
    expect(inspected.rootFiles[0]?.relPath).toBe('CLAUDE.md')
    expect(inspected.scopedFiles.map((f) => f.relPath)).toEqual([
      '.cairn/rules/big.md',
      '.cairn/rules/warn.md',
    ])
    expect(inspected.scopedFiles[0]?.truncated).toBe(true)
    expect(inspected.scopedFiles[1]?.warning).toBe('malformed_frontmatter')

    const disabledScoped = inspectProjectRules(root, {
      readAgentsMd: true,
      readScopedRules: false,
      claudeCompatMode: 'fallback',
    })
    expect(disabledScoped.rootFiles).toHaveLength(1)
    expect(disabledScoped.scopedFiles).toEqual([])
  })

  it('ignores non-md files, blank files, outside paths, and supports case-insensitive matching', () => {
    const root = makeTempDir()
    writeFile(root, '.cairn/rules/ignore.txt', 'not markdown')
    writeFile(root, '.cairn/rules/blank.md', '   \n')
    writeFile(root, '.cairn/rules/empty-body.md', '---\npaths: ["src/**"]\n---\n   ')
    writeFile(root, '.cairn/rules/nested/deep.md', '---\npaths: ["SRC/**"]\n---\nNested rule.')
    writeFile(root, 'src/sub/file.ts', 'export const x = 1')

    const res = resolveScopedRules(root, {
      readScopedRules: true,
      caseInsensitive: true,
      accessedPaths: ['../outside.ts', 'src/sub/file.ts'],
    })
    expect(res.rules.map((r) => r.relPath)).toEqual(['.cairn/rules/nested/deep.md'])
  })
})
