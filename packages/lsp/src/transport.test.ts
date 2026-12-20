import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LspJsonRpcTransport, shouldSpawnLanguageServerInShell } from './transport.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-lsp-transport-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function writeServer(dir: string): string {
  const script = path.join(dir, 'mock-transport.mjs')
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
    process.stderr.write('mock stderr\\n');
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
        if (req.method === 'error/no-message') {
          send({ jsonrpc: '2.0', id: req.id, error: { code: -32000 } });
        } else if (req.method === 'error/with-message') {
          send({ jsonrpc: '2.0', id: req.id, error: { code: -32001, message: 'boom' } });
        } else if (req.method === 'unknown-id') {
          send({ jsonrpc: '2.0', id: 99999, result: 'ignored' });
          send({ jsonrpc: '2.0', id: req.id, result: 'ok' });
        } else if (req.method === 'no-method') {
          send({ jsonrpc: '2.0' });
          send({ jsonrpc: '2.0', id: req.id, result: 'ok' });
        } else if (req.method === 'malformed-header') {
          process.stdout.write('Bad-Header\\r\\n\\r\\n');
          const bad = Buffer.from('{bad', 'utf8');
          process.stdout.write('Content-Length: ' + bad.length + '\\r\\n\\r\\n' + bad.toString('utf8'));
          send({ jsonrpc: '2.0', id: req.id, result: 'ok' });
        } else if (req.method === 'notification') {
          send({ jsonrpc: '2.0', method: 'custom/note', params: { x: 1 } });
          send({ jsonrpc: '2.0', id: req.id, result: 'ok' });
        } else if (req.method === 'partial-frame') {
          const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: 'ok' }), 'utf8');
          const head = Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n', 'ascii');
          const full = Buffer.concat([head, body]);
          process.stdout.write(full.subarray(0, head.length + 3));
          setTimeout(() => process.stdout.write(full.subarray(head.length + 3)), 5);
        } else if (req.method === 'stderr') {
          process.stderr.write('more noise\\n');
          send({ jsonrpc: '2.0', id: req.id, result: 'ok' });
        } else if (req.method === 'slow/never') {
          // Intentionally never respond.
        } else if (req.method === 'notify') {
          // Notification without response.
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

describe('shouldSpawnLanguageServerInShell', () => {
  it('enables shell only for Windows cmd or bat entrypoints', () => {
    expect(shouldSpawnLanguageServerInShell('win32', 'C:\\tools\\lsp.cmd')).toBe(true)
    expect(shouldSpawnLanguageServerInShell('win32', '/usr/bin/gopls')).toBe(false)
    expect(shouldSpawnLanguageServerInShell('linux', 'typescript-language-server.cmd')).toBe(false)
  })
})

describe('LspJsonRpcTransport edge cases', () => {
  it('handles JSON-RPC errors, notifications, malformed frames, and close cleanup', async () => {
    const dir = tempDir()
    const script = writeServer(dir)
    const transport = new LspJsonRpcTransport({
      command: process.execPath,
      args: [script],
      cwd: dir,
    })
    const notifications: [string, unknown][] = []
    const off = transport.onNotification((method, params) => notifications.push([method, params]))

    await expect(transport.request('error/no-message')).rejects.toThrow(/LSP error -32000/)
    await expect(transport.request('error/with-message')).rejects.toThrow('boom')
    await expect(transport.request('unknown-id')).resolves.toBe('ok')
    await expect(transport.request('no-method')).resolves.toBe('ok')
    await expect(transport.request('malformed-header')).resolves.toBe('ok')
    await expect(transport.request('partial-frame')).resolves.toBe('ok')
    await expect(transport.request('notification')).resolves.toBe('ok')
    expect(notifications).toEqual([['custom/note', { x: 1 }]])
    await expect(transport.request('stderr')).resolves.toBe('ok')
    off()

    transport.notify('notify')
    await expect(transport.request('slow/never', {}, 30)).rejects.toThrow(/timed out/)

    const pending = transport.request('slow/never', {}, 5_000)
    transport.close()
    await expect(pending).rejects.toThrow('LSP transport closed')
    transport.close()
    transport.notify('ignored')
    await expect(transport.request('ignored')).rejects.toThrow(/closed before/)
    expect(transport.isClosed).toBe(true)
  })

  it('fires onExit when the language server process terminates', async () => {
    const dir = tempDir()
    let resolveExit!: (code: number | null) => void
    const exited = new Promise<number | null>((resolve) => {
      resolveExit = resolve
    })
    const transport = new LspJsonRpcTransport({
      command: process.execPath,
      args: ['-e', 'process.exit(4)'],
      cwd: dir,
      onExit: (code) => {
        resolveExit(code)
      },
    })
    await expect(exited).resolves.toBe(4)
    transport.close()
  })

  it('reports spawn errors, supports default options, and stringifies non-Error events', async () => {
    const dir = tempDir()
    const missing = path.join(dir, 'missing-lsp-binary')
    const failing = new LspJsonRpcTransport({ command: missing, cwd: dir })
    await expect(failing.request('initialize', {}, 2_000)).rejects.toThrow()
    failing.close()

    // Omitting args/env exercises the defaults; close immediately cleans up the child.
    const defaulted = new LspJsonRpcTransport({ command: process.execPath, cwd: dir })
    defaulted.close()

    const transport = new LspJsonRpcTransport({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      cwd: dir,
      env: process.env,
    })
    const child = (
      transport as unknown as { child: { emit: (event: string, ...args: unknown[]) => void } }
    ).child
    const pending = transport.request('never', {}, 2_000)
    child.emit('error', 'string failure')
    await expect(pending).rejects.toThrow('string failure')
    transport.close()
  })

  it('consumes asynchronous stdin errors after the server closes its pipe', async () => {
    const dir = tempDir()
    const transport = new LspJsonRpcTransport({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      cwd: dir,
    })
    const stdin = (
      transport as unknown as {
        child: { stdin: { emit: (event: string, ...args: unknown[]) => boolean } }
      }
    ).child.stdin
    expect(() =>
      stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })),
    ).not.toThrow()
    transport.close()
  })
})
