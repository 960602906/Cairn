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

describe('resolveRelativeModulePath', () => {
  it('tries each supported extension candidate', () => {
    const cases = [
      { ext: 'tsx', spec: './mod' },
      { ext: 'mjs', spec: './mod' },
      { ext: 'h', spec: './mod' },
      { ext: 'c', spec: './mod' },
      { ext: 'go', spec: './mod' },
      { ext: 'rs', spec: './mod' },
      { ext: 'py', spec: './mod' },
      { ext: 'js', spec: './pkg/index' },
    ]
    for (const { ext, spec } of cases) {
      const root = mkdtempSync(path.join(tmpdir(), `scan-ext-${ext}-`))
      const importer = path.join(root, 'main.ts')
      writeFileSync(importer, 'export {}\n')
      if (spec.includes('index')) {
        mkdirSync(path.join(root, 'pkg'), { recursive: true })
        writeFileSync(path.join(root, 'pkg', `index.${ext}`), '// x\n')
        expect(resolveRelativeModulePath(importer, spec)).toBe(
          path.join(root, 'pkg', `index.${ext}`),
        )
      } else {
        writeFileSync(path.join(root, `mod.${ext}`), '// x\n')
        expect(resolveRelativeModulePath(importer, spec)).toBe(path.join(root, `mod.${ext}`))
      }
    }
  })

  it('strips query strings from relative specifiers', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-query-'))
    writeFileSync(path.join(root, 'm.ts'), 'export {}\n')
    const importer = path.join(root, 'i.ts')
    writeFileSync(importer, "import {} from './m.ts?raw'\n")
    expect(resolveRelativeModulePath(importer, './m.ts?raw')).toBe(path.join(root, 'm.ts'))
  })

  it('returns a directory path when it exists before extension candidates', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-dir-'))
    const importer = path.join(root, 'main.ts')
    mkdirSync(path.join(root, 'pkg'))
    writeFileSync(importer, "import {} from './pkg'\n")
    expect(resolveRelativeModulePath(importer, './pkg')).toBe(path.join(root, 'pkg'))
  })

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
    expect(
      await resolvePositionFromImportLine('/x/a.ts', 'export const x = 1', 'x'),
    ).toBeUndefined()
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

describe('resolveLocalDefinitionPosition', () => {
  it('finds func New in a Go source file', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-local-'))
    const file = path.join(root, 'version4.go')
    writeFileSync(file, 'package uuid\n\nfunc New() UUID { return NewRandom() }\n')
    const pos = await resolveLocalDefinitionPosition(file, 'New')
    expect(pos?.line).toBe(3)
    expect(pos?.character).toBeGreaterThan(0)
  })

  it('covers python, typescript, and call-site patterns', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-patterns-'))
    const py = path.join(root, 'm.py')
    writeFileSync(py, 'async def escape():\n    pass\n')
    expect((await resolveLocalDefinitionPosition(py, 'escape'))?.line).toBe(1)

    const go = path.join(root, 'm.go')
    writeFileSync(go, 'func Exported() {}\n')
    expect((await resolveLocalDefinitionPosition(go, 'Exported'))?.line).toBe(1)

    const ts = path.join(root, 'm.ts')
    writeFileSync(
      ts,
      'export async function run() {}\nexport function hi() {}\nexport const x = 1\nrun();\n',
    )
    expect((await resolveLocalDefinitionPosition(ts, 'run'))?.line).toBe(1)
    expect((await resolveLocalDefinitionPosition(ts, 'hi'))?.line).toBe(2)
    expect((await resolveLocalDefinitionPosition(ts, 'x'))?.line).toBe(3)
    expect((await resolveLocalDefinitionPosition(ts, 'run'))?.character).toBeGreaterThan(0)

    expect(await resolveLocalDefinitionPosition('/no/such/file.ts', 'x')).toBeUndefined()
  })

  it('finds symbols on re-export lines in the import scan pass', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-reexp-'))
    const index = path.join(root, 'index.ts')
    writeFileSync(index, "export { ghost } from './missing.ts'\n")
    const pos = await resolvePositionFromSourceText(index, 'ghost')
    expect(pos?.line).toBe(1)
  })

  it('returns import-line positions only from resolvePositionFromSourceText', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'scan-import-line-'))
    const index = path.join(root, 'index.ts')
    writeFileSync(index, "import { keysOf } from './util.ts'\n")
    const pos = await resolvePositionFromSourceText(index, 'keysOf')
    expect(pos?.line).toBe(1)
    expect(pos?.character).toBeGreaterThan(0)
  })
})
