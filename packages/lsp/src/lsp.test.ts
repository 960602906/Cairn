import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectLanguageServer, languageForFile } from './detect.js'
import { LspClient } from './client.js'
import { LspJsonRpcTransport } from './transport.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-lsp-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  // Windows 上子进程刚退出时临时目录可能仍被占用，短暂重试删除。
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('detectLanguageServer', () => {
  it('maps extensions to language groups and prefers local node_modules/.bin', () => {
    expect(languageForFile('src/app.tsx')).toEqual({
      languageGroup: 'typescript',
      languageId: 'typescriptreact',
    })
    expect(languageForFile('main.py')).toEqual({
      languageGroup: 'python',
      languageId: 'python',
    })
    expect(languageForFile('notes.md')).toBeUndefined()

    const localBin = path.join(
      '/repo',
      'node_modules',
      '.bin',
      process.platform === 'win32'
        ? 'typescript-language-server.cmd'
        : 'typescript-language-server',
    )
    const spec = detectLanguageServer('/repo', '/repo/src/index.ts', {
      exists: (p) => p === localBin || p === '/usr/local/bin/typescript-language-server',
      envPath: '/usr/local/bin',
    })
    expect(spec).toMatchObject({
      displayName: 'typescript-language-server',
      command: localBin,
      args: ['--stdio'],
      languageGroup: 'typescript',
      languageId: 'typescript',
    })
  })

  it('falls back to PATH or returns undefined when binary is missing', () => {
    const goBin = path.join('/go/bin', process.platform === 'win32' ? 'gopls.exe' : 'gopls')
    const goSpec = detectLanguageServer('/repo', '/repo/main.go', {
      exists: (p) => p === goBin,
      envPath: '/go/bin',
    })
    expect(goSpec).toMatchObject({ displayName: 'gopls', command: goBin })

    expect(
      detectLanguageServer('/repo', '/repo/main.rs', {
        exists: () => false,
        envPath: '/usr/bin',
      }),
    ).toBeUndefined()
  })
})

describe('LspJsonRpcTransport & LspClient (real stdio child process)', () => {
  it('handles initialize, UTF-8 frames, document sync, queries, diagnostics, and shutdown', async () => {
    const dir = tempDir()
    const serverScript = path.join(dir, 'mock-lsp.mjs')
    const targetFile = path.join(dir, '示例.ts')
    writeFileSync(targetFile, 'export const 中文变量 = 42\n')

    writeFileSync(
      serverScript,
      `
      let buf = Buffer.alloc(0);
      const sep = Buffer.from('\\r\\n\\r\\n', 'ascii');
      function send(msg) {
        const body = Buffer.from(JSON.stringify(msg), 'utf8');
        const head = Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n', 'ascii');
        // Intentionally split write in two chunks to test partial-frame buffering.
        const full = Buffer.concat([head, body]);
        process.stdout.write(full.subarray(0, 7));
        setTimeout(() => process.stdout.write(full.subarray(7)), 5);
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
          } else if (req.method === 'textDocument/didOpen' || req.method === 'textDocument/didChange') {
            const uri = req.params.textDocument.uri;
            send({
              jsonrpc: '2.0',
              method: 'textDocument/publishDiagnostics',
              params: {
                uri,
                diagnostics: [
                  {
                    range: { start: { line: 0, character: 13 }, end: { line: 0, character: 17 } },
                    severity: 1,
                    source: 'ts',
                    message: '类型不匹配：期望 string',
                  },
                ],
              },
            });
          } else if (req.method === 'textDocument/definition') {
            send({
              jsonrpc: '2.0',
              id: req.id,
              result: [
                {
                  targetUri: req.params.textDocument.uri,
                  targetRange: { start: { line: 0, character: 13 }, end: { line: 0, character: 17 } },
                },
              ],
            });
          } else if (req.method === 'textDocument/hover') {
            send({
              jsonrpc: '2.0',
              id: req.id,
              result: { contents: { kind: 'markdown', value: 'const 中文变量: 42' } },
            });
          } else if (req.method === 'textDocument/documentSymbol') {
            send({
              jsonrpc: '2.0',
              id: req.id,
              result: [
                {
                  name: '中文变量',
                  kind: 13,
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 22 } },
                },
              ],
            });
          } else if (req.method === 'shutdown') {
            send({ jsonrpc: '2.0', id: req.id, result: null });
          } else if (req.method === 'exit') {
            process.exit(0);
          } else if (req.method === 'slow/never') {
            // Do not respond to test timeout.
          }
        }
      });
      `,
    )

    const transport = new LspJsonRpcTransport({
      command: process.execPath,
      args: [serverScript],
      cwd: dir,
    })
    const client = new LspClient(transport)
    await client.initialize(dir)

    client.syncDocument(targetFile, 'typescript', 'export const 中文变量 = 42\n')
    await new Promise((r) => setTimeout(r, 80))

    expect(client.getDiagnostics(targetFile)).toEqual([
      {
        filePath: path.resolve(targetFile),
        line: 1,
        character: 14,
        endLine: 1,
        endCharacter: 18,
        severity: 'error',
        source: 'ts',
        message: '类型不匹配：期望 string',
      },
    ])

    const defs = await client.definition(targetFile, 1, 14)
    expect(defs).toHaveLength(1)
    expect(defs[0]?.line).toBe(1)
    expect(defs[0]?.character).toBe(14)

    expect(await client.hover(targetFile, 1, 14)).toBe('const 中文变量: 42')
    expect(await client.documentSymbols(targetFile)).toMatchObject([
      { name: '中文变量', line: 1, character: 1 },
    ])

    await expect(transport.request('slow/never', {}, 60)).rejects.toThrow(/timed out/)

    await client.shutdown()
    expect(client.isClosed).toBe(true)
  })
})
