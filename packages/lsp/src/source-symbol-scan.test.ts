import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolvePositionFromImportLine,
  resolvePositionFromSourceText,
  resolveRelativeModulePath,
} from './source-symbol-scan.js'

describe('resolveRelativeModulePath', () => {
  it('ignores bare package specifiers', () => {
    expect(resolveRelativeModulePath('/x/a.ts', 'lodash')).toBeUndefined()
  })

  it('tries common extensions when resolving relative paths', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-ext-'))
    writeFileSync(path.join(root, 'mod.go'), 'package mod\n')
    const importer = path.join(root, 'main.go')
    writeFileSync(importer, 'package main\n')
    expect(resolveRelativeModulePath(importer, './mod')).toBe(path.join(root, 'mod.go'))
  })

  it('resolves ./utilities.ts next to the importer', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-ts-'))
    writeFileSync(path.join(root, 'utilities.ts'), 'export const x = 1\n')
    const importer = path.join(root, 'index.ts')
    writeFileSync(importer, "import { x } from './utilities.ts'\n")
    expect(resolveRelativeModulePath(importer, './utilities.ts')).toBe(
      path.join(root, 'utilities.ts'),
    )
  })
})

describe('resolvePositionFromSourceText', () => {
  it('finds Python def, Go func, and export const', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-multi-'))
    const py = path.join(root, 'a.py')
    writeFileSync(py, 'class _TPEscape: pass\n\ndef escape(x):\n    return x\n')
    const asyncPy = path.join(root, 'async.py')
    writeFileSync(asyncPy, 'async def run():\n    pass\n')
    expect((await resolvePositionFromSourceText(asyncPy, 'run'))?.line).toBe(1)

    const posPy = await resolvePositionFromSourceText(py, 'escape')
    expect(posPy).toEqual({ line: 3, character: 5 })

    const go = path.join(root, 'main.go')
    writeFileSync(go, 'package main\nfunc NewRandom() error { return nil }\n')
    const posGo = await resolvePositionFromSourceText(go, 'NewRandom')
    expect(posGo?.line).toBe(2)

    const ts = path.join(root, 'util.ts')
    writeFileSync(ts, 'export const keysOf = () => []\n')
    const posTs = await resolvePositionFromSourceText(ts, 'keysOf')
    expect(posTs?.line).toBe(1)

    const tsFn = path.join(root, 'fn.ts')
    writeFileSync(tsFn, 'export async function load() {}\n')
    expect((await resolvePositionFromSourceText(tsFn, 'load'))?.line).toBe(1)

    const plainFn = path.join(root, 'plain.ts')
    writeFileSync(plainFn, 'export function save() {}\n')
    expect((await resolvePositionFromSourceText(plainFn, 'save'))?.line).toBe(1)

    const caller = path.join(root, 'caller.ts')
    writeFileSync(caller, 'keysOf();\n')
    expect((await resolvePositionFromSourceText(caller, 'keysOf'))?.line).toBe(1)
  })

  it('returns undefined for unreadable files', async () => {
    expect(await resolvePositionFromSourceText('/no/such/file.ts', 'x')).toBeUndefined()
  })

  it('falls back to import lines last', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-import-'))
    const index = path.join(root, 'index.ts')
    writeFileSync(index, "import { keysOf } from './util.ts'\n")
    const pos = await resolvePositionFromSourceText(index, 'keysOf')
    expect(pos).toEqual({ line: 1, character: 10 })
  })
})

describe('resolvePositionFromImportLine', () => {
  it('returns undefined when the import line has no module specifier', async () => {
    expect(await resolvePositionFromImportLine('/x/a.ts', 'export const x = 1', 'x')).toBeUndefined()
  })

  it('jumps to the exported symbol in the imported module', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-follow-'))
    writeFileSync(path.join(root, 'utilities.ts'), 'export const keysOf = () => []\n')
    const importer = path.join(root, 'index.ts')
    const line = "import { keysOf } from './utilities.ts'"
    writeFileSync(importer, `${line}\n`)
    const pos = await resolvePositionFromImportLine(importer, line, 'keysOf')
    expect(pos?.filePath).toBe(path.join(root, 'utilities.ts'))
    expect(pos?.line).toBe(1)
  })
})