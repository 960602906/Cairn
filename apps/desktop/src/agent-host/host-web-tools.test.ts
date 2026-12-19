import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, type ToolContext } from '@cairn/core'
import { RpcError, WebErrorCode } from '@cairn/protocol'
import { registerWebTools, webReason } from './host-web-tools.js'

const ctx = (maxOutputTokens = 8000) => ({ maxOutputTokens }) as ToolContext

const textOf = (result: { content: readonly { type: string; text?: string }[] }) =>
  result.content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('')

describe('webReason', () => {
  it('maps known web error codes to readable phrases', () => {
    expect(webReason(WebErrorCode.InvalidUrl)).toContain('invalid')
    expect(webReason(WebErrorCode.BlockedUrl)).toContain('private')
    expect(webReason(WebErrorCode.FetchFailed)).toContain('request failed')
    expect(webReason(WebErrorCode.Timeout)).toContain('timed out')
    expect(webReason(WebErrorCode.TooLarge)).toContain('too large')
    expect(webReason(WebErrorCode.UnsupportedContent)).toContain('content type')
    expect(webReason(WebErrorCode.SearchNotConfigured)).toContain('API key')
    expect(webReason(WebErrorCode.SearchFailed)).toContain('search provider')
    expect(webReason('run.unsupported')).toContain('does not support')
    expect(webReason('weird.code')).toBe('weird.code')
  })
})

describe('registerWebTools', () => {
  it('registers web_fetch and web_search and forwards fetch with the output budget', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => ({
      url: 'https://example.com/',
      finalUrl: 'https://example.com/',
      status: 200,
      contentType: 'text/html',
      text: 'untrusted body',
      truncated: false,
    }))
    registerWebTools(registry, { request } as never)
    const tool = registry.get('web_fetch')
    expect(tool).toBeDefined()
    expect(tool?.category).toBe('network')
    const output = textOf(await tool!.execute({ url: 'https://example.com/' }, ctx(2048)))
    expect(request).toHaveBeenCalledWith('host.web.fetch', {
      url: 'https://example.com/',
      maxOutputTokens: 2048,
    })
    expect(output).toBe('untrusted body')
  })

  it('omits maxOutputTokens when the context does not provide one', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => ({
      url: 'https://example.com/',
      finalUrl: 'https://example.com/',
      status: 200,
      contentType: 'text/html',
      text: 'ok',
      truncated: false,
    }))
    registerWebTools(registry, { request } as never)
    await registry.get('web_fetch')!.execute({ url: 'https://example.com/' }, {} as ToolContext)
    expect(request).toHaveBeenCalledWith('host.web.fetch', { url: 'https://example.com/' })
  })

  it('forwards search queries and results', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => ({
      provider: 'brave',
      results: [{ title: 'Cairn', url: 'https://example.com', snippet: 'agent' }],
    }))
    registerWebTools(registry, { request } as never)
    const tool = registry.get('web_search')
    expect(tool).toBeDefined()
    const output = textOf(await tool!.execute({ query: 'cairn', maxResults: 2 }, ctx()))
    expect(request).toHaveBeenCalledWith('host.web.search', { query: 'cairn', maxResults: 2 })
    expect(output).toContain('[Cairn](https://example.com)')
  })

  it('turns RPC rejections into readable tool errors, preferring the main-process detail', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => {
      throw new RpcError(WebErrorCode.BlockedUrl, {
        detail: 'Private or reserved IP addresses are not allowed.',
      })
    })
    registerWebTools(registry, { request } as never)
    await expect(
      registry.get('web_fetch')!.execute({ url: 'http://127.0.0.1/' }, ctx()),
    ).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'Web request failed: Private or reserved IP addresses are not allowed.',
      params: { code: WebErrorCode.BlockedUrl, tool: 'web_fetch' },
    })

    const fallback = createToolRegistry()
    registerWebTools(fallback, {
      request: async () => {
        throw new RpcError(WebErrorCode.SearchNotConfigured)
      },
    } as never)
    await expect(
      fallback.get('web_search')!.execute({ query: 'cairn' }, ctx()),
    ).rejects.toMatchObject({
      message: expect.stringContaining('no web search API key is configured'),
    })
  })

  it('turns unexpected failures into tool errors', async () => {
    const registry = createToolRegistry()
    const failure = new Error('socket closed')
    registerWebTools(registry, {
      request: async () => {
        throw failure
      },
    } as never)
    await expect(
      registry.get('web_fetch')!.execute({ url: 'https://example.com' }, ctx()),
    ).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'socket closed',
    })
  })
})
