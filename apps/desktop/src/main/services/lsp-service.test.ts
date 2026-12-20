import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLspService } from './lsp-service.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-lsp-service-'))
  dirs.push(dir)
  return dir
}

function writeMockLsp(dir: string): string {
  const script = path.join(dir, 'mock-lsp.mjs')
  writeFileSync(
    script,
    `
    let buf = Buffer.alloc(0);
    const sep = Buffer.from('\\r\\n\\r\\n', 'ascii');
    function send(msg) {
      const body = Buffer.from(JSON.stringify(msg), 'utf8');
      const head = Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n', 'ascii');
      process.stdout.write(Buffer.concat([head, body]));
    }
    function diag(line, severity, message, source) {
      return {
        range: { start: { line, character: 0 }, end: { line, character: 3 } },
        severity,
        message,
        ...(source ? { source } : {}),
      };
    }
    process.stderr.write('mock lsp ready\\n');
    process.stdin.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        const i = buf.indexOf(sep);
        if (i === -1) return;
        const m = /Content-Length:\\s*(\\d+)/i.exec(buf.subarray(0, i).toString('ascii'));
        const len = Number(m[1]);
        const start = i + sep.length;
        if (buf.length < start + len) return;
        const req = JSON.parse(buf.subarray(start, start + len).toString('utf8'));
        buf = buf.subarray(start + len);
        const p = req.params ?? {};
        if (req.method === 'initialize') {
          send({ jsonrpc: '2.0', id: req.id, result: { capabilities: {} } });
        } else if (req.method === 'textDocument/didSave') {
          // Save is a hint only; didChange already published diagnostics for the new text.
        } else if (req.method === 'textDocument/didOpen' || req.method === 'textDocument/didChange') {
          const text = p.textDocument?.text ?? p.contentChanges?.[0]?.text ?? '';
          const uri = p.textDocument?.uri;
          if (!uri) continue;
          const diagnostics = [];
          if (text.includes('DIAG')) {
            diagnostics.push(diag(text.includes('SHIFT') ? 9 : 0, 1, 'Error with source', 'mock'));
            diagnostics.push(diag(1, 2, 'Warning no source'));
          }
          if (text.includes('BAD')) {
            diagnostics.push({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, message: 'Unexpected BAD' });
          }
          if (text.includes('MANY')) {
            diagnostics.push(diag(0, 1, 'E1', 's'), diag(1, 2, 'W1'), diag(2, 4, 'H1', 's'), diag(3, 3, 'I1'));
          }
          if (text.includes('SILENT')) continue;
          if (text.includes('CROSS') && /a\\.ts$/.test(uri)) {
            const otherUri = uri.slice(0, -4) + 'b.ts';
            send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: otherUri, diagnostics: [diag(2, 1, 'Broken export affects b', 'mock')] } });
          }
          send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
        } else if (req.method === 'textDocument/typeDefinition' || req.method === 'textDocument/declaration') {
          send({ jsonrpc: '2.0', id: req.id, result: null });
        } else if (req.method === 'textDocument/definition') {
          const line = p.position?.line ?? 0;
          const uri = p.textDocument.uri;
          if (uri.includes('stuck.ts')) {
            send({ jsonrpc: '2.0', id: req.id, result: { uri, range: { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } } } });
          } else if (uri.includes('follow.ts') && line === 1) {
            send({ jsonrpc: '2.0', id: req.id, result: { uri, range: { start: { line: 0, character: 9 }, end: { line: 0, character: 15 } } } });
          } else if (uri.includes('lib.ts')) {
            send({ jsonrpc: '2.0', id: req.id, result: { uri, range: { start: { line: 0, character: 17 }, end: { line: 0, character: 23 } } } });
          } else if (line === 96) {
            send({ jsonrpc: '2.0', id: req.id, result: { uri: 'file:///outside/other.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } });
          } else if (line === 97) {
            send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Definition exploded' } });
          } else if (line === 98) {
            send({ jsonrpc: '2.0', id: req.id, result: null });
          } else if (line === 99) {
            send({ jsonrpc: '2.0', id: req.id, result: [
              { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
              { uri, range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } } },
            ] });
          } else {
            send({ jsonrpc: '2.0', id: req.id, result: { uri, range: { start: { line: 1, character: 4 }, end: { line: 1, character: 8 } } } });
          }
        } else if (req.method === 'textDocument/references') {
          const uri = p.textDocument.uri;
          send({ jsonrpc: '2.0', id: req.id, result: [
            { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
            { uri, range: { start: { line: 2, character: 3 }, end: { line: 2, character: 4 } } },
          ] });
        } else if (req.method === 'textDocument/hover') {
          const line = p.position?.line ?? 0;
          const uri = p.textDocument?.uri ?? '';
          if (line === 97) send({ jsonrpc: '2.0', id: req.id, result: null });
          else if (uri.includes('follow.ts') && line === 1) {
            send({ jsonrpc: '2.0', id: req.id, result: { contents: { kind: 'markdown', value: 'import keysOf' } } });
          } else if (uri.includes('lib.ts')) {
            send({ jsonrpc: '2.0', id: req.id, result: { contents: { kind: 'markdown', value: 'const keysOf: () => void' } } });
          } else send({ jsonrpc: '2.0', id: req.id, result: { contents: { kind: 'markdown', value: 'const value: number' } } });
        } else if (req.method === 'textDocument/documentSymbol') {
          const uri = p.textDocument.uri;
          send({ jsonrpc: '2.0', id: req.id, result: [
            {
              name: 'Foo',
              kind: 12,
              range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
              selectionRange: { start: { line: 0, character: 4 }, end: { line: 0, character: 7 } },
              children: [
                { name: 'bar', kind: 13, range: { start: { line: 2, character: 2 }, end: { line: 2, character: 5 } } },
              ],
            },
            {
              name: 'External',
              kind: 5,
              location: { uri, range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } } },
              containerName: 'mod',
            },
          ] });
        } else if (req.method === 'workspace/symbol') {
          if (p.query === 'none') {
            send({ jsonrpc: '2.0', id: req.id, result: [] });
          } else if (p.query === 'many') {
            send({ jsonrpc: '2.0', id: req.id, result: [
              { name: 'One', kind: 13, location: { uri: 'file:///ws/a.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }, containerName: 'C' },
              { name: 'Two', kind: 13, location: { uri: '', range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } } } },
            ] });
          } else if (p.query === '__crash__') {
            process.exit(2);
          } else {
            send({ jsonrpc: '2.0', id: req.id, result: [
              { name: 'WsSym', kind: 13, location: { uri: 'file:///ws/a.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } },
            ] });
          }
        } else if (req.method === 'shutdown') {
          send({ jsonrpc: '2.0', id: req.id, result: null });
        } else if (req.method === 'exit') {
          process.exit(0);
        }
      }
    });
    `,
  )
  return script
}

function mockDetect(script: string) {
  return () => ({
    languageGroup: 'typescript',
    languageId: 'typescript',
    displayName: 'mock-ts',
    command: process.execPath,
    args: [script],
  })
}

function testLspService(
  overrides?: Parameters<typeof createLspService>[0],
): ReturnType<typeof createLspService> {
  return createLspService({
    diagnosticWaitMs: 80,
    diagnosticSettleMs: 200,
    diagnosticQuerySettleMs: 300,
    indexWaitMs: 150,
    ...overrides,
  })
}

afterEach(() => {
  // Windows 上子进程刚退出时临时目录可能仍被占用，短暂重试删除。
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('createLspService', () => {
  it('reuses instances per (workspace, language), isolates worktrees, and notifies active servers', async () => {
    const root = tempDir()
    const wt1 = path.join(root, 'wt1')
    const wt2 = path.join(root, 'wt2')
    mkdirSync(wt1)
    mkdirSync(wt2)
    writeFileSync(path.join(wt1, 'a.ts'), 'export const a = 1\nexport const b = a\n')
    writeFileSync(path.join(wt2, 'a.ts'), 'export const a = 2\nexport const b = a\n')
    const script = writeMockLsp(root)

    const svc = testLspService({ detect: mockDetect(script) })

    // Cold notifyFileChanged must NOT spawn an LSP instance.
    expect(
      await svc.notifyFileChanged({ workspacePath: wt1, filePath: 'a.ts', content: 'BAD' }),
    ).toEqual({})
    expect(svc.activeCount()).toBe(0)

    // Query in wt1 starts 1 instance and reuses it.
    const def1 = await svc.query({
      workspacePath: wt1,
      operation: 'definition',
      filePath: 'a.ts',
      line: 2,
      character: 18,
    })
    expect(def1.available).toBe(true)
    expect(def1.text).toContain('a.ts:2:5')
    expect(def1.text).toContain('export const b')
    expect(svc.activeCount()).toBe(1)

    const reused = await svc.query({
      workspacePath: wt1,
      operation: 'definition',
      filePath: 'a.ts',
      line: 2,
      character: 18,
    })
    expect(reused.text).toContain('a.ts:2:5')
    expect(svc.activeCount()).toBe(1)

    // Query in wt2 starts a separate isolated instance.
    const def2 = await svc.query({
      workspacePath: wt2,
      operation: 'definition',
      filePath: 'a.ts',
      line: 2,
      character: 18,
    })
    expect(def2.available).toBe(true)
    expect(svc.activeCount()).toBe(2)

    // Now notifyFileChanged on active wt1 returns error diagnostics.
    const notify = await svc.notifyFileChanged({
      workspacePath: wt1,
      filePath: 'a.ts',
      content: 'BAD code',
    })
    expect(notify.diagnosticsText).toContain('ERROR a.ts:1:1 Unexpected BAD')

    // Rejects outside-workspace path.
    const outside = await svc.query({
      workspacePath: wt1,
      operation: 'hover',
      filePath: '../wt2/a.ts',
      line: 1,
      character: 1,
    })
    expect(outside.available).toBe(false)
    expect(outside.isError).toBe(true)

    await svc.disposeAll()
    expect(svc.activeCount()).toBe(0)
  })

  it('disables LSP in safe mode and falls back when no server is detected', async () => {
    const root = tempDir()
    const safeSvc = createLspService({ safeMode: () => true })
    expect(
      await safeSvc.query({
        workspacePath: root,
        operation: 'hover',
        filePath: 'a.ts',
        line: 1,
        character: 1,
      }),
    ).toMatchObject({ available: false, text: expect.stringContaining('safe mode') })
    await safeSvc.disposeAll()

    const missingSvc = createLspService({ detect: () => undefined })
    expect(
      await missingSvc.query({
        workspacePath: root,
        operation: 'hover',
        filePath: 'a.ts',
        line: 1,
        character: 1,
      }),
    ).toMatchObject({ available: false, text: expect.stringContaining('No LSP server found') })
    await missingSvc.disposeAll()
  })

  it('supports all query operations, formatting limits, and query failures', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'package.json'), '{"name":"fixture"}')
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\nexport const b = a\n')
    writeFileSync(path.join(wt, 'diag.ts'), 'DIAG\n')
    writeFileSync(path.join(wt, 'many.ts'), 'MANY\n')
    writeFileSync(path.join(wt, 'clean.ts'), 'const clean = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({ detect: mockDetect(script) })
    try {
      const refs = await svc.query({
        workspacePath: wt,
        operation: 'references',
        filePath: 'a.ts',
        line: 2,
        character: 2,
        limit: 1,
      })
      expect(refs.text).toContain('a.ts:1:1')
      expect(refs.text).toContain('... (1 more omitted)')

      // Default line, character, and limit values.
      const hover = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        line: 1,
        character: 1,
      })
      expect(hover.text).toBe('const value: number')
      const noHover = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        line: 98,
        character: 1,
      })
      expect(noHover.text).toBe('No hover information available.')

      const diagnostics = await svc.query({
        workspacePath: wt,
        operation: 'diagnostics',
        filePath: 'diag.ts',
      })
      expect(diagnostics.text).toContain('ERROR diag.ts:1:1 [mock] Error with source')
      expect(diagnostics.text).toContain('WARNING diag.ts:2:1 Warning no source')
      const limitedDiagnostics = await svc.query({
        workspacePath: wt,
        operation: 'diagnostics',
        filePath: 'many.ts',
        limit: 1,
      })
      expect(limitedDiagnostics.text).toContain('... (3 more omitted)')
      const cleanDiagnostics = await svc.query({
        workspacePath: wt,
        operation: 'diagnostics',
        filePath: 'clean.ts',
      })
      expect(cleanDiagnostics.text).toBe('No diagnostics for clean.ts.')

      const documentSymbols = await svc.query({
        workspacePath: wt,
        operation: 'symbols',
        filePath: 'a.ts',
      })
      expect(documentSymbols.text).toBe(
        ['Foo — a.ts:1:5', 'bar (Foo) — a.ts:3:3', 'External (mod) — a.ts:2:2'].join('\n'),
      )
      const workspaceSymbols = await svc.query({
        workspacePath: wt,
        operation: 'symbols',
        filePath: 'a.ts',
        query: 'many',
        limit: 2,
      })
      expect(workspaceSymbols.text).toContain('One (C) — ')
      expect(workspaceSymbols.text).toContain('Two — 2:1')
      const limitedSymbols = await svc.query({
        workspacePath: wt,
        operation: 'symbols',
        filePath: 'a.ts',
        query: 'many',
        limit: 1,
      })
      expect(limitedSymbols.text).toContain('... (1 more omitted)')
      const noSymbols = await svc.query({
        workspacePath: wt,
        operation: 'symbols',
        filePath: 'a.ts',
        query: 'none',
      })
      expect(noSymbols.text).toBe('No symbols found.')

      const rootSymbols = await svc.query({
        workspacePath: wt,
        operation: 'symbols',
        filePath: '.',
        language: 'typescript',
        query: 'WsSym',
      })
      expect(rootSymbols.available).toBe(true)
      expect(rootSymbols.text).toContain('WsSym')

      const failed = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        line: 98,
        character: 1,
      })
      expect(failed).toMatchObject({ available: true, serverName: 'mock-ts', isError: true })
      expect(failed.text).toContain('Definition exploded')
      const emptyLocations = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        line: 99,
        character: 1,
      })
      expect(emptyLocations.text).toMatch(/No locations found|still be indexing/)

      const needsPosition = await svc.query({
        workspacePath: wt,
        operation: 'references',
        filePath: 'a.ts',
      })
      expect(needsPosition.isError).toBe(true)
      expect(needsPosition.text).toContain('symbol')
      const limitedLocations = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        line: 100,
        character: 1,
        limit: 1,
      })
      expect(limitedLocations.text).toContain('... (1 more omitted)')
      const outsideLocation = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        line: 97,
        character: 1,
      })
      expect(outsideLocation.text).toContain('outside')
      expect(outsideLocation.text).toContain('other.ts:1:1')

      writeFileSync(
        path.join(wt, 'lib.ts'),
        'export const Foo = 1\nexport const keysOf = () => []\n',
      )
      writeFileSync(
        path.join(wt, 'importer.ts'),
        "import { Foo } from './lib'\nexport const use = Foo\n",
      )
      writeFileSync(
        path.join(wt, 'follow.ts'),
        "import { keysOf } from './lib.ts'\nconst names = keysOf({ id: 1 })\n",
      )
      const followedDef = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'follow.ts',
        line: 2,
        character: 15,
      })
      expect(followedDef.isError).not.toBe(true)
      expect(followedDef.text).toContain('lib.ts')
      expect(followedDef.text).not.toMatch(/follow\\.ts:1:9/)

      writeFileSync(
        path.join(wt, 'stuck.ts'),
        "import { ghost } from './missing-module.ts'\nghost()\n",
      )
      const stuckDef = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'stuck.ts',
        line: 2,
        character: 3,
      })
      expect(stuckDef.text).toMatch(/indexing|No locations/)

      const followedHover = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'follow.ts',
        line: 2,
        character: 15,
        symbol: 'keysOf',
      })
      expect(followedHover.isError).not.toBe(true)
      expect(followedHover.text).toContain('keysOf')
      expect(followedHover.text).not.toMatch(/^import keysOf$/m)
      const importedSymbol = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'importer.ts',
        symbol: 'Foo',
      })
      expect(importedSymbol.isError).not.toBe(true)
      expect(importedSymbol.text).toContain('lib.ts')

      const bySymbol = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        symbol: 'Foo',
      })
      expect(bySymbol.isError).not.toBe(true)
      expect(bySymbol.text).toContain('a.ts:')

      const missingSymbol = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        symbol: 'DefinitelyMissingSymbol',
      })
      expect(missingSymbol.isError).toBe(true)

      const symbolWithLineFallback = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        symbol: 'DefinitelyMissingSymbol',
        line: 2,
        character: 3,
      })
      expect(symbolWithLineFallback.isError).not.toBe(true)
      expect(symbolWithLineFallback.text).toContain('const value')

      // Unreadable file content does not prevent the query.
      const missingFile = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'missing.ts',
        line: 1,
        character: 1,
      })
      expect(missingFile.available).toBe(true)
      expect(missingFile.text).toBe('const value: number')

      const missingDiagnostics = await svc.query({
        workspacePath: wt,
        operation: 'diagnostics',
        filePath: 'missing.ts',
      })
      expect(missingDiagnostics.text).toContain('not ready yet')
      const unsupportedLanguage = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'notes.md',
        line: 1,
        character: 1,
      })
      expect(unsupportedLanguage.available).toBe(true)
    } finally {
      await svc.disposeAll()
    }
  })

  it('marks empty definition results as indexing while the server is still warming up', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({
      detect: mockDetect(script),
      indexWaitMs: 400,
      now: () => 5_000,
    })
    try {
      const pending = await svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        line: 99,
        character: 1,
      })
      expect(pending.text).toContain('still be indexing')
    } finally {
      await svc.disposeAll()
    }
  }, 10_000)

  it('marks empty symbol queries as indexing while the server is still warming up', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({
      detect: mockDetect(script),
      indexWaitMs: 400,
      now: () => 5_000,
    })
    try {
      const pending = await svc.query({
        workspacePath: wt,
        operation: 'symbols',
        filePath: 'a.ts',
        query: 'none',
      })
      expect(pending.text).toContain('not ready yet')
    } finally {
      await svc.disposeAll()
    }
  })

  it('marks empty hover results as indexing while the server is still warming up', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({
      detect: mockDetect(script),
      indexWaitMs: 400,
      now: () => 5_000,
    })
    try {
      const pending = await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        line: 98,
        character: 1,
      })
      expect(pending.text).toContain('not ready yet')
    } finally {
      await svc.disposeAll()
    }
  })

  it('handles disposal, invalid notification paths, and clean or failing diagnostics', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)

    const safeSvc = createLspService({ safeMode: () => true, detect: mockDetect(script) })
    expect(
      await safeSvc.notifyFileChanged({ workspacePath: wt, filePath: 'a.ts', content: 'BAD' }),
    ).toEqual({})
    await safeSvc.disposeAll()

    const svc = testLspService({ detect: mockDetect(script) })
    expect(
      await svc.notifyFileChanged({ workspacePath: wt, filePath: '../outside.ts', content: 'BAD' }),
    ).toEqual({})
    expect(
      await svc.notifyFileChanged({ workspacePath: wt, filePath: 'notes.md', content: 'BAD' }),
    ).toEqual({})
    expect(
      await svc.notifyFileChanged({ workspacePath: wt, filePath: 'a.ts', content: 'BAD' }),
    ).toEqual({})

    const started = await svc.query({
      workspacePath: wt,
      operation: 'definition',
      filePath: 'a.ts',
      line: 2,
      character: 18,
    })
    expect(started.available).toBe(true)
    const cleanNotify = await svc.notifyFileChanged({
      workspacePath: wt,
      filePath: 'a.ts',
      content: 'export const a = 1\n',
    })
    expect(cleanNotify.diagnosticsText).toBeUndefined()
    expect(cleanNotify.diagnosticsPending).not.toBe(true)
    const bad = await svc.notifyFileChanged({
      workspacePath: wt,
      filePath: 'a.ts',
      content: 'BAD code',
    })
    expect(bad.diagnosticsText).toContain('ERROR a.ts:1:1 Unexpected BAD')

    await svc.disposeAll()
    expect(
      await svc.notifyFileChanged({ workspacePath: wt, filePath: 'a.ts', content: 'BAD' }),
    ).toEqual({})
    const disposed = await svc.query({
      workspacePath: wt,
      operation: 'hover',
      filePath: 'a.ts',
      line: 1,
      character: 1,
    })
    expect(disposed.available).toBe(false)
    expect(disposed.text).toContain('LSP service is shut down')
  })

  it('reports init failures, circuits repeated crashes, and drops crashed active servers', async () => {
    const root = tempDir()
    const crashScript = path.join(root, 'crash-lsp.mjs')
    writeFileSync(crashScript, 'process.exit(0)\n')
    const flaky = createLspService({
      initTimeoutMs: 2_000,
      detect: () => ({
        languageGroup: 'typescript',
        languageId: 'typescript',
        displayName: 'crash-ts',
        command: process.execPath,
        args: [crashScript],
      }),
    })
    for (let i = 0; i < 3; i += 1) {
      const result = await flaky.query({
        workspacePath: root,
        operation: 'hover',
        filePath: 'a.ts',
        line: 1,
        character: 1,
      })
      expect(result.available).toBe(false)
      expect(result.text).toContain('Failed to initialize LSP server (crash-ts)')
    }
    const blocked = await flaky.query({
      workspacePath: root,
      operation: 'hover',
      filePath: 'a.ts',
      line: 1,
      character: 1,
    })
    expect(blocked.available).toBe(false)
    expect(blocked.text).toContain('crashed repeatedly; temporarily disabled')
    await flaky.disposeAll()

    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({ detect: mockDetect(script) })
    const first = await svc.query({
      workspacePath: wt,
      operation: 'definition',
      filePath: 'a.ts',
      line: 2,
      character: 18,
    })
    expect(first.available).toBe(true)
    expect(svc.activeCount()).toBe(1)

    const crashed = await svc.query({
      workspacePath: wt,
      operation: 'symbols',
      filePath: 'a.ts',
      line: 1,
      character: 1,
      query: '__crash__',
    })
    expect(crashed.available).toBe(true)
    expect(crashed.isError).toBe(true)
    expect(crashed.text).toMatch(/exited/)
    expect(svc.activeCount()).toBe(0)

    const restarted = await svc.query({
      workspacePath: wt,
      operation: 'hover',
      filePath: 'a.ts',
      line: 1,
      character: 1,
    })
    expect(restarted.available).toBe(true)
    expect(svc.activeCount()).toBe(1)
    await svc.disposeAll()
  }, 15_000)

  it('coalesces concurrent starts and reaps idle instances', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\nexport const b = a\n')
    const script = writeMockLsp(root)
    const svc = testLspService({ idleTtlMs: 50, detect: mockDetect(script) })
    const [definition, hover] = await Promise.all([
      svc.query({
        workspacePath: wt,
        operation: 'definition',
        filePath: 'a.ts',
        line: 2,
        character: 18,
      }),
      svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        line: 1,
        character: 1,
      }),
    ])
    expect(definition.available).toBe(true)
    expect(hover.available).toBe(true)
    expect(svc.activeCount()).toBe(1)

    const reused = await svc.query({
      workspacePath: wt,
      operation: 'definition',
      filePath: 'a.ts',
      line: 2,
      character: 18,
    })
    expect(reused.text).toContain('a.ts:2:5')
    expect(svc.activeCount()).toBe(1)

    await vi.waitFor(() => expect(svc.activeCount()).toBe(0), { timeout: 3_000, interval: 50 })
    // Give the background shutdown sent by the reaper time to exit the child process.
    await new Promise((resolve) => setTimeout(resolve, 300))
    await svc.disposeAll()
  })
})

describe('M13-06 write diagnostics diff', () => {
  it('reports introduced, pre-existing, resolved and combined edits across line shifts', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({ detect: mockDetect(script), autoStartOnEdit: () => true })
    try {
      const introduced = await svc.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'DIAG\n',
      })
      expect(introduced.introduced).toBe(1)
      expect(introduced.resolvedCount).toBe(0)
      expect(introduced.preExistingCount).toBe(0)
      expect(introduced.diagnosticsText).toContain('[LSP new errors]')
      expect(introduced.diagnosticsText).toContain('ERROR a.ts:1:1 [mock] Error with source')
      expect(introduced.diagnosticsText).not.toContain('Warning no source')

      const shifted = await svc.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: '\n\n\nDIAG SHIFT\n',
      })
      expect(shifted.introduced).toBe(0)
      expect(shifted.resolvedCount).toBe(0)
      expect(shifted.preExistingCount).toBe(1)
      expect(shifted.diagnosticsText).toContain('[LSP pre-existing]')
      expect(shifted.diagnosticsText).not.toContain('[LSP new errors]')

      const resolved = await svc.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'const clean = 1\n',
      })
      expect(resolved.introduced).toBe(0)
      expect(resolved.resolvedCount).toBe(1)
      expect(resolved.preExistingCount).toBe(0)
      expect(resolved.diagnosticsText).toContain('[LSP resolved]')
      expect(resolved.diagnosticsText).not.toContain('[LSP new errors]')

      await svc.notifyFileChanged({ workspacePath: wt, filePath: 'a.ts', content: 'BAD\n' })
      const both = await svc.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'DIAG\n',
      })
      expect(both.introduced).toBe(1)
      expect(both.resolvedCount).toBe(1)
      expect(both.preExistingCount).toBe(0)
      expect(both.diagnosticsText).toContain('[LSP new errors]')
      expect(both.diagnosticsText).toContain('[LSP resolved]')
    } finally {
      await svc.disposeAll()
    }
  }, 15_000)

  it('returns diagnosticsPending when no newer publish arrives in time', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({
      detect: mockDetect(script),
      autoStartOnEdit: () => true,
      notifyWaitMs: 120,
    })
    try {
      await svc.query({
        workspacePath: wt,
        operation: 'hover',
        filePath: 'a.ts',
        line: 1,
        character: 1,
      })
      const started = Date.now()
      const pending = await svc.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'SILENT',
      })
      expect(pending).toEqual({ diagnosticsPending: true })
      expect(Date.now() - started).toBeLessThan(2_000)
    } finally {
      await svc.disposeAll()
    }
  })

  it('summarizes newly introduced errors in related open files', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    writeFileSync(path.join(wt, 'b.ts'), 'export const b = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({ detect: mockDetect(script) })
    try {
      for (const filePath of ['a.ts', 'b.ts']) {
        await svc.query({
          workspacePath: wt,
          operation: 'hover',
          filePath,
          line: 1,
          character: 1,
        })
      }
      const result = await svc.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'CROSS',
      })
      expect(result.introduced).toBe(0)
      expect(result.related).toEqual([
        {
          filePath: path.join(wt, 'b.ts'),
          line: 3,
          character: 1,
          message: 'Broken export affects b',
          source: 'mock',
        },
      ])
      expect(result.diagnosticsText).toContain('[LSP new errors in related files]')
      expect(result.diagnosticsText).toContain('b.ts:3:1 [mock] Broken export affects b')
    } finally {
      await svc.disposeAll()
    }
  })

  it('auto-starts an installed server on edit only when enabled and not in safe mode', async () => {
    const root = tempDir()
    const wt = path.join(root, 'wt')
    mkdirSync(wt)
    writeFileSync(path.join(wt, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)

    const disabled = testLspService({ detect: mockDetect(script) })
    expect(
      await disabled.notifyFileChanged({ workspacePath: wt, filePath: 'a.ts', content: 'BAD' }),
    ).toEqual({})
    expect(disabled.activeCount()).toBe(0)
    await disabled.disposeAll()

    const safe = testLspService({
      detect: mockDetect(script),
      safeMode: () => true,
      autoStartOnEdit: () => true,
    })
    expect(
      await safe.notifyFileChanged({ workspacePath: wt, filePath: 'a.ts', content: 'BAD' }),
    ).toEqual({})
    expect(safe.activeCount()).toBe(0)
    await safe.disposeAll()

    const missingServer = testLspService({
      detect: () => undefined,
      autoStartOnEdit: () => true,
    })
    expect(
      await missingServer.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'BAD',
      }),
    ).toEqual({})
    expect(missingServer.activeCount()).toBe(0)
    await missingServer.disposeAll()

    const enabled = testLspService({ detect: mockDetect(script), autoStartOnEdit: () => true })
    try {
      const result = await enabled.notifyFileChanged({
        workspacePath: wt,
        filePath: 'a.ts',
        content: 'BAD\n',
      })
      expect(enabled.activeCount()).toBe(1)
      expect(result.introduced).toBe(1)
      expect(result.diagnosticsText).toContain('[LSP new errors]')
    } finally {
      await enabled.disposeAll()
    }
    expect(enabled.activeCount()).toBe(0)
  })

  it('caps concurrent on-demand cold starts', async () => {
    const root = tempDir()
    const wt1 = path.join(root, 'wt1')
    const wt2 = path.join(root, 'wt2')
    mkdirSync(wt1)
    mkdirSync(wt2)
    writeFileSync(path.join(wt1, 'a.ts'), 'export const a = 1\n')
    writeFileSync(path.join(wt2, 'a.ts'), 'export const a = 1\n')
    const script = writeMockLsp(root)
    const svc = testLspService({
      detect: mockDetect(script),
      autoStartOnEdit: () => true,
      maxConcurrentStarts: 1,
    })
    try {
      const results = await Promise.all([
        svc.notifyFileChanged({ workspacePath: wt1, filePath: 'a.ts', content: 'BAD\n' }),
        svc.notifyFileChanged({ workspacePath: wt2, filePath: 'a.ts', content: 'BAD\n' }),
      ])
      expect(results.filter((result) => result.diagnosticsText !== undefined)).toHaveLength(1)
      expect(svc.activeCount()).toBe(1)
    } finally {
      await svc.disposeAll()
    }
  })
})
