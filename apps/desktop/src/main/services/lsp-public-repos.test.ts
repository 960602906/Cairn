/**
 * Smoke tests on public repos (optional): LSP_REPOS=1 pnpm exec vitest run …lsp-public-repos.test.ts
 */
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLspService } from './lsp-service.js'

const run = process.env.LSP_REPOS === '1' ? describe : describe.skip

const ROOT = '/tmp/cairn-lsp-repos'
const services: ReturnType<typeof createLspService>[] = []

function svc() {
  const s = createLspService({
    indexWaitMs: 12_000,
    diagnosticQuerySettleMs: 8_000,
    initTimeoutMs: 25_000,
    queryTimeoutMs: 12_000,
  })
  services.push(s)
  return s
}

function clone(name: string, url: string): string {
  const dir = path.join(ROOT, name)
  if (!existsSync(dir)) {
    mkdirSync(ROOT, { recursive: true })
    execSync(`git clone --depth 1 ${url} ${dir}`, { stdio: 'ignore' })
  }
  return dir
}

afterAll(async () => {
  await Promise.all(services.map((s) => s.disposeAll()))
})

run('public repository LSP smoke', () => {
  let isRepo = ''
  let uuidRepo = ''
  let markupRepo = ''
  let itoaRepo = ''
  let listRepo = ''

  beforeAll(
    () => {
      process.env.PATH = `/tmp:${process.env.PATH ?? ''}`
      isRepo = clone('is', 'https://github.com/sindresorhus/is.git')
      uuidRepo = clone('uuid', 'https://github.com/google/uuid.git')
      markupRepo = clone('markupsafe', 'https://github.com/pallets/markupsafe.git')
      itoaRepo = clone('itoa', 'https://github.com/dtolnay/itoa.git')
      listRepo = clone('list', 'https://github.com/clibs/list.git')
      try {
        execSync('npm install typescript@5.8.3 typescript-language-server', {
          cwd: isRepo,
          stdio: 'ignore',
        })
      } catch {
        // optional local install
      }
    },
    180_000,
  )

  it('sindresorhus/is: first definition at keysOf usage reaches utilities.ts', async () => {
    const service = svc()
    const def = await service.query({
      workspacePath: isRepo,
      operation: 'definition',
      filePath: 'source/index.ts',
      line: 1398,
      character: 39,
    })
    expect(def.isError).not.toBe(true)
    expect(def.text).toContain('utilities.ts')
    expect(def.text).toMatch(/export const keysOf|export function keysOf/)
    expect(def.text).not.toMatch(/index\.ts:30/)
  }, 90_000)

  it('sindresorhus/is: hover at keysOf usage shows the function signature', async () => {
    const service = svc()
    const hover = await service.query({
      workspacePath: isRepo,
      operation: 'hover',
      filePath: 'source/index.ts',
      line: 1398,
      character: 39,
    })
    expect(hover.isError).not.toBe(true)
    expect(hover.text).toMatch(/keysOf|keyof/i)
    expect(hover.text).not.toMatch(/^import\s+keysOf$/m)
  }, 90_000)

  it('sindresorhus/is: symbol keysOf hover shows the function signature', async () => {
    const service = svc()
    const hover = await service.query({
      workspacePath: isRepo,
      operation: 'hover',
      filePath: 'source/index.ts',
      symbol: 'keysOf',
    })
    expect(hover.isError).not.toBe(true)
    expect(hover.text).toMatch(/keyof|keysOf/)
    expect(hover.text).not.toMatch(/^import\s+keysOf$/m)
  }, 90_000)

  it('sindresorhus/is: symbol keysOf resolves to utilities.ts', async () => {
    const service = svc()
    const def = await service.query({
      workspacePath: isRepo,
      operation: 'definition',
      filePath: 'source/index.ts',
      symbol: 'keysOf',
    })
    expect(def.isError).not.toBe(true)
    expect(def.text).toContain('utilities.ts')
    expect(def.text).toMatch(/export const keysOf|export function keysOf/)
  }, 90_000)

  it('google/uuid: hover symbol New prefers package New, not reflect.New', async () => {
    const service = svc()
    const hover = await service.query({
      workspacePath: uuidRepo,
      operation: 'hover',
      filePath: 'version4.go',
      symbol: 'New',
    })
    expect(hover.isError).not.toBe(true)
    expect(hover.text).toMatch(/func New\(\)|New\(\) UUID/)
    expect(hover.text).not.toMatch(/reflect\.New|func New\(typ Type\)/)
  }, 90_000)

  it('google/uuid: NewRandom definition is the function, not UUID/error types', async () => {
    const service = svc()
    const bySymbol = await service.query({
      workspacePath: uuidRepo,
      operation: 'definition',
      filePath: 'version4.go',
      symbol: 'NewRandom',
    })
    expect(bySymbol.isError).not.toBe(true)
    expect(bySymbol.text).toContain('version4.go')
    expect(bySymbol.text).toMatch(/func NewRandom/)
    expect(bySymbol.text).not.toContain('builtin.go')
  }, 90_000)

  it('markupsafe: symbol escape prefers the function at line 24', async () => {
    const service = svc()
    const def = await service.query({
      workspacePath: markupRepo,
      operation: 'definition',
      filePath: 'src/markupsafe/__init__.py',
      symbol: 'escape',
    })
    expect(def.isError).not.toBe(true)
    expect(def.text).toContain('__init__.py')
    expect(def.text).toMatch(/def escape/)
  }, 90_000)

  it('dtolnay/itoa: workspace symbols on path "." with language rust', async () => {
    const service = svc()
    const symbols = await service.query({
      workspacePath: itoaRepo,
      operation: 'symbols',
      filePath: '.',
      language: 'rust',
      query: 'Buffer',
    })
    expect(symbols.available).toBe(true)
    expect(symbols.text).toContain('Buffer')
    expect(symbols.text).toContain('lib.rs')
  }, 90_000)

  it('dtolnay/itoa: hover Buffer prefers struct in lib.rs', async () => {
    const service = svc()
    const hover = await service.query({
      workspacePath: itoaRepo,
      operation: 'hover',
      filePath: 'src/lib.rs',
      symbol: 'Buffer',
    })
    expect(hover.isError).not.toBe(true)
    expect(hover.text).toMatch(/struct Buffer|pub struct Buffer/)
  }, 90_000)

  it('clibs/list: list_new definition targets function or .c implementation', async () => {
    const service = svc()
    const def = await service.query({
      workspacePath: listRepo,
      operation: 'definition',
      filePath: 'src/list.h',
      symbol: 'list_new',
    })
    if (!def.available) {
      expect(def.text).toContain('No LSP server')
      return
    }
    expect(def.isError).not.toBe(true)
    expect(def.text).toMatch(/list_new/)
    expect(def.text).not.toMatch(/list\.h:67/)
  }, 90_000)
})