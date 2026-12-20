/**
 * Optional real language-server smoke tests. Run with:
 *   LSP_INTEGRATION=1 pnpm exec vitest run apps/desktop/src/main/services/lsp-integration.test.ts
 */
import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLspService } from './lsp-service.js'

const run = process.env.LSP_INTEGRATION === '1' ? describe : describe.skip

function workspace(name: string): string {
  const root = mkdtempSync(path.join(tmpdir(), `cairn-lsp-int-${name}-`))
  return root
}

const TS_SERVER_VENDOR = '/tmp/lsp-smoke-ws'

function ensureTypeScriptServer(cwd: string): void {
  if (existsSync(path.join(cwd, 'node_modules', '.bin', 'typescript-language-server'))) {
    return
  }
  if (
    !existsSync(path.join(TS_SERVER_VENDOR, 'node_modules', '.bin', 'typescript-language-server'))
  ) {
    execSync('npm init -y && npm install typescript@5.8.3 typescript-language-server', {
      cwd: TS_SERVER_VENDOR,
      stdio: 'ignore',
    })
  }
  execSync(`cp -r ${TS_SERVER_VENDOR}/node_modules ${TS_SERVER_VENDOR}/package.json ${cwd}/`, {
    stdio: 'ignore',
  })
}

const services: ReturnType<typeof createLspService>[] = []
function svc(): ReturnType<typeof createLspService> {
  const created = createLspService({
    indexWaitMs: 10_000,
    diagnosticSettleMs: 4_000,
    notifyWaitMs: 4_000,
    initTimeoutMs: 20_000,
    queryTimeoutMs: 10_000,
  })
  services.push(created)
  return created
}

afterAll(async () => {
  await Promise.all(services.map((s) => s.disposeAll()))
})

run('real language servers', () => {
  beforeAll(() => {
    process.env.PATH = `/tmp:${process.env.PATH ?? ''}`
  })
  it('TypeScript: symbol definition reaches implementation through re-export', async () => {
    const ws = workspace('ts')
    mkdirSync(path.join(ws, 'source'), { recursive: true })
    writeFileSync(
      path.join(ws, 'source/utilities.ts'),
      'export const keysOf = <T extends object>(object: T): (keyof T)[] => Object.keys(object) as (keyof T)[]\n',
    )
    writeFileSync(
      path.join(ws, 'source/index.ts'),
      "import {keysOf} from './utilities.ts'\nexport { keysOf }\nconst names = keysOf({ id: 1 })\n",
    )
    ensureTypeScriptServer(ws)

    const service = svc()
    await service.query({
      workspacePath: ws,
      operation: 'symbols',
      filePath: 'source/index.ts',
      query: 'keysOf',
    })

    const coldDef = await service.query({
      workspacePath: ws,
      operation: 'definition',
      filePath: 'source/index.ts',
      line: 3,
      character: 15,
    })
    expect(coldDef.isError).not.toBe(true)
    expect(coldDef.text).toContain('utilities.ts')

    const def = await service.query({
      workspacePath: ws,
      operation: 'definition',
      filePath: 'source/index.ts',
      line: 3,
      character: 15,
      symbol: 'keysOf',
    })
    if (def.isError) {
      throw new Error(`definition failed: ${def.text}`)
    }
    expect(def.text).toContain('utilities.ts')
    expect(def.text).toContain('export const keysOf')

    const hover = await service.query({
      workspacePath: ws,
      operation: 'hover',
      filePath: 'source/index.ts',
      symbol: 'keysOf',
    })
    expect(hover.isError).not.toBe(true)
    expect(hover.text.toLowerCase()).toMatch(/keysof|function|\(\)/)
  }, 60_000)

  it('TypeScript: write diagnostics report introduced errors and confirm resolution', async () => {
    const ws = workspace('ts-diff')
    writeFileSync(path.join(ws, 'index.ts'), 'export const value: number = 1\n')
    ensureTypeScriptServer(ws)
    const service = svc()

    const warm = await service.query({
      workspacePath: ws,
      operation: 'diagnostics',
      filePath: 'index.ts',
    })
    expect(warm.isError).not.toBe(true)

    const introduced = await service.notifyFileChanged({
      workspacePath: ws,
      filePath: 'index.ts',
      content: 'export const value: number = "oops"\n',
    })
    expect(introduced.diagnosticsPending).not.toBe(true)
    expect(introduced.introduced ?? 0).toBeGreaterThan(0)
    expect(introduced.diagnosticsText).toContain('[LSP new errors]')
    expect(introduced.diagnosticsText).toMatch(/string|number|assignable/i)

    const resolved = await service.notifyFileChanged({
      workspacePath: ws,
      filePath: 'index.ts',
      content: 'export const value: number = 1\n',
    })
    expect(resolved.resolvedCount ?? 0).toBeGreaterThan(0)
    expect(resolved.diagnosticsText).toContain('[LSP resolved]')
    expect(resolved.introduced ?? 0).toBe(0)
  }, 60_000)

  it('Python: diagnostics appear after introducing a type error', async () => {
    const ws = workspace('py')
    writeFileSync(path.join(ws, 'main.py'), 'def ok() -> int:\n    return 1\n')
    const service = svc()
    const clean = await service.query({
      workspacePath: ws,
      operation: 'diagnostics',
      filePath: 'main.py',
    })
    expect(clean.text).not.toContain('not ready yet')

    const notify = await service.notifyFileChanged({
      workspacePath: ws,
      filePath: 'main.py',
      content: 'def ok() -> int:\n    return "nope"\n',
    })
    const followUp =
      notify.diagnosticsText ??
      (
        await service.query({
          workspacePath: ws,
          operation: 'diagnostics',
          filePath: 'main.py',
        })
      ).text
    expect(followUp).toMatch(/error|incompatible|str|int/i)
    expect(followUp).not.toContain('not ready yet')
  }, 60_000)

  it('Go: workspace symbols find exported names', async () => {
    const ws = workspace('go')
    writeFileSync(path.join(ws, 'go.mod'), 'module example.com/smoke\n\ngo 1.22\n')
    writeFileSync(
      path.join(ws, 'main.go'),
      'package main\n\nfunc HelloCairn() string { return "hi" }\n\nfunc main() { _ = HelloCairn() }\n',
    )
    const service = svc()
    const symbols = await service.query({
      workspacePath: ws,
      operation: 'symbols',
      filePath: 'main.go',
      query: 'HelloCairn',
    })
    expect(symbols.text).toContain('HelloCairn')
  }, 60_000)

  it('Rust: symbol hover on struct name', async () => {
    const ws = workspace('rs')
    mkdirSync(path.join(ws, 'src'), { recursive: true })
    writeFileSync(
      path.join(ws, 'Cargo.toml'),
      '[package]\nname = "smoke"\nversion = "0.1.0"\nedition = "2021"\n',
    )
    writeFileSync(path.join(ws, 'src/lib.rs'), 'pub struct Buffer {\n    pub data: Vec<u8>,\n}\n')
    const service = svc()
    const hover = await service.query({
      workspacePath: ws,
      operation: 'hover',
      filePath: 'src/lib.rs',
      symbol: 'Buffer',
    })
    expect(hover.isError).not.toBe(true)
    expect(hover.text).toMatch(/struct Buffer|Buffer/)
  }, 90_000)

  it('C: go-to-definition on function declaration', async () => {
    const ws = workspace('c')
    writeFileSync(
      path.join(ws, 'main.c'),
      '#include <stdio.h>\nstatic int add(int a, int b) { return a + b; }\nint main() { return add(1, 2); }\n',
    )
    const service = svc()
    const def = await service.query({
      workspacePath: ws,
      operation: 'definition',
      filePath: 'main.c',
      symbol: 'add',
    })
    if (!def.available || def.text.includes('No LSP server found')) {
      expect.soft(def.text).toContain('No LSP server found')
      return
    }
    expect(def.isError).not.toBe(true)
    expect(def.text).toContain('main.c')
    expect(def.text).toMatch(/add/)
  }, 60_000)
})
