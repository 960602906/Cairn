import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolveLocalDefinitionPosition,
  resolvePositionFromImportLine,
  resolvePositionFromSourceText,
  resolveRelativeModulePath,
} from './source-symbol-scan.js'

describe('source-symbol-scan branches', () => {
  it('prefers a real func definition over a commented call site', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-comment-call-'))
    const file = path.join(root, 'version4.go')
    writeFileSync(file, '// uuid.NewRandom()\nfunc NewRandom() UUID { return UUID{} }\n')
    const pos = await resolveLocalDefinitionPosition(file, 'NewRandom')
    expect(pos?.line).toBe(2)
  })

  it('ignores hash-prefixed comment lines when scanning call sites', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-hash-'))
    const file = path.join(root, 'main.py')
    writeFileSync(file, '# escape()\nasync def escape():\n    pass\n')
    const pos = await resolveLocalDefinitionPosition(file, 'escape')
    expect(pos?.line).toBe(2)
  })

  it('returns undefined when no relative module candidate exists', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-missing-mod-'))
    const importer = path.join(root, 'index.ts')
    writeFileSync(importer, 'export {}\n')
    expect(resolveRelativeModulePath(importer, './missing')).toBeUndefined()
  })

  it('resolves a directory importer when the folder exists without an extension', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-dir-only-'))
    mkdirSync(path.join(root, 'pkg'))
    const importer = path.join(root, 'main.ts')
    writeFileSync(importer, "import './pkg'\n")
    expect(resolveRelativeModulePath(importer, './pkg')).toBe(path.join(root, 'pkg'))
  })

  it('parses definitions across CRLF newlines', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-crlf-'))
    const file = path.join(root, 'mod.ts')
    writeFileSync(file, 'export function keysOf() {}\r\nconst v = 1\r\n')
    const pos = await resolveLocalDefinitionPosition(file, 'keysOf')
    expect(pos?.line).toBe(1)
    expect(pos?.character).toBeGreaterThan(0)
  })

  it('matches export const and async Python definitions in the first pass', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-patterns-'))
    const ts = path.join(root, 'a.ts')
    const py = path.join(root, 'b.py')
    writeFileSync(ts, 'export const keysOf = () => []\n')
    writeFileSync(py, 'async def escape():\n    return None\n')
    expect((await resolveLocalDefinitionPosition(ts, 'keysOf'))?.line).toBe(1)
    expect((await resolveLocalDefinitionPosition(py, 'escape'))?.line).toBe(1)
  })

  it('falls back to a call-site column when no definition header matches', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-call-only-'))
    const file = path.join(root, 'use.ts')
    writeFileSync(file, 'const v = keysOf(arg)\n')
    const pos = await resolveLocalDefinitionPosition(file, 'keysOf')
    expect(pos?.line).toBe(1)
    expect(pos?.character).toBeGreaterThan(0)
  })

  it('resolvePositionFromSourceText returns early from local definitions', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-local-first-'))
    const file = path.join(root, 'mod.go')
    writeFileSync(file, 'func Target() {}\n// Target is not an import\n')
    const pos = await resolvePositionFromSourceText(file, 'Target')
    expect(pos?.line).toBe(1)
  })

  it('resolvePositionFromSourceText ignores non-import mentions of the symbol', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-non-import-'))
    const file = path.join(root, 'plain.ts')
    writeFileSync(file, 'const keysOf = 1\n')
    expect(await resolvePositionFromSourceText(file, 'keysOf')).toBeUndefined()
  })

  it('resolvePositionFromImportLine resolves through a relative module', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-import-line-'))
    const util = path.join(root, 'utilities.ts')
    const index = path.join(root, 'index.ts')
    writeFileSync(util, 'export function keysOf() {}\n')
    writeFileSync(index, "export { keysOf } from './utilities.ts'\n")
    const line = "export { keysOf } from './utilities.ts'"
    const pos = await resolvePositionFromImportLine(index, line, 'keysOf')
    expect(pos?.filePath).toBe(util)
    expect(pos?.line).toBe(1)
  })
})
