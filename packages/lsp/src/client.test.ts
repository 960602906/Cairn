import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { LspClient } from './client.js'
import type { LspJsonRpcTransport } from './transport.js'

type NotificationListener = (method: string, params: unknown) => void

function fakeTransport(
  request: (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown> = async () =>
    undefined,
) {
  let listener: NotificationListener | undefined
  const unsubscribe = vi.fn(() => {
    listener = undefined
  })
  const raw = {
    isClosed: false,
    request: vi.fn(request),
    notify: vi.fn(),
    onNotification: vi.fn((cb: NotificationListener) => {
      listener = cb
      return unsubscribe
    }),
    close: vi.fn(),
  }
  return {
    transport: raw as unknown as LspJsonRpcTransport,
    raw,
    unsubscribe,
    emit(method: string, params: unknown) {
      listener?.(method, params)
    },
  }
}

const range = (line: number, character: number, endLine = line, endCharacter = character + 1) => ({
  start: { line, character },
  end: { line: endLine, character: endCharacter },
})

const fileUri = (filePath: string): string => pathToFileURL(path.resolve(filePath)).href

describe('LspClient payload mapping', () => {
  it('normalizes location variants and URI fallbacks', async () => {
    const { transport, raw } = fakeTransport()
    raw.request.mockImplementation(async (method: string) => {
      if (method === 'textDocument/definition') {
        return [
          null,
          42,
          { uri: 'untitled:test', range: range(0, 0) },
          { uri: 'file:///bad%ZZ', range: range(1, 2) },
          {
            targetUri: fileUri('/repo/b.ts'),
            targetRange: range(2, 3),
            targetSelectionRange: range(1, 1),
          },
          { targetUri: fileUri('/repo/c.ts'), targetRange: range(0, 0) },
          { uri: fileUri('/repo/without-range.ts') },
        ]
      }
      if (method === 'textDocument/references') {
        return { uri: fileUri('/repo/ref.ts'), range: range(0, 3) }
      }
      return undefined
    })
    const client = new LspClient(transport)

    const defs = await client.definition('/repo/a.ts', 0, 0)
    expect(defs).toEqual([
      { filePath: 'untitled:test', line: 1, character: 1, endLine: 1, endCharacter: 2 },
      { filePath: 'file:///bad%ZZ', line: 2, character: 3, endLine: 2, endCharacter: 4 },
      {
        filePath: path.resolve('/repo/b.ts'),
        line: 2,
        character: 2,
        endLine: 2,
        endCharacter: 3,
      },
      {
        filePath: path.resolve('/repo/c.ts'),
        line: 1,
        character: 1,
        endLine: 1,
        endCharacter: 2,
      },
    ])
    expect(raw.request).toHaveBeenNthCalledWith(
      1,
      'textDocument/definition',
      {
        textDocument: { uri: fileUri('/repo/a.ts') },
        position: { line: 0, character: 0 },
      },
      5_000,
    )

    // Omitting the timeout exercises the references default-argument branch.
    const refs = await client.references('/repo/a.ts', 0, 0)
    expect(refs).toHaveLength(1)
    expect(refs[0]?.filePath).toBe(path.resolve('/repo/ref.ts'))
    expect(raw.request).toHaveBeenLastCalledWith(
      'textDocument/references',
      expect.objectContaining({ context: { includeDeclaration: true } }),
      5_000,
    )
  })

  it('extracts every hover content shape', async () => {
    const payloads: unknown[] = [
      null,
      {},
      { contents: '  hello  ' },
      { contents: '   ' },
      { contents: ['first', { value: 'second' }, 42, { nope: true }, ''] },
      { contents: [] },
      { contents: { value: '  marked  ' } },
      { contents: { value: '   ' } },
      { contents: { kind: 'markdown' } },
    ]
    let index = 0
    const { transport, raw } = fakeTransport(async () => payloads[index++])
    const client = new LspClient(transport)
    const results: (string | undefined)[] = []
    for (let i = 0; i < payloads.length; i += 1) {
      results.push(await client.hover('/repo/a.ts', 0, 0))
    }
    expect(results).toEqual([
      undefined,
      undefined,
      'hello',
      undefined,
      'first\n\nsecond',
      undefined,
      'marked',
      undefined,
      undefined,
    ])
    expect(raw.request).toHaveBeenCalledTimes(payloads.length)
  })

  it('flattens document and workspace symbols and handles non-array responses', async () => {
    const responses: unknown[] = [
      null,
      [
        {
          name: 'Foo',
          kind: 12,
          range: range(0, 0, 2, 1),
          selectionRange: range(0, 4, 0, 7),
          children: [
            { name: 'bar', kind: 13, range: range(2, 2, 2, 5) },
            { name: 'baz', kind: 14, range: range(3, 1, 3, 2) },
          ],
        },
        { name: 'NoSelection', kind: 14, range: range(1, 1, 1, 2) },
        {
          name: 'External',
          kind: 5,
          location: { uri: fileUri('/repo/nested.ts'), range: range(0, 2) },
          containerName: 'mod',
        },
        {
          name: 'ExternalNoContainer',
          kind: 5,
          location: { uri: fileUri('/repo/nested2.ts'), range: range(1, 1) },
        },
      ],
      [
        {
          name: 'Workspace',
          kind: 13,
          location: { uri: fileUri('/repo/ws.ts'), range: range(0, 0) },
          containerName: 'C',
        },
        {
          name: 'WorkspaceNoContainer',
          kind: 13,
          location: { uri: fileUri('/repo/ws2.ts'), range: range(1, 1) },
        },
      ],
      null,
    ]
    let index = 0
    const { transport, raw } = fakeTransport(async () => responses[index++])
    const client = new LspClient(transport)

    expect(await client.documentSymbols('/repo/a.ts')).toEqual([])
    const symbols = await client.documentSymbols('/repo/a.ts')
    expect(symbols).toEqual([
      { name: 'Foo', kind: 12, filePath: path.resolve('/repo/a.ts'), line: 1, character: 5 },
      {
        name: 'bar',
        kind: 13,
        filePath: path.resolve('/repo/a.ts'),
        line: 3,
        character: 3,
        containerName: 'Foo',
      },
      {
        name: 'baz',
        kind: 14,
        filePath: path.resolve('/repo/a.ts'),
        line: 4,
        character: 2,
        containerName: 'Foo',
      },
      {
        name: 'NoSelection',
        kind: 14,
        filePath: path.resolve('/repo/a.ts'),
        line: 2,
        character: 2,
      },
      {
        name: 'External',
        kind: 5,
        filePath: path.resolve('/repo/nested.ts'),
        line: 1,
        character: 3,
        containerName: 'mod',
      },
      {
        name: 'ExternalNoContainer',
        kind: 5,
        filePath: path.resolve('/repo/nested2.ts'),
        line: 2,
        character: 2,
      },
    ])

    const workspace = await client.workspaceSymbols('query')
    expect(workspace).toEqual([
      {
        name: 'Workspace',
        kind: 13,
        filePath: path.resolve('/repo/ws.ts'),
        line: 1,
        character: 1,
        containerName: 'C',
      },
      {
        name: 'WorkspaceNoContainer',
        kind: 13,
        filePath: path.resolve('/repo/ws2.ts'),
        line: 2,
        character: 2,
      },
    ])
    expect(await client.workspaceSymbols('empty')).toEqual([])
    expect(raw.request).toHaveBeenLastCalledWith('workspace/symbol', { query: 'empty' }, 5_000)
  })

  it('handles initialize state, diagnostics notifications, and shutdown branches', async () => {
    const { transport, raw, emit, unsubscribe } = fakeTransport(async (method: string) => {
      if (method === 'initialize') return { capabilities: {} }
      if (method === 'shutdown') return null
      return undefined
    })
    const client = new LspClient(transport)
    expect(client.isClosed).toBe(false)
    await client.initialize('/ws')
    await client.initialize('/ws')
    expect(raw.request).toHaveBeenCalledTimes(1)

    client.notifySave('/ws/a.ts')
    expect(raw.notify).toHaveBeenCalledWith('textDocument/didSave', {
      textDocument: { uri: fileUri('/ws/a.ts') },
    })

    emit('other/method', {})
    emit('textDocument/publishDiagnostics', null)
    emit('textDocument/publishDiagnostics', 'not-an-object')
    emit('textDocument/publishDiagnostics', { uri: 123, diagnostics: [] })
    emit('textDocument/publishDiagnostics', { uri: fileUri('/ws/a.ts'), diagnostics: 'not-array' })
    emit('textDocument/publishDiagnostics', {
      uri: fileUri('/ws/a.ts'),
      diagnostics: [
        {},
        { range: range(0, 0), message: 5 },
        { range: range(0, 0), severity: 1, message: 'error', source: 'ts' },
        { range: range(1, 0), severity: 2, message: 'warning' },
        { range: range(2, 0), severity: 4, message: 'hint' },
        { range: range(3, 0), severity: 3, message: 'info' },
        { range: range(4, 0), message: 'default' },
      ],
    })
    const diagnostics = client.getDiagnostics('/ws/a.ts')
    expect(diagnostics.map((d) => [d.line, d.severity, d.message, d.source])).toEqual([
      [1, 'error', 'error', 'ts'],
      [2, 'warning', 'warning', undefined],
      [3, 'hint', 'hint', undefined],
      [4, 'info', 'info', undefined],
      [5, 'info', 'default', undefined],
    ])
    expect(client.getDiagnostics('/ws/missing.ts')).toEqual([])
    expect(client.getDiagnosticVersion('/ws/a.ts')).toBe(1)
    expect(client.hasPublishedDiagnostics('/ws/a.ts')).toBe(true)

    raw.request.mockImplementation(async (method: string) => {
      if (method === 'textDocument/typeDefinition') {
        return { uri: fileUri('/ws/b.ts'), range: range(0, 0) }
      }
      if (method === 'textDocument/declaration') {
        return { uri: fileUri('/ws/c.ts'), range: range(1, 2) }
      }
      return undefined
    })
    const typeDefs = await client.typeDefinition('/ws/a.ts', 1, 1)
    const decls = await client.declaration('/ws/a.ts', 1, 1)
    expect(typeDefs[0]?.filePath).toBe(path.resolve('/ws/b.ts'))
    expect(decls[0]?.filePath).toBe(path.resolve('/ws/c.ts'))

    await client.shutdown()
    expect(raw.request).toHaveBeenCalledWith('shutdown', undefined, 1_500)
    expect(raw.notify).toHaveBeenCalledWith('exit')
    expect(raw.close).toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalled()
  })

  it('tracks initialization time and updates open documents on sync', async () => {
    const { transport, raw } = fakeTransport()
    const client = new LspClient(transport, { now: () => 42 })
    await client.initialize('/ws', 5_000)
    expect(client.initializedSinceMs).toBe(42)
    await client.initialize('/ws', 5_000)
    expect(raw.request).toHaveBeenCalledTimes(1)
    client.syncDocument('/ws/a.ts', 'typescript', 'first')
    client.syncDocument('/ws/a.ts', 'typescript', 'second')
    expect(raw.notify).toHaveBeenCalledWith(
      'textDocument/didOpen',
      expect.objectContaining({ textDocument: expect.objectContaining({ text: 'first' }) }),
    )
    expect(raw.notify).toHaveBeenCalledWith(
      'textDocument/didChange',
      expect.objectContaining({ contentChanges: [{ text: 'second' }] }),
    )
    client.notifySave('/ws/a.ts')
    expect(raw.notify).toHaveBeenCalledWith(
      'textDocument/didSave',
      expect.objectContaining({
        textDocument: expect.objectContaining({ uri: expect.any(String) }),
      }),
    )
  })

  it('shuts down gracefully when the transport is already closed or shutdown fails', async () => {
    const closed = fakeTransport()
    closed.raw.isClosed = true
    const closedClient = new LspClient(closed.transport)
    expect(closedClient.isClosed).toBe(true)
    await closedClient.shutdown()
    expect(closed.raw.request).not.toHaveBeenCalled()
    expect(closed.raw.close).not.toHaveBeenCalled()

    const failing = fakeTransport(async () => {
      throw new Error('shutdown failed')
    })
    const failingClient = new LspClient(failing.transport)
    await failingClient.shutdown()
    expect(failing.raw.close).toHaveBeenCalled()
  })
})
