import { describe, expect, it, vi } from 'vitest'
import { WebServiceErrorCode, createWebService, type WebFetcher } from './web-service.js'

const html = (body: string, init: ResponseInit = {}) =>
  new Response(body, {
    status: 200,
    ...init,
    headers: { 'content-type': 'text/html; charset=utf-8', ...(init.headers ?? {}) },
  })

const text = (body: string, init: ResponseInit = {}) =>
  new Response(body, {
    status: 200,
    ...init,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...(init.headers ?? {}) },
  })

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  })

const publicResolver = async () => ['93.184.216.34']

describe('web-service（M13-01）', () => {
  it('fetches HTML, converts it to markdown and wraps untrusted content', async () => {
    const fetcher = vi.fn<WebFetcher>(async () =>
      html('<title>Docs</title><h1>Intro</h1><p>Hello <b>web</b></p>'),
    )
    const service = createWebService({ fetcher, resolveHost: publicResolver })
    const result = await service.fetchPage('https://example.com/docs')
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.com/docs',
      expect.objectContaining({ redirect: 'manual' }),
    )
    expect(result.finalUrl).toBe('https://example.com/docs')
    expect(result.status).toBe(200)
    expect(result.contentType).toContain('text/html')
    expect(result.text).toContain('External web content')
    expect(result.text).toContain('# Docs')
    expect(result.text).toContain('Hello **web**')
    expect(result.text).toContain('[End of external web content]')
    expect(result.truncated).toBe(false)
  })

  it('follows public redirects and validates every hop', async () => {
    const fetcher = vi.fn<WebFetcher>(async (url) => {
      if (url === 'https://example.com/start') {
        return new Response(null, {
          status: 302,
          headers: { location: '/next', 'content-type': 'text/plain' },
        })
      }
      return html('<p>done</p>')
    })
    const service = createWebService({ fetcher, resolveHost: publicResolver })
    const result = await service.fetchPage('https://example.com/start')
    expect(result.finalUrl).toBe('https://example.com/next')
    expect(result.text).toContain('done')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('rejects a redirect to a private address', async () => {
    const fetcher = vi.fn<WebFetcher>(
      async () =>
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    )
    const service = createWebService({ fetcher, resolveHost: publicResolver })
    await expect(service.fetchPage('https://example.com/')).rejects.toMatchObject({
      code: WebServiceErrorCode.BlockedUrl,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('rejects private initial URLs before fetching', async () => {
    const fetcher = vi.fn<WebFetcher>()
    const service = createWebService({ fetcher })
    await expect(service.fetchPage('http://10.0.0.1/')).rejects.toMatchObject({
      code: WebServiceErrorCode.BlockedUrl,
    })
    await expect(service.fetchPage('file:///etc/passwd')).rejects.toMatchObject({
      code: WebServiceErrorCode.InvalidUrl,
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects responses over the byte limit', async () => {
    const fetcher = vi.fn<WebFetcher>(async () =>
      text('x'.repeat(100), { headers: { 'content-length': '100', 'content-type': 'text/plain' } }),
    )
    const service = createWebService({ fetcher, resolveHost: publicResolver, maxResponseBytes: 10 })
    await expect(service.fetchPage('https://example.com/')).rejects.toMatchObject({
      code: WebServiceErrorCode.TooLarge,
    })
  })

  it('rejects streamed responses over the byte limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('123456'))
        controller.enqueue(new TextEncoder().encode('789012'))
        controller.close()
      },
    })
    const fetcher = vi.fn<WebFetcher>(
      async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/plain' } }),
    )
    const service = createWebService({ fetcher, resolveHost: publicResolver, maxResponseBytes: 10 })
    await expect(service.fetchPage('https://example.com/')).rejects.toMatchObject({
      code: WebServiceErrorCode.TooLarge,
    })
  })

  it('returns a timeout error when the fetch does not finish', async () => {
    const fetcher = vi.fn<WebFetcher>(
      async (_url, init) =>
        await new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const service = createWebService({
      fetcher,
      resolveHost: publicResolver,
      timeoutMs: 10,
    })
    await expect(service.fetchPage('https://example.com/')).rejects.toMatchObject({
      code: WebServiceErrorCode.Timeout,
    })
  })

  it('rejects unsupported content types and returns plain text as-is', async () => {
    const binary = vi.fn<WebFetcher>(
      async () => new Response('binary', { status: 200, headers: { 'content-type': 'image/png' } }),
    )
    await expect(
      createWebService({ fetcher: binary, resolveHost: publicResolver }).fetchPage(
        'https://example.com/a.png',
      ),
    ).rejects.toMatchObject({ code: WebServiceErrorCode.UnsupportedContent })

    const plain = vi.fn<WebFetcher>(async () => text('plain body'))
    const result = await createWebService({
      fetcher: plain,
      resolveHost: publicResolver,
    }).fetchPage('https://example.com/a.txt')
    expect(result.text).toContain('plain body')
  })

  it('truncates long output and reports it', async () => {
    const fetcher = vi.fn<WebFetcher>(async () => text('a'.repeat(10_000)))
    const service = createWebService({ fetcher, resolveHost: publicResolver })
    const result = await service.fetchPage('https://example.com/long', 20)
    expect(result.truncated).toBe(true)
    expect(result.text).toContain('characters omitted')
  })

  it('redacts known secrets from fetched content', async () => {
    const fetcher = vi.fn<WebFetcher>(async () => text('token=super-secret-value-123'))
    const service = createWebService({
      fetcher,
      resolveHost: publicResolver,
      secrets: () => ['super-secret-value-123'],
    })
    const result = await service.fetchPage('https://example.com/')
    expect(result.text).not.toContain('super-secret-value-123')
  })

  it('rejects a failed HTTP status', async () => {
    const fetcher = vi.fn<WebFetcher>(
      async () => new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } }),
    )
    const service = createWebService({ fetcher, resolveHost: publicResolver })
    await expect(service.fetchPage('https://example.com/missing')).rejects.toMatchObject({
      code: WebServiceErrorCode.FetchFailed,
      status: 404,
    })
  })

  it('reports a clear error when no search key is configured', async () => {
    const fetcher = vi.fn<WebFetcher>()
    const service = createWebService({ fetcher })
    await expect(service.search('cairn')).rejects.toMatchObject({
      code: WebServiceErrorCode.SearchNotConfigured,
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('maps Brave search results and sends the key in the header', async () => {
    const fetcher = vi.fn<WebFetcher>(async () =>
      json({
        web: {
          results: [
            { title: 'Cairn', url: 'https://example.com/cairn', description: 'A coding agent' },
          ],
        },
      }),
    )
    const service = createWebService({
      fetcher,
      searchConfig: () => ({ provider: 'brave', apiKey: 'brave-key' }),
    })
    const result = await service.search('cairn agent', 3)
    expect(result).toEqual({
      provider: 'brave',
      results: [{ title: 'Cairn', url: 'https://example.com/cairn', snippet: 'A coding agent' }],
    })
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toContain('q=cairn%20agent')
    expect(url).toContain('count=3')
    expect(init.headers).toMatchObject({ 'x-subscription-token': 'brave-key' })
  })

  it('maps Tavily search results and posts the query', async () => {
    const fetcher = vi.fn<WebFetcher>(async () =>
      json({ results: [{ title: 'Cairn', url: 'https://example.com', content: 'snippet' }] }),
    )
    const service = createWebService({
      fetcher,
      searchConfig: () => ({ provider: 'tavily', apiKey: 'tavily-key' }),
    })
    const result = await service.search('cairn')
    expect(result.results).toEqual([
      { title: 'Cairn', url: 'https://example.com', snippet: 'snippet' },
    ])
    const [, init] = fetcher.mock.calls[0]!
    expect(init.method).toBe('POST')
    expect(init.body).toContain('"api_key":"tavily-key"')
  })

  it('reports search provider failures without leaking the key', async () => {
    const fetcher = vi.fn<WebFetcher>(
      async () => new Response('bad key tavily-key', { status: 401 }),
    )
    const service = createWebService({
      fetcher,
      searchConfig: () => ({ provider: 'tavily', apiKey: 'tavily-key' }),
    })
    await expect(service.search('cairn')).rejects.toMatchObject({
      code: WebServiceErrorCode.SearchFailed,
      status: 401,
    })
    await expect(service.search('cairn')).rejects.not.toThrow('tavily-key')
  })

  it('rejects empty search queries', async () => {
    const service = createWebService({ fetcher: vi.fn<WebFetcher>() })
    await expect(service.search('   ')).rejects.toMatchObject({
      code: WebServiceErrorCode.InvalidUrl,
    })
  })

  it('falls back to UTF-8 for unknown charsets and defaults missing content types to text/plain', async () => {
    const weird = vi.fn<WebFetcher>(
      async () =>
        new Response('hello', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=definitely-not-real' },
        }),
    )
    const result = await createWebService({
      fetcher: weird,
      resolveHost: publicResolver,
    }).fetchPage('https://example.com/')
    expect(result.text).toContain('hello')

    const missing = new Response('plain default', { status: 200 })
    missing.headers.delete('content-type')
    const noType = vi.fn<WebFetcher>(async () => missing)
    const typed = await createWebService({
      fetcher: noType,
      resolveHost: publicResolver,
    }).fetchPage('https://example.com/')
    expect(typed.contentType).toBe('text/plain')
    expect(typed.text).toContain('plain default')
  })

  it('handles null response bodies (empty and oversized)', async () => {
    const empty = vi.fn<WebFetcher>(
      async () => new Response(null, { status: 200, headers: { 'content-type': 'text/plain' } }),
    )
    const result = await createWebService({
      fetcher: empty,
      resolveHost: publicResolver,
    }).fetchPage('https://example.com/')
    expect(result.text).toContain('[End of external web content]')

    const fake = {
      status: 200,
      ok: true,
      headers: new Headers({ 'content-type': 'text/plain' }),
      body: null,
      arrayBuffer: async () => new Uint8Array(20).buffer,
    } as unknown as Response
    const big = vi.fn<WebFetcher>(async () => fake)
    await expect(
      createWebService({
        fetcher: big,
        resolveHost: publicResolver,
        maxResponseBytes: 10,
      }).fetchPage('https://example.com/'),
    ).rejects.toMatchObject({ code: WebServiceErrorCode.TooLarge })
  })

  it('reports fetch failures with redaction for Error and non-Error throws', async () => {
    const withSecret = vi.fn<WebFetcher>(async () => {
      throw new Error('upstream secret-token-123 failed')
    })
    const service = createWebService({
      fetcher: withSecret,
      resolveHost: publicResolver,
      secrets: () => ['secret-token-123'],
    })
    await expect(service.fetchPage('https://example.com/')).rejects.toMatchObject({
      code: WebServiceErrorCode.FetchFailed,
      message: expect.stringContaining('upstream'),
    })
    await expect(service.fetchPage('https://example.com/')).rejects.not.toThrow('secret-token-123')

    const stringThrow = vi.fn<WebFetcher>(async () => {
      throw 'plain failure'
    })
    await expect(
      createWebService({ fetcher: stringThrow, resolveHost: publicResolver }).fetchPage(
        'https://example.com/',
      ),
    ).rejects.toMatchObject({
      code: WebServiceErrorCode.FetchFailed,
      message: expect.stringContaining('plain failure'),
    })
  })

  it('handles redirect responses without a Location and enforces the hop limit', async () => {
    const noLocation = vi.fn<WebFetcher>(async () => new Response(null, { status: 302 }))
    await expect(
      createWebService({ fetcher: noLocation, resolveHost: publicResolver }).fetchPage(
        'https://example.com/',
      ),
    ).rejects.toMatchObject({ code: WebServiceErrorCode.FetchFailed, status: 302 })

    const loop = vi.fn<WebFetcher>(
      async () => new Response(null, { status: 302, headers: { location: '/loop' } }),
    )
    await expect(
      createWebService({
        fetcher: loop,
        resolveHost: publicResolver,
        maxRedirects: 1,
      }).fetchPage('https://example.com/'),
    ).rejects.toMatchObject({
      code: WebServiceErrorCode.FetchFailed,
      message: expect.stringContaining('redirected more than 1'),
    })
  })

  it('propagates malformed redirect locations before fetching the next hop', async () => {
    const fetcher = vi.fn<WebFetcher>(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://[bad' },
        }),
    )
    await expect(
      createWebService({ fetcher, resolveHost: publicResolver }).fetchPage('https://example.com/'),
    ).rejects.toThrow(TypeError)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('follows redirects between public IP literals without DNS', async () => {
    const fetcher = vi.fn<WebFetcher>(async (url) => {
      if (url === 'https://8.8.8.8/') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://1.1.1.1/next' },
        })
      }
      return text('ip redirect ok')
    })
    const result = await createWebService({ fetcher }).fetchPage('https://8.8.8.8/')
    expect(result.finalUrl).toBe('https://1.1.1.1/next')
    expect(result.text).toContain('ip redirect ok')
  })

  it('reports invalid search JSON and tolerates malformed provider payloads', async () => {
    const invalid = vi.fn<WebFetcher>(
      async () =>
        new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    await expect(
      createWebService({
        fetcher: invalid,
        searchConfig: () => ({ provider: 'brave', apiKey: 'k' }),
      }).search('cairn'),
    ).rejects.toMatchObject({
      code: WebServiceErrorCode.SearchFailed,
      message: 'The search provider returned invalid JSON.',
    })

    const bravePayloads: unknown[] = [
      null,
      'text',
      { web: 'not-object' },
      { web: { results: 'not-array' } },
      {
        web: {
          results: [
            null,
            42,
            { title: 'No URL' },
            { url: 'https://no-title' },
            { title: 42, url: 'https://bad-title' },
            { title: 'Bad URL', url: 42 },
            { title: 'Good', url: 'https://good', description: 'desc' },
          ],
        },
      },
    ]
    for (const [index, payload] of bravePayloads.entries()) {
      const fetcher = vi.fn<WebFetcher>(async () => json(payload))
      const result = await createWebService({
        fetcher,
        searchConfig: () => ({ provider: 'brave', apiKey: 'k' }),
      }).search('cairn')
      expect(result.results).toHaveLength(index === bravePayloads.length - 1 ? 1 : 0)
    }

    const tavilyPayloads: unknown[] = [
      { results: 'not-array' },
      {
        results: [
          null,
          { title: 'No URL' },
          { url: 'https://no-title' },
          { title: 'OK', url: 'https://ok', content: 42 },
        ],
      },
    ]
    for (const [index, payload] of tavilyPayloads.entries()) {
      const fetcher = vi.fn<WebFetcher>(async () => json(payload))
      const result = await createWebService({
        fetcher,
        searchConfig: () => ({ provider: 'tavily', apiKey: 'k' }),
      }).search('cairn')
      expect(result.results).toHaveLength(index === tavilyPayloads.length - 1 ? 1 : 0)
    }
  })
})
