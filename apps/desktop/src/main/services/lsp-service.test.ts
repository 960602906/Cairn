import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
        if (req.method === 'initialize') {
          send({ jsonrpc: '2.0', id: req.id, result: { capabilities: {} } });
        } else if (req.method === 'textDocument/didChange' || req.method === 'textDocument/didOpen') {
          const text = req.params.textDocument?.text ?? req.params.contentChanges?.[0]?.text ?? '';
          const uri = req.params.textDocument.uri;
          const diags = text.includes('BAD')
            ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, message: 'Unexpected BAD' }]
            : [];
          send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: diags } });
        } else if (req.method === 'textDocument/definition') {
          send({
            jsonrpc: '2.0',
            id: req.id,
            result: { uri: req.params.textDocument.uri, range: { start: { line: 1, character: 4 }, end: { line: 1, character: 8 } } },
          });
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

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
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

    const svc = createLspService({
      diagnosticWaitMs: 80,
      detect: () => ({
        languageGroup: 'typescript',
        languageId: 'typescript',
        displayName: 'mock-ts',
        command: process.execPath,
        args: [script],
      }),
    })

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
    expect(def1).toEqual({ available: true, serverName: 'mock-ts', text: 'a.ts:2:5' })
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
})
