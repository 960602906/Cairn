import * as fs from 'node:fs'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  detectLanguageServerForQuery,
  isWorkspaceRelativePath,
  languageForQueryPath,
  resolveLspAnchorPath,
} from './workspace-anchor.js'
import { detectLanguageServer } from './detect.js'

describe('resolveLspAnchorPath', () => {
  it('resolves workspace root to a rust source file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-rs-'))
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "x"\n')
    fs.writeFileSync(path.join(root, 'src/lib.rs'), 'pub struct Buffer;\n')
    expect(isWorkspaceRelativePath('.')).toBe(true)
    expect(resolveLspAnchorPath(root, '.')).toBe('src/lib.rs')
  })

  it('picks go, python, and typescript anchors from markers', () => {
    const goRoot = mkdtempSync(path.join(tmpdir(), 'anchor-go-'))
    writeFileSync(path.join(goRoot, 'go.mod'), 'module example.com/x\n')
    writeFileSync(path.join(goRoot, 'main.go'), 'package main\nfunc main() {}\n')
    expect(resolveLspAnchorPath(goRoot, '.')).toBe('main.go')

    const pyRoot = mkdtempSync(path.join(tmpdir(), 'anchor-py-'))
    writeFileSync(path.join(pyRoot, 'pyproject.toml'), '[project]\nname="x"\n')
    mkdirSync(path.join(pyRoot, 'pkg'))
    writeFileSync(path.join(pyRoot, 'pkg', 'mod.py'), 'x = 1\n')
    expect(resolveLspAnchorPath(pyRoot, '.')).toBe(path.join('pkg', 'mod.py'))

    const tsRoot = mkdtempSync(path.join(tmpdir(), 'anchor-ts-'))
    writeFileSync(path.join(tsRoot, 'package.json'), '{}')
    writeFileSync(path.join(tsRoot, 'index.ts'), 'export {}\n')
    expect(resolveLspAnchorPath(tsRoot, '.')).toBe('index.ts')

    const setupPy = mkdtempSync(path.join(tmpdir(), 'anchor-setup-'))
    writeFileSync(path.join(setupPy, 'setup.py'), 'from setuptools import setup\n')
    writeFileSync(path.join(setupPy, 'app.py'), 'x = 1\n')
    expect(resolveLspAnchorPath(setupPy, '.')).toBe('app.py')
  })

  it('skips .git directories while scanning nested directories', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-git-'))
    mkdirSync(path.join(root, '.git', 'objects'), { recursive: true })
    writeFileSync(path.join(root, '.git', 'objects', 'noise.ts'), 'export {}\n')
    writeFileSync(path.join(root, 'app.ts'), 'export {}\n')
    expect(resolveLspAnchorPath(root, '.')).toBe('app.ts')
  })

  it('skips node_modules while searching nested directories', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-nm-nested-'))
    mkdirSync(path.join(root, 'pkg', 'node_modules'), { recursive: true })
    writeFileSync(path.join(root, 'pkg', 'node_modules', 'evil.ts'), 'export {}\n')
    writeFileSync(path.join(root, 'pkg', 'good.ts'), 'export {}\n')
    expect(resolveLspAnchorPath(root, '.')).toBe(path.join('pkg', 'good.ts'))
  })

  it('finds nested sources when the workspace root has no matching files', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-nested-'))
    mkdirSync(path.join(root, 'pkg'), { recursive: true })
    writeFileSync(path.join(root, 'pkg', 'lib.go'), 'package pkg\n')
    expect(resolveLspAnchorPath(root, '.')).toBe(path.join('pkg', 'lib.go'))
  })

  it('skips target directories when scanning for a source file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-target-'))
    mkdirSync(path.join(root, 'target'), { recursive: true })
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'target', 'noise.rs'), 'fn main() {}\n')
    writeFileSync(path.join(root, 'src', 'main.rs'), 'fn main() {}\n')
    expect(resolveLspAnchorPath(root, '.')).toBe(path.join('src', 'main.rs'))
  })

  it('skips vendor directories when scanning for a source file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-skip-'))
    mkdirSync(path.join(root, 'node_modules'), { recursive: true })
    writeFileSync(path.join(root, 'node_modules', 'noise.ts'), 'export {}\n')
    writeFileSync(path.join(root, 'app.ts'), 'export {}\n')
    expect(resolveLspAnchorPath(root, '.')).toBe('app.ts')
  })

  it('returns the original path when nothing matches', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-empty-'))
    expect(resolveLspAnchorPath(root, 'src/missing')).toBe('src/missing')
  })

  it('uses nested rust sources when Cargo.toml exists without src/lib.rs', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-cargo-nested-'))
    writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname="x"\n')
    mkdirSync(path.join(root, 'crate'), { recursive: true })
    writeFileSync(path.join(root, 'crate', 'main.rs'), 'fn main() {}\n')
    expect(resolveLspAnchorPath(root, '.')).toBe(path.join('crate', 'main.rs'))
  })

  it('falls back when project markers exist but default picks are absent', () => {
    const goOnly = mkdtempSync(path.join(tmpdir(), 'anchor-go-mod-'))
    writeFileSync(path.join(goOnly, 'go.mod'), 'module x\n')
    expect(resolveLspAnchorPath(goOnly, '.')).toBe('.')

    const cargoOnly = mkdtempSync(path.join(tmpdir(), 'anchor-cargo-'))
    writeFileSync(path.join(cargoOnly, 'Cargo.toml'), '[package]\nname="x"\n')
    expect(resolveLspAnchorPath(cargoOnly, '.')).toBe('.')

    const pkgOnly = mkdtempSync(path.join(tmpdir(), 'anchor-pkg-'))
    writeFileSync(path.join(pkgOnly, 'package.json'), '{}')
    expect(resolveLspAnchorPath(pkgOnly, '.')).toBe('.')
  })

  it('preserves an explicit file path with extension', () => {
    expect(resolveLspAnchorPath('/ws', 'src/lib.rs')).toBe('src/lib.rs')
  })
})

describe('detectLanguageServerForQuery', () => {
  it('treats extensionless paths as workspace-relative', () => {
    expect(isWorkspaceRelativePath('src/lib')).toBe(true)
    expect(isWorkspaceRelativePath('src/lib.rs')).toBe(false)
    expect(isWorkspaceRelativePath('src/lib/')).toBe(true)
  })

  it('stops scanning deeply nested directories after the depth budget', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-deep-'))
    let dir = root
    for (let depth = 0; depth < 7; depth += 1) {
      dir = path.join(dir, `d${depth}`)
      mkdirSync(dir)
    }
    writeFileSync(path.join(dir, 'deep.ts'), 'export {}\n')
    expect(resolveLspAnchorPath(root, '.')).toBe('.')
  })

  it('routes extensionless paths through languageForQueryPath', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-lang-'))
    writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname="x"\n')
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src', 'main.rs'), 'fn main() {}\n')
    writeFileSync(path.join(root, 'src', 'lib.rs'), 'pub fn run() {}\n')
    expect(languageForQueryPath(root, 'src')).toBeTruthy()
    const rustAnalyzer = path.join('/mock/bin', 'rust-analyzer')
    expect(
      detectLanguageServer(root, resolveLspAnchorPath(root, '.'), {
        exists: (candidate) => candidate === rustAnalyzer,
        envPath: '/mock/bin',
      }),
    ).toMatchObject({ languageGroup: 'rust' })
  })

  it('falls back from an unused language hint to anchor detection', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-hint-fallback-'))
    writeFileSync(path.join(root, 'go.mod'), 'module example.com/x\n')
    writeFileSync(path.join(root, 'main.go'), 'package main\nfunc main() {}\n')
    const gopls = path.join('/mock/bin', 'gopls')
    const spec = detectLanguageServerForQuery(root, '.', 'c-cpp', {
      exists: (candidate) => candidate === gopls,
      envPath: '/mock/bin',
    })
    expect(spec?.languageGroup).toBe('go')
    expect(spec?.command).toBe(gopls)
  })

  it('honors language hints for directory queries', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-detect-'))
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "x"\n')
    fs.writeFileSync(path.join(root, 'src/lib.rs'), 'pub struct Buffer;\n')
    const rustAnalyzer = path.join('/mock/bin', 'rust-analyzer')
    const spec = detectLanguageServerForQuery(root, '.', 'rust', {
      exists: (candidate) => candidate === rustAnalyzer,
      envPath: '/mock/bin',
    })
    expect(spec?.languageGroup).toBe('rust')
    expect(languageForQueryPath(root, '.')?.languageId).toBe('rust')
  })

  it('detects from the anchor file when no language hint is provided', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-no-hint-'))
    writeFileSync(path.join(root, 'package.json'), '{}')
    writeFileSync(path.join(root, 'index.ts'), 'export {}\n')
    const tls = path.join('/mock/bin', 'typescript-language-server')
    const spec = detectLanguageServerForQuery(root, '.', undefined, {
      exists: (candidate) => candidate === tls,
      envPath: '/mock/bin',
    })
    expect(spec?.languageGroup).toBe('typescript')
  })
})
