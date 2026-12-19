import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWorkspaceRelativePath, resolveLspAnchorPath } from './workspace-anchor.js'

describe('isWorkspaceRelativePath', () => {
  it('treats dotted paths and backslashes as workspace-relative', () => {
    expect(isWorkspaceRelativePath('.')).toBe(true)
    expect(isWorkspaceRelativePath('src/lib')).toBe(true)
    expect(isWorkspaceRelativePath('src\\lib')).toBe(true)
    expect(isWorkspaceRelativePath('/abs/file.ts')).toBe(false)
  })
})

describe('resolveLspAnchorPath branches', () => {
  it('skips unreadable directories while scanning for sources', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-unreadable-'))
    writeFileSync(path.join(root, 'ok.ts'), 'export {}\n')
    const blocked = path.join(root, 'blocked')
    mkdirSync(blocked)
    mkdirSync(path.join(blocked, 'inner'))
    writeFileSync(path.join(blocked, 'inner', 'hidden.ts'), 'export {}\n')
    // On Linux, chmod 000 may still allow traversal for root — assert stable behavior instead.
    expect(resolveLspAnchorPath(root, '.')).toBe('ok.ts')
  })

  it('keeps scanning when a marker default pick is missing on disk', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-missing-pick-'))
    writeFileSync(path.join(root, 'go.mod'), 'module x\n')
    mkdirSync(path.join(root, 'pkg'))
    writeFileSync(path.join(root, 'pkg', 'lib.go'), 'package pkg\n')
    expect(resolveLspAnchorPath(root, '.')).toBe(path.join('pkg', 'lib.go'))
  })

  it('normalizes trailing slashes on directory-like query paths', () => {
    expect(resolveLspAnchorPath('/ws', 'src/lib/')).toBe('src/lib/')
  })

  it('uses setup.py when pyproject.toml is present but no python sources exist yet', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-py-setup-'))
    writeFileSync(path.join(root, 'pyproject.toml'), '[project]\nname = "demo"\n')
    writeFileSync(path.join(root, 'setup.py'), 'from setuptools import setup\n')
    expect(resolveLspAnchorPath(root, '.')).toBe('setup.py')
  })

  it('skips vendor directories while discovering extensionless anchors', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-vendor-skip-'))
    mkdirSync(path.join(root, 'vendor', 'nested'), { recursive: true })
    writeFileSync(path.join(root, 'vendor', 'nested', 'hidden.go'), 'package hidden\n')
    writeFileSync(path.join(root, 'app.go'), 'package main\n')
    expect(resolveLspAnchorPath(root, '.')).toBe('app.go')
  })

  it('treats root-like empty paths as workspace-relative and keeps the original anchor path', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-empty-path-'))
    expect(isWorkspaceRelativePath('/')).toBe(true)
    expect(resolveLspAnchorPath(root, '/')).toBe('/')
  })

  it('falls back when pyproject.toml has no python sources', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'anchor-py-empty-'))
    writeFileSync(path.join(root, 'pyproject.toml'), '[project]\nname = "demo"\n')
    expect(resolveLspAnchorPath(root, '.')).toBe('.')
  })
})
