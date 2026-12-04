import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import {
  createOfficialCatalogIndexSession,
  OFFICIAL_CATALOG_SOURCES,
  OFFICIAL_PROVIDER_CATALOG,
  resetOfficialCatalogIndexSessionForTests,
} from './official-catalog-index.js'
import { ProviderCatalogErrorCode } from './provider-catalog-service.js'
import { createThemeCatalogService } from './theme-catalog-service.js'
import { createThemePluginService } from './theme-plugin-service.js'

const THEME_JSON = JSON.stringify({
  schemaVersion: 1,
  type: 'theme',
  id: 'prism-optical',
  name: 'Prism Optical',
  author: 'Cairn',
  source: 'official',
  version: '1.0.0',
  themes: [
    {
      id: 'obsidian-dark',
      name: 'Obsidian Dark',
      appearance: 'dark',
      tokens: { '--chrome': '#08080a', '--paper': '#0d0e11', '--accent': '#8b93ff' },
    },
  ],
})

const INDEX_JSON = JSON.stringify({
  schemaVersion: 1,
  plugins: [
    {
      type: 'provider',
      id: 'some-provider',
      name: 'Some Provider',
      url: 'plugins/some-provider.json',
    },
    {
      type: 'theme',
      id: 'prism-optical',
      name: 'Prism Optical',
      author: 'Cairn',
      source: 'official',
      version: '1.0.0',
      url: 'themes/prism-optical.json',
    },
  ],
})

const themeText = (id = 'prism-optical', patch: Record<string, unknown> = {}): string =>
  JSON.stringify({
    schemaVersion: 1,
    type: 'theme',
    id,
    name: id,
    themes: [
      {
        id: 'dark',
        name: 'Dark',
        appearance: 'dark',
        tokens: { '--paper': '#000000' },
      },
    ],
    ...patch,
  })

const indexText = (plugins: unknown[], schemaVersion = 1): string =>
  JSON.stringify({ schemaVersion, plugins })

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

type Route =
  | string
  | {
      readonly status?: number
      readonly body?: string
      readonly headers?: Record<string, string>
      readonly throw?: boolean
    }

const fakeFetchFor = (routes: Record<string, Route>): typeof globalThis.fetch =>
  (async (input: string | URL | Request) => {
    const route = routes[String(input)]
    if (route === undefined) return new Response('missing', { status: 404 })
    if (typeof route === 'string') return new Response(route, { status: 200 })
    if (route.throw) throw new Error('offline')
    return new Response(route.body ?? '', {
      status: route.status ?? 200,
      ...(route.headers ? { headers: route.headers } : {}),
    })
  }) as typeof globalThis.fetch

async function rejection(action: () => Promise<unknown>): Promise<RpcError | undefined> {
  try {
    await action()
    return undefined
  } catch (error) {
    return error as RpcError
  }
}

const makeThemeCatalog = (
  plugins: ReturnType<typeof createThemePluginService>,
  base: { readonly files: string; readonly page: string; readonly fetch: typeof fetch },
) =>
  createThemeCatalogService({
    plugins,
    fetch: base.fetch,
    index: createOfficialCatalogIndexSession({
      filesOverride: base.files.endsWith('/') ? base.files : `${base.files}/`,
      pageOverride: base.page,
      fetch: base.fetch,
      errors: {
        unreachable: ProviderCatalogErrorCode.Unreachable,
        invalid: ProviderCatalogErrorCode.Invalid,
      },
    }),
  })

describe('createThemeCatalogService', () => {
  let root: string

  beforeEach(() => {
    resetOfficialCatalogIndexSessionForTests()
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-theme-catalog-'))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('lists only theme plugins from shared index.json, previews, and installs', async () => {
    const plugins = createThemePluginService({ dir: path.join(root, 'theme-plugins') })
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/index.json')) {
        return new Response(INDEX_JSON, { status: 200 })
      }
      if (url.endsWith('/themes/prism-optical.json')) {
        return new Response(THEME_JSON, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const catalog = makeThemeCatalog(plugins, {
      files: 'http://127.0.0.1:9999/',
      page: 'https://github.com/960602906/cairn-provider-plugins',
      fetch: fakeFetch,
    })

    const listed = await catalog.list()
    expect(listed.plugins).toHaveLength(1)
    expect(listed.plugins[0]?.id).toBe('prism-optical')

    const preview = await catalog.preview({ id: 'prism-optical' })
    expect(preview.plugin.origin).toBe('official')
    expect(preview.plugin.themes).toHaveLength(1)

    const installed = await catalog.install({ id: 'prism-optical', sha256: preview.sha256 })
    expect(installed.installed).toBe(true)
    expect(plugins.list().plugins).toHaveLength(1)
    expect(plugins.list().plugins[0]?.origin).toBe('official')
  })

  it('filters non-theme, invalid, duplicate and out-of-tree index entries', async () => {
    const files = 'https://example.com/catalog/'
    const index = indexText([
      { type: 'theme', id: 'a', name: 'A', url: 'themes/a.json' },
      { type: 'theme', id: 'b', name: 'B', path: 'themes/b.json' },
      { type: 'theme', id: 'c', name: 'C' },
      { type: 'theme', id: 'a', name: 'A duplicate' },
      { type: 'provider', id: 'p', name: 'P' },
      { type: 'theme', id: 'bad', name: 'Bad', url: 'https://evil.example/x.json' },
      { type: 'theme', id: 'bad2', name: 'Bad2', url: 'javascript:alert(1)' },
      { type: 'theme', id: 'bad3', name: 'Bad3', url: '../x.json' },
      { id: 'invalid' },
      { type: 'theme', id: 'd', name: 'D', url: `${files}themes/d.json` },
    ])
    const fetch = fakeFetchFor({
      [`${files}index.json`]: index,
      [`${files}themes/a.json`]: themeText('a'),
      [`${files}themes/b.json`]: themeText('b'),
      [`${files}themes/c.json`]: themeText('c'),
      [`${files}themes/d.json`]: themeText('d'),
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      {
        files,
        page: 'https://example.com/catalog',
        fetch,
      },
    )

    const listed = await catalog.list()
    expect(listed.plugins.map((plugin) => plugin.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(listed.source).toBe('https://example.com/catalog')
  })

  it('maps optional catalog metadata and resolves icons', async () => {
    const files = 'https://example.com/catalog/'
    const index = indexText([
      {
        type: 'theme',
        id: 'full',
        name: 'Full',
        author: 'Cairn',
        source: 'official',
        description: 'A full entry',
        version: '1.2.3',
        homepage: 'https://example.com/full',
        icon: 'themes/icon.png',
      },
      { type: 'theme', id: 'minimal', name: 'Minimal' },
      { type: 'theme', id: 'third', name: 'Third', source: 'third-party' },
    ])
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      {
        files,
        page: 'https://example.com/catalog',
        fetch: fakeFetchFor({ [`${files}index.json`]: index }),
      },
    )

    const [full, minimal, third] = (await catalog.list()).plugins
    expect(full).toEqual({
      id: 'full',
      name: 'Full',
      author: 'Cairn',
      source: 'official',
      description: 'A full entry',
      version: '1.2.3',
      homepage: 'https://example.com/full',
      icon: `${files}themes/icon.png`,
    })
    expect(minimal).toEqual({ id: 'minimal', name: 'Minimal', source: 'third-party' })
    expect(third?.source).toBe('third-party')
  })

  it('reports invalid, unsupported, unreachable and oversized indexes', async () => {
    const files = 'http://127.0.0.1:9999/catalog/'
    const plugins = createThemePluginService({ dir: path.join(root, 'theme-plugins') })
    const make = (route: Route) => {
      resetOfficialCatalogIndexSessionForTests()
      return makeThemeCatalog(plugins, {
        files,
        page: 'https://example.com/catalog',
        fetch: fakeFetchFor({ [`${files}index.json`]: route }),
      })
    }

    expect((await rejection(() => make('not json').list()))?.code).toBe('providers.catalog.invalid')
    expect((await rejection(() => make(indexText([], 99)).list()))?.code).toBe(
      'providers.catalog.unsupported_version',
    )
    expect((await rejection(() => make(JSON.stringify({ schemaVersion: 1 })).list()))?.code).toBe(
      'providers.catalog.invalid',
    )

    const status = await rejection(() => make({ status: 500 }).list())
    expect(status?.code).toBe('providers.catalog.unreachable')
    expect(status?.params).toEqual({ status: 500 })

    const offline = await rejection(() => make({ throw: true }).list())
    expect(offline?.code).toBe('providers.catalog.unreachable')
    expect(offline?.params).toBeUndefined()

    const tooLarge = await rejection(() =>
      make({ body: '{}', headers: { 'content-length': String(600 * 1024) } }).list(),
    )
    expect(tooLarge?.code).toBe('providers.catalog.invalid')

    expect((await rejection(() => make(indexText([])).preview({ id: 'absent' })))?.code).toBe(
      'providers.catalog.not_found',
    )
  })

  it('downloads when not previewed and rejects changed content', async () => {
    const files = 'http://127.0.0.1:9999/catalog/'
    const text = themeText('a')
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      {
        files,
        page: 'https://example.com/catalog',
        fetch: fakeFetchFor({
          [`${files}index.json`]: indexText([{ type: 'theme', id: 'a', name: 'A' }]),
          [`${files}themes/a.json`]: text,
        }),
      },
    )

    const installed = await catalog.install({ id: 'a', sha256: sha256(text) })
    expect(installed).toMatchObject({ installed: true, replaces: false, plugin: { id: 'a' } })

    expect(
      (await rejection(() => catalog.install({ id: 'a', sha256: '0'.repeat(64) })))?.code,
    ).toBe('providers.catalog.already_installed')
    expect(
      (await rejection(() => catalog.install({ id: 'absent', sha256: '0'.repeat(64) })))?.code,
    ).toBe('providers.catalog.not_found')
  })

  it('uses the official catalog defaults and classifies origins from the file', async () => {
    const files = OFFICIAL_PROVIDER_CATALOG.files
    const index = indexText([
      { type: 'theme', id: 'a', name: 'A', source: 'official' },
      { type: 'theme', id: 'b', name: 'B', source: 'official' },
      { type: 'theme', id: 'c', name: 'C', source: 'official' },
      { type: 'theme', id: 'd', name: 'D' },
    ])
    const giteeIndex = `${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`
    const fetchImpl = fakeFetchFor({
      [giteeIndex]: { status: 503 },
      [`${files}index.json`]: index,
      [`${files}themes/a.json`]: themeText('a', { source: 'third-party' }),
      [`${files}themes/b.json`]: themeText('b'),
      [`${files}themes/c.json`]: 'not json',
      [`${files}themes/d.json`]: themeText('d'),
    })
    vi.stubGlobal('fetch', fetchImpl)
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      index: createOfficialCatalogIndexSession({
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
        fetch: fetchImpl,
      }),
    })

    const listed = await catalog.list()
    expect(listed.source).toBe(OFFICIAL_PROVIDER_CATALOG.page)
    expect(listed.plugins.map((plugin) => plugin.id)).toEqual(['a', 'b', 'c', 'd'])

    expect((await catalog.preview({ id: 'a' })).plugin.origin).toBe('third-party')
    expect((await catalog.preview({ id: 'b' })).plugin.origin).toBe('official')
    expect((await rejection(() => catalog.preview({ id: 'c' })))?.code).toBe(
      'themes.plugin.invalid',
    )
    expect((await catalog.preview({ id: 'd' })).plugin.origin).toBe('third-party')
  })

  it('caches the index for a minute', async () => {
    const files = 'http://127.0.0.1:9999/catalog/'
    let indexCalls = 0
    let now = 1_000
    const fetchImpl = (async (input: string | URL | Request) => {
      if (String(input) === `${files}index.json`) {
        indexCalls += 1
        return new Response(indexText([{ type: 'theme', id: 'a', name: 'A' }]), { status: 200 })
      }
      return new Response(themeText('a'), { status: 200 })
    }) as typeof globalThis.fetch
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      fetch: fetchImpl,
      now: () => now,
      index: createOfficialCatalogIndexSession({
        filesOverride: files,
        pageOverride: 'https://example.com/catalog',
        fetch: fetchImpl,
        now: () => now,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })

    await catalog.list()
    await catalog.list()
    expect(indexCalls).toBe(1)
    now += 61_000
    await catalog.list()
    expect(indexCalls).toBe(2)
  })

  it('falls back to Gitee and can pin GitHub for listing', async () => {
    const files = OFFICIAL_PROVIDER_CATALOG.files
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetchImpl = fakeFetchFor({
      [`${files}index.json`]: indexText([{ type: 'theme', id: 'a', name: 'A' }]),
      [`${giteeFiles}index.json`]: indexText([]),
    })
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      index: createOfficialCatalogIndexSession({
        fetch: fetchImpl,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.list()).resolves.toMatchObject({
      origin: 'github',
      pinned: false,
    })
    await expect(catalog.list({ pin: 'gitee' })).resolves.toMatchObject({
      origin: 'gitee',
      pinned: true,
    })
  })

  it('lists minimal entries without optional catalog metadata fields', async () => {
    const files = 'http://127.0.0.1:9999/'
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([{ type: 'theme', id: 'min', name: 'Min' }]),
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    const listed = await catalog.list()
    expect(listed.plugins).toEqual([{ id: 'min', name: 'Min', source: 'third-party' }])
  })

  it('treats malformed theme plugin JSON as third-party when inferring origin', async () => {
    const files = 'http://127.0.0.1:9999/'
    const plugins = createThemePluginService({ dir: path.join(root, 'origin-broken') })
    const previewText = vi.spyOn(plugins, 'previewText').mockImplementation((_text, ctx) => {
      expect(ctx.origin).toBe('third-party')
      throw new RpcError('themes.plugin.invalid')
    })
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        {
          type: 'theme',
          id: 'broken',
          name: 'Broken',
          source: 'official',
          url: 'themes/broken.json',
        },
      ]),
      [`${files}themes/broken.json`]: 'not-json',
    })
    const catalog = createThemeCatalogService({
      plugins,
      fetch,
      index: createOfficialCatalogIndexSession({
        filesOverride: files,
        pageOverride: files,
        fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    const err = await rejection(() => catalog.preview({ id: 'broken' }))
    expect(err?.code).toBe('themes.plugin.invalid')
    expect(previewText).toHaveBeenCalled()
  })

  it('rejects oversized theme plugin downloads as invalid catalog content', async () => {
    const files = 'http://127.0.0.1:9999/'
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        { type: 'theme', id: 'huge', name: 'Huge', url: 'themes/huge.json' },
      ]),
      [`${files}themes/huge.json`]: 'x'.repeat(300_000),
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    const err = await rejection(() => catalog.preview({ id: 'huge' }))
    expect(err?.code).toBe(ProviderCatalogErrorCode.Invalid)
  })

  it('lists themes when the catalog service omits its own fetch implementation', async () => {
    const files = 'http://127.0.0.1:9999/'
    const fetch = fakeFetchFor({ [`${files}index.json`]: INDEX_JSON })
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      index: createOfficialCatalogIndexSession({
        filesOverride: files,
        pageOverride: files,
        fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.list()).resolves.toMatchObject({ source: files })
  })

  it('reports HTTP status when a theme plugin file fetch fails', async () => {
    const files = 'http://127.0.0.1:9999/'
    const fetch = fakeFetchFor({
      [`${files}index.json`]: INDEX_JSON,
      [`${files}themes/prism-optical.json`]: { status: 502 },
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    const err = await rejection(() => catalog.preview({ id: 'prism-optical' }))
    expect(err?.toInfo()).toEqual({
      code: ProviderCatalogErrorCode.Unreachable,
      params: { status: 502 },
    })
  })

  it('lists theme entries with optional catalog metadata fields when present', async () => {
    const files = 'http://127.0.0.1:9999/'
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        {
          type: 'theme',
          id: 'rich',
          name: 'Rich',
          author: 'Labs',
          description: 'Desc',
          version: '4.0.0',
          homepage: 'https://example.com',
          icon: 'icons/rich.svg',
          url: 'themes/rich.json',
        },
      ]),
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    const listed = await catalog.list()
    expect(listed.plugins[0]).toMatchObject({
      id: 'rich',
      author: 'Labs',
      description: 'Desc',
      version: '4.0.0',
      homepage: 'https://example.com',
      source: 'third-party',
    })
  })

  it('keeps official origin when the theme plugin file also declares official explicitly', async () => {
    const files = 'http://127.0.0.1:9999/'
    const text = JSON.stringify({
      ...JSON.parse(THEME_JSON),
      source: 'official',
    })
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        {
          type: 'theme',
          id: 'prism-optical',
          name: 'Prism Optical',
          source: 'official',
          url: 'themes/prism-optical.json',
        },
      ]),
      [`${files}themes/prism-optical.json`]: text,
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    const preview = await catalog.preview({ id: 'prism-optical' })
    expect(preview.plugin.origin).toBe('official')
  })

  it('reuses parsed theme catalog entries within the service TTL without refetching index.json', async () => {
    const clock = 0
    const files = 'http://127.0.0.1:9999/'
    let indexFetches = 0
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/index.json')) {
        indexFetches += 1
        return new Response(INDEX_JSON)
      }
      return new Response('missing', { status: 404 })
    }
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      fetch,
      now: () => clock,
      index: createOfficialCatalogIndexSession({
        filesOverride: files,
        pageOverride: files,
        fetch,
        now: () => clock,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    await catalog.list()
    const first = indexFetches
    await catalog.list()
    expect(indexFetches).toBe(first)
  })

  it('parses theme index.json that starts with a UTF-8 BOM', async () => {
    const files = 'http://127.0.0.1:9999/'
    const fetch = fakeFetchFor({
      [`${files}index.json`]: `\uFEFF${indexText([])}`,
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    await expect(catalog.list()).resolves.toMatchObject({ plugins: [] })
  })

  it('resolves in-repo https theme URLs that share the catalog files root', async () => {
    const files = OFFICIAL_PROVIDER_CATALOG.files
    const inRepo = `${files}themes/prism-optical.json`
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        {
          type: 'theme',
          id: 'prism-optical',
          name: 'Prism Optical',
          url: inRepo,
        },
      ]),
      [inRepo]: THEME_JSON,
    })
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      fetch,
      index: createOfficialCatalogIndexSession({
        fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    const preview = await catalog.preview({ id: 'prism-optical' })
    expect(preview.plugin.id).toBe('prism-optical')
  })

  it('includes fallback metadata when listing themes from the secondary mirror', async () => {
    const files = OFFICIAL_PROVIDER_CATALOG.files
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetchImpl = fakeFetchFor({
      [`${files}index.json`]: { status: 503 },
      [`${giteeFiles}index.json`]: INDEX_JSON,
    })
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      fetch: fetchImpl,
      index: createOfficialCatalogIndexSession({
        fetch: fetchImpl,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    const listed = await catalog.list()
    expect(listed.fallbackFrom).toBe('github')
    expect(listed.origin).toBe('gitee')
  })

  it('marks themes third-party when the file declares third-party despite an official catalog entry', async () => {
    const files = 'http://127.0.0.1:9999/'
    const text = JSON.stringify({
      ...JSON.parse(THEME_JSON),
      source: 'third-party',
    })
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        {
          type: 'theme',
          id: 'prism-optical',
          name: 'Prism Optical',
          source: 'official',
          url: 'themes/prism-optical.json',
        },
      ]),
      [`${files}themes/prism-optical.json`]: text,
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    const preview = await catalog.preview({ id: 'prism-optical' })
    expect(preview.plugin.origin).toBe('third-party')
  })

  it('previews from a local catalog without public-only fetch restrictions', async () => {
    const files = 'http://127.0.0.1:8123/'
    const fetch = fakeFetchFor({
      [`${files}index.json`]: indexText([
        {
          type: 'theme',
          id: 'prism-optical',
          name: 'Prism Optical',
          url: 'themes/prism-optical.json',
        },
      ]),
      [`${files}themes/prism-optical.json`]: THEME_JSON,
    })
    const catalog = makeThemeCatalog(
      createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      { files, page: files, fetch },
    )
    await expect(catalog.preview({ id: 'prism-optical' })).resolves.toMatchObject({
      plugin: { id: 'prism-optical' },
    })
  })

  it('maps theme plugin download network failures to unreachable without HTTP status', async () => {
    const fetch = vi.fn(async (input: URL | string) => {
      const url = String(input)
      if (url.endsWith('index.json')) {
        return new Response(INDEX_JSON)
      }
      throw new TypeError('offline')
    }) as typeof globalThis.fetch
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      index: createOfficialCatalogIndexSession({
        fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
      fetch,
    })
    await expect(catalog.preview({ id: 'prism-optical' })).rejects.toMatchObject({
      code: ProviderCatalogErrorCode.Unreachable,
      params: undefined,
    })
  })

  it('downloads theme plugins through global fetch when the catalog service omits fetch', async () => {
    const files = 'http://127.0.0.1:9999/'
    const giteeIndex = `${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`
    const routes: Record<string, Route> = {
      [giteeIndex]: { status: 503 },
      [`${files}index.json`]: INDEX_JSON,
      [`${files}themes/prism-optical.json`]: THEME_JSON,
    }
    const injected = fakeFetchFor(routes)
    const original = globalThis.fetch
    globalThis.fetch = injected as typeof globalThis.fetch
    try {
      const catalog = createThemeCatalogService({
        plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
        index: createOfficialCatalogIndexSession({
          filesOverride: files,
          pageOverride: files,
          fetch: injected,
          errors: {
            unreachable: ProviderCatalogErrorCode.Unreachable,
            invalid: ProviderCatalogErrorCode.Invalid,
          },
        }),
      })
      await expect(catalog.preview({ id: 'prism-optical' })).resolves.toMatchObject({
        plugin: { id: 'prism-optical' },
      })
    } finally {
      globalThis.fetch = original
    }
  })

  it('previews themes when only the index session supplies fetch', async () => {
    const files = 'http://127.0.0.1:9999'
    const fetch = fakeFetchFor({
      [`${files}/index.json`]: INDEX_JSON,
      [`${files}/themes/prism-optical.json`]: THEME_JSON,
    })
    const catalog = createThemeCatalogService({
      plugins: createThemePluginService({ dir: path.join(root, 'theme-plugins') }),
      fetch,
      index: createOfficialCatalogIndexSession({
        filesOverride: files,
        pageOverride: files,
        fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.preview({ id: 'prism-optical' })).resolves.toMatchObject({
      plugin: { id: 'prism-optical' },
    })
  })
})
