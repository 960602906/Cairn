import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import {
  createOfficialCatalogIndexSession,
  OFFICIAL_CATALOG_SOURCES,
  resetOfficialCatalogIndexSessionForTests,
} from './official-catalog-index.js'

beforeEach(() => resetOfficialCatalogIndexSessionForTests())

const GITHUB_INDEX = `${OFFICIAL_CATALOG_SOURCES.github.files}index.json`
const GITEE_INDEX = `${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`

const INDEX = JSON.stringify({ schemaVersion: 1, plugins: [] })

function fakeFetch(routes: Record<string, string | number>) {
  return vi.fn(async (input: URL | string | Request) => {
    const route = routes[String(input instanceof Request ? input.url : input)]
    if (route === undefined) return new Response('missing', { status: 404 })
    if (typeof route === 'number') return new Response(null, { status: route })
    return new Response(route)
  })
}

const errors = {
  unreachable: 'providers.catalog.unreachable',
  invalid: 'providers.catalog.invalid',
}

describe('official catalog index session', () => {
  it('loads from GitHub when both sources respond', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.origin).toBe('github')
    expect(active.fallbackFrom).toBeUndefined()
    expect(active.pinned).toBe(false)
    expect(active.source).toBe(OFFICIAL_CATALOG_SOURCES.github.page)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('falls back to Gitee when GitHub is unreachable', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: 503, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.origin).toBe('gitee')
    expect(active.fallbackFrom).toBe('github')
    expect(active.files).toBe(OFFICIAL_CATALOG_SOURCES.gitee.files)
  })

  it('falls back to GitHub when Gitee is unreachable', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: 503 })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.origin).toBe('github')
    expect(active.fallbackFrom).toBe('gitee')
  })

  it('maps oversized bodies to invalid errors', async () => {
    const fetch = vi.fn(async () => new Response('x'.repeat(600_000)))
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load({ pin: 'github' })).rejects.toMatchObject({ code: errors.invalid })
  })

  it('reports bothFailed when neither source responds', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: 503, [GITEE_INDEX]: 504 })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load()).rejects.toMatchObject({
      code: 'providers.catalog.unreachable',
      params: { bothFailed: true },
    })
  })

  it('pins a source and reloads only from it', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await session.load()
    fetch.mockClear()
    const pinned = await session.load({ pin: 'gitee' })
    expect(pinned.origin).toBe('gitee')
    expect(pinned.pinned).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]![0])).toBe(GITEE_INDEX)
  })

  it('does not auto-fallback when the pinned source fails', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: 503 })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load({ pin: 'gitee' })).rejects.toBeInstanceOf(RpcError)
    await expect(session.load({ pin: 'gitee' })).rejects.toMatchObject({
      code: 'providers.catalog.unreachable',
    })
  })

  it('reuses the active source within TTL without retrying failed mirrors', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: 503 })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await session.load()
    fetch.mockClear()
    await session.load()
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it('reuses cached index within TTL', async () => {
    let clock = 0
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => clock,
    })
    await session.load()
    clock = 30_000
    fetch.mockClear()
    await session.load()
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it('exposes the active loaded source from the session', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await session.load()
    expect(session.active()?.origin).toBe('github')
    expect(session.active()?.dualSource).toBe(true)
  })

  it('omits HTTP status when a dev override catalog fetch fails without a response', async () => {
    const base = 'http://127.0.0.1:9/'
    const fetch = vi.fn(async () => {
      throw new TypeError('offline')
    })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      filesOverride: base,
      now: () => 0,
    })
    await expect(session.load()).rejects.toMatchObject({
      code: errors.unreachable,
      params: undefined,
    })
  })

  it('includes HTTP status when a dev override catalog responds with an error status', async () => {
    const base = 'http://127.0.0.1:9/'
    const fetch = fakeFetch({ [`${base}index.json`]: 503 })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      filesOverride: base,
      now: () => 0,
    })
    await expect(session.load()).rejects.toMatchObject({
      code: errors.unreachable,
      params: { status: 503 },
    })
  })

  it('surfaces invalid JSON from the winning mirror without a dual-source fallback', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: '{', [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.indexText).toBe('{')
    expect(active.origin).toBe('github')
  })

  it('propagates invalid errors from a mirror during dual-source loading', async () => {
    const fetch = vi.fn(async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === GITHUB_INDEX) return new Response('x'.repeat(600_000))
      if (url === GITEE_INDEX) return new Response(INDEX)
      return new Response('missing', { status: 404 })
    })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load()).rejects.toMatchObject({ code: errors.invalid })
  })

  it('uses the global fetch implementation when none is injected', async () => {
    const original = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response(INDEX)) as typeof globalThis.fetch
    try {
      const session = createOfficialCatalogIndexSession({ errors, now: () => 0 })
      await session.load({ pin: 'github' })
      expect(globalThis.fetch).toHaveBeenCalled()
    } finally {
      globalThis.fetch = original
    }
  })

  it('uses a single override URL in dev mode', async () => {
    const base = 'http://127.0.0.1:9/'
    const fetch = fakeFetch({ [`${base}index.json`]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      filesOverride: base,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.dualSource).toBe(false)
    expect(active.files).toBe(base)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reuses pinned index bytes from the in-memory cache within TTL', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await session.load({ pin: 'github' })
    fetch.mockClear()
    await session.load()
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it('refetches a pinned mirror after the in-memory index cache expires', async () => {
    let clock = 0
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => clock,
    })
    await session.load({ pin: 'github' })
    fetch.mockClear()
    clock = 61_000
    await session.load()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]![0])).toBe(GITHUB_INDEX)
  })

  it('normalizes dev override roots that omit a trailing slash', async () => {
    const base = 'http://127.0.0.1:8123'
    const fetch = fakeFetch({ [`${base}/index.json`]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      filesOverride: base,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.files).toBe(`${base}/`)
    expect(active.indexUrl).toBe(`${base}/index.json`)
  })

  it('surfaces invalid bodies for a pinned mirror without coercing them to unreachable', async () => {
    const fetch = vi.fn(async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === GITHUB_INDEX) return new Response('x'.repeat(600_000))
      return new Response(INDEX)
    })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load({ pin: 'github' })).rejects.toMatchObject({ code: errors.invalid })
  })

  it('reports unreachable for pinned mirrors without HTTP status params', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: 502, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load({ pin: 'github' })).rejects.toMatchObject({
      code: errors.unreachable,
      params: undefined,
    })
  })

  it('returns no active source before the first successful load', () => {
    const session = createOfficialCatalogIndexSession({ errors, now: () => 0 })
    expect(session.active()).toBeUndefined()
  })

  it('reports unreachable without params when a pinned mirror fetch fails offline', async () => {
    const fetch = vi.fn(async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === GITHUB_INDEX) throw new TypeError('offline')
      return new Response(INDEX)
    })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load({ pin: 'github' })).rejects.toMatchObject({
      code: errors.unreachable,
      params: undefined,
    })
  })

  it('does not mask invalid payloads from GitHub when the secondary mirror still responds', async () => {
    const fetch = vi.fn(async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === GITHUB_INDEX) return new Response('x'.repeat(600_000))
      if (url === GITEE_INDEX) return new Response(INDEX)
      return new Response('missing', { status: 404 })
    })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    await expect(session.load()).rejects.toMatchObject({ code: errors.invalid })
  })

  it('maps dev override index fetch failures without HTTP status to unreachable', async () => {
    const base = 'http://127.0.0.1:8123'
    const fetch = vi.fn(async () => {
      throw new TypeError('offline')
    })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      filesOverride: base,
    })
    await expect(session.load()).rejects.toMatchObject({
      code: errors.unreachable,
      params: undefined,
    })
  })

  it('does not attach fallback metadata when both mirrors respond', async () => {
    const fetch = fakeFetch({ [GITHUB_INDEX]: INDEX, [GITEE_INDEX]: INDEX })
    const session = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof fetch,
      errors,
      now: () => 0,
    })
    const active = await session.load()
    expect(active.fallbackFrom).toBeUndefined()
  })
})
