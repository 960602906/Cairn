import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolvePositionFromImportLine,
  resolvePositionFromSourceText,
  resolveRelativeModulePath,
} from './source-symbol-scan.js'

describe('source-symbol-scan edges', () => {
  it('checks additional extension candidates', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-ext2-'))
    writeFileSync(path.join(root, 'lib.mjs'), 'export const x = 1\n')
    writeFileSync(path.join(root, 'mod.py'), 'x = 1\n')
    const importer = path.join(root, 'main.js')
    writeFileSync(importer, 'import "./lib"\n')
    expect(resolveRelativeModulePath(importer, './lib')).toBe(path.join(root, 'lib.mjs'))
    expect(resolveRelativeModulePath(importer, './mod')).toBe(path.join(root, 'mod.py'))
  })

  it('strips query strings from relative specifiers', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-query-'))
    writeFileSync(path.join(root, 'mod.ts'), 'export const x = 1\n')
    const importer = path.join(root, 'index.ts')
    expect(resolveRelativeModulePath(importer, './mod.ts?query=1')).toBe(path.join(root, 'mod.ts'))
  })

  it('ignores lines where the identifier cannot be located on a definition', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-missing-col-'))
    const broken = path.join(root, 'broken.ts')
    writeFileSync(broken, 'export const = 1\n')
    expect(await resolvePositionFromSourceText(broken, 'missing')).toBeUndefined()
  })

  it('returns undefined when the imported module cannot be resolved', async () => {
    const importer = path.join(tmpdir(), 'ghost.ts')
    const line = "import { x } from './missing'"
    expect(await resolvePositionFromImportLine(importer, line, 'x')).toBeUndefined()
  })
})