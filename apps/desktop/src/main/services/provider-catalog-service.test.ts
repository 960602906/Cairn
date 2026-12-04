import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import {
  createOfficialCatalogIndexSession,
  OFFICIAL_CATALOG_SOURCES,
  resetOfficialCatalogIndexSessionForTests,
} from './official-catalog-index.js'
import {
  createProviderCatalogService,
  OFFICIAL_PROVIDER_CATALOG,
  ProviderCatalogErrorCode,
} from './provider-catalog-service.js'
import { createProviderPluginService } from './provider-plugin-service.js'

const FILES = OFFICIAL_PROVIDER_CATALOG.files

const plugin = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  id: 'acme',
  name: 'Acme Cloud',
  version: '1.1.0',
  icon: 'icons/acme.svg',
  providers: [
    {
      id: 'gateway',
      name: 'Acme Gateway',
      kind: 'openai',
      baseUrl: 'https://api.acme.example/v1',
      icon: './gateway.png',
      regions: [
        { id: 'global', baseUrl: 'https://api.acme.example/v1' },
        { id: 'cn', baseUrl: 'https://api.acme.example.cn/v1' },
      ],
    },
  ],
  ...over,
})

const index = {
  schemaVersion: 1,
  plugins: [
    {
      id: 'acme',
      name: 'Acme Cloud',
      version: '1.1.0',
      description: 'Hosted gateway',
      homepage: 'https://acme.example',
      icon: 'icons/acme.svg',
      url: 'plugins/acme/plugin.json',
      type: 'provider',
      author: 'Cairn',
      source: 'official',
    },
    // 以后的插件种类：当前 Cairn 跳过
    { id: 'night', name: 'Night theme', type: 'theme', source: 'official' },
    { id: 'weird', name: 'Weird source', source: 'unknown-value', url: 'plugins/beta.json' },
    { id: 'beta', name: 'Beta' },
    { id: 'gamma', name: 'Gamma', url: `${FILES}plugins/gamma.json` },
    { id: 'legacy', name: 'Legacy', path: 'plugins/old-name.json' },
    { id: 'elsewhere', name: 'Elsewhere', url: 'https://evil.example/plugin.json' },
    { id: 'beta', name: 'Duplicate beta' },
    { id: 'Bad ID', name: 'Skipped' },
    { id: 'escape', name: 'Escape', path: '../outside.json' },
    'not an object',
  ],
}

type Routes = Record<string, string | number>

function fakeFetch(routes: Routes) {
  return vi.fn(async (input: URL | string) => {
    const route = routes[String(input)]
    if (route === undefined) return new Response('missing', { status: 404 })
    if (typeof route === 'number') return new Response(null, { status: route })
    return new Response(route)
  })
}

let dir: string
beforeEach(() => {
  resetOfficialCatalogIndexSessionForTests()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-catalog-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function withGiteeUnreachable(routes: Routes): Routes {
  const giteeIndex = `${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`
  if (routes[giteeIndex] === undefined) routes[giteeIndex] = 503
  return routes
}

function setup(routes: Routes, now = () => 0) {
  const fetch = fakeFetch(withGiteeUnreachable(routes))
  const plugins = createProviderPluginService({ dir: path.join(dir, 'provider-plugins') })
  const index = createOfficialCatalogIndexSession({
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
    errors: {
      unreachable: 'providers.catalog.unreachable',
      invalid: 'providers.catalog.invalid',
    },
  })
  const catalog = createProviderCatalogService({
    plugins,
    index,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
  })
  return { fetch, plugins, catalog }
}

function catalogWithFetch(
  plugins: ReturnType<typeof createProviderPluginService>,
  fetch: typeof globalThis.fetch,
  filesOverride?: string,
) {
  return createProviderCatalogService({
    plugins,
    fetch,
    index: createOfficialCatalogIndexSession({
      ...(filesOverride ? { filesOverride, pageOverride: filesOverride } : {}),
      fetch,
      errors: {
        unreachable: ProviderCatalogErrorCode.Unreachable,
        invalid: ProviderCatalogErrorCode.Invalid,
      },
    }),
  })
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(RpcError)
    return (error as RpcError).code
  }
  throw new Error('expected an error')
}

describe('official provider catalog (ADR-0050)', () => {
  it('refetches the index after the in-memory TTL expires', async () => {
    let clock = 0
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) }, () => clock)
    await catalog.list()
    fetch.mockClear()
    clock = 61_000
    await catalog.list()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('index.json'))).toBe(true)
  })

  it('lists valid entries from index.json and resolves their icons in the repository', async () => {
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    const listed = await catalog.list()
    expect(listed.origin).toBe('github')
    expect(listed.pinned).toBe(false)
    expect(listed.source).toBe('https://github.com/960602906/cairn-provider-plugins')
    expect(listed.plugins).toEqual([
      {
        id: 'acme',
        name: 'Acme Cloud',
        author: 'Cairn',
        source: 'official',
        version: '1.1.0',
        description: 'Hosted gateway',
        homepage: 'https://acme.example',
        icon: `${FILES}icons/acme.svg`,
      },
      // 其他声明值与省略（当前目录仓库 main 的格式）都按第三方处理
      { id: 'weird', name: 'Weird source', source: 'third-party' },
      { id: 'beta', name: 'Beta', source: 'third-party' },
      { id: 'gamma', name: 'Gamma', source: 'third-party' },
      { id: 'legacy', name: 'Legacy', source: 'third-party' },
    ])
    // 一分钟内复用目录（双源首次竞速各拉一次 index）
    await catalog.list()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(
      expect.arrayContaining([
        'https://raw.githubusercontent.com/960602906/cairn-provider-plugins/main/index.json',
        `${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`,
      ]),
    )
  })

  it('previews a plugin from the repository, then installs exactly that content', async () => {
    const text = JSON.stringify(plugin())
    const { catalog, plugins } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}plugins/acme/plugin.json`]: text,
    })
    const preview = await catalog.preview({ id: 'acme' })
    expect(preview.sha256).toBe(createHash('sha256').update(text).digest('hex'))
    expect(preview.replaces).toBe(false)
    expect(preview.plugin).toMatchObject({
      id: 'acme',
      icon: `${FILES}icons/acme.svg`,
      templates: [{ id: 'acme.gateway', icon: `${FILES}gateway.png` }],
    })
    expect(plugins.list().plugins).toEqual([])

    const done = await catalog.install({ id: 'acme', sha256: preview.sha256 })
    expect(done).toMatchObject({ installed: true, replaces: false })
    // 相对图标一律相对仓库根目录；写入的是解析后的地址，之后扫描插件目录也能显示
    const installed = plugins.list().plugins
    expect(installed[0]).toMatchObject({ icon: `${FILES}icons/acme.svg` })
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, 'provider-plugins', 'acme.json'), 'utf8'),
    )
    expect(written.providers[0].icon).toBe(`${FILES}gateway.png`)
  })

  it('refuses to install content that changed after the preview', async () => {
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}plugins/acme/plugin.json`]: JSON.stringify(plugin()),
    }
    const { catalog } = setup(routes)
    const preview = await catalog.preview({ id: 'acme' })
    routes[`${FILES}plugins/acme/plugin.json`] = JSON.stringify(plugin({ version: '9' }))
    // 没有本次预览的内容时重新下载，再比对摘要
    expect(await codeOf(catalog.install({ id: 'acme', sha256: 'f'.repeat(64) }))).toBe(
      'providers.catalog.changed',
    )
    expect(await codeOf(catalog.install({ id: 'acme', sha256: preview.sha256 }))).toBe(
      'providers.catalog.changed',
    )
  })

  it('finds plugin files by url, path or the default location, and checks the plugin id', async () => {
    const { catalog, fetch } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}plugins/beta.json`]: JSON.stringify(plugin()),
      [`${FILES}plugins/gamma.json`]: JSON.stringify(plugin({ id: 'gamma' })),
      [`${FILES}plugins/old-name.json`]: JSON.stringify(plugin({ id: 'legacy' })),
    })
    expect(await codeOf(catalog.preview({ id: 'beta' }))).toBe('providers.catalog.invalid')
    expect((await catalog.preview({ id: 'gamma' })).plugin.id).toBe('gamma')
    expect((await catalog.preview({ id: 'legacy' })).plugin.id).toBe('legacy')
    // 指向仓库以外的项不出现，也不会被下载
    expect(await codeOf(catalog.preview({ id: 'elsewhere' }))).toBe('providers.catalog.not_found')
    expect(await codeOf(catalog.preview({ id: 'missing' }))).toBe('providers.catalog.not_found')
    expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain(
      'https://evil.example/plugin.json',
    )
  })

  it('asks for a newer Cairn when the index format is newer', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({ schemaVersion: 2, plugins: [] }),
    })
    expect(await codeOf(catalog.list())).toBe('providers.catalog.unsupported_version')
  })

  it('reports an unreachable or invalid catalog clearly', async () => {
    expect(await codeOf(setup({}).catalog.list())).toBe('providers.catalog.unreachable')
    const base = 'http://127.0.0.1:9/'
    const down = catalogWithFetch(
      createProviderPluginService({ dir }),
      fakeFetch({ [`${base}index.json`]: 503 }) as unknown as typeof globalThis.fetch,
      base,
    )
    try {
      await down.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'providers.catalog.unreachable',
        params: { status: 503 },
      })
    }
    const offline = catalogWithFetch(createProviderPluginService({ dir }), (async () => {
      throw new TypeError('offline')
    }) as unknown as typeof globalThis.fetch)
    try {
      await offline.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'providers.catalog.unreachable',
        params: { bothFailed: true },
      })
    }
    for (const body of [
      '{',
      JSON.stringify({ schemaVersion: '1', plugins: [] }),
      'x'.repeat(600_000),
    ]) {
      resetOfficialCatalogIndexSessionForTests()
      expect(await codeOf(setup({ [`${FILES}index.json`]: body }).catalog.list())).toBe(
        'providers.catalog.invalid',
      )
    }
    // 插件文件本身无效时报插件的错误码
    resetOfficialCatalogIndexSessionForTests()
    const broken = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}plugins/beta.json`]: '{"schemaVersion":1}',
    })
    expect(await codeOf(broken.catalog.preview({ id: 'beta' }))).toBe('providers.plugin.invalid')
  })

  it('uses the global fetch implementation when no fetch is injected', async () => {
    const original = globalThis.fetch
    const fetch = vi.fn(async () => new Response(JSON.stringify({ schemaVersion: 1, plugins: [] })))
    globalThis.fetch = fetch as typeof globalThis.fetch
    try {
      const catalog = catalogWithFetch(
        createProviderPluginService({ dir }),
        fetch as unknown as typeof globalThis.fetch,
      )
      const listed = await catalog.list()
      expect(listed.plugins).toEqual([])
      expect(fetch).toHaveBeenCalled()
    } finally {
      globalThis.fetch = original
    }
  })

  it('maps generic fetch failures to unreachable without HTTP status', async () => {
    const catalog = catalogWithFetch(
      createProviderPluginService({ dir }),
      vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    )
    expect(await codeOf(catalog.list())).toBe('providers.catalog.unreachable')
  })

  it('can point at a local catalog for development and tests', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8123/index.json': JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = catalogWithFetch(
      createProviderPluginService({ dir }),
      fetch as unknown as typeof globalThis.fetch,
      'http://127.0.0.1:8123/',
    )
    await expect(catalog.list()).resolves.toEqual({
      source: 'http://127.0.0.1:8123/',
      origin: 'github',
      pinned: false,
      plugins: [],
    })
  })

  it('serves the documented example index and plugin as a catalog', async () => {
    const examples = path.resolve(import.meta.dirname, '../../../../../docs/dev/examples')
    const { catalog } = setup({
      [`${FILES}index.json`]: fs.readFileSync(
        path.join(examples, 'provider-catalog-index.example.json'),
        'utf8',
      ),
      [`${FILES}plugins/acme.json`]: fs.readFileSync(
        path.join(examples, 'provider-plugin.example.json'),
        'utf8',
      ),
    })
    const listed = await catalog.list()
    expect(listed.plugins).toEqual([
      expect.objectContaining({
        id: 'acme',
        icon: `${FILES}icons/acme.svg`,
        author: 'Acme Inc.',
        source: 'third-party',
      }),
    ])
    const preview = await catalog.preview({ id: 'acme' })
    expect(preview.plugin.version).toBe(listed.plugins[0]!.version)
    expect(preview.plugin).toMatchObject({ author: 'Acme Inc.', origin: 'third-party' })
    expect(preview.plugin.icon).toBe(`${FILES}icons/acme.svg`)
    expect(preview.plugin.templates[0]).toMatchObject({
      homepage: 'https://acme.example/gateway',
      icon: `${FILES}icons/acme-gateway.png`,
    })
  })

  it('accepts catalog indexes whose schema version matches the supported number', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    await expect(catalog.list()).resolves.toEqual(
      expect.objectContaining({
        plugins: [],
        origin: 'github',
      }),
    )
  })

  it('marks a plugin official only when the catalog entry and the plugin file both say so', async () => {
    const official = { ...(index.plugins[0] as object), url: 'plugins/acme.json' }
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          official,
          { id: 'claims', name: 'Claims', source: 'third-party', url: 'plugins/claims.json' },
          { id: 'mixed', name: 'Mixed', source: 'official', url: 'plugins/mixed.json' },
          { id: 'bare', name: 'Bare', url: 'plugins/bare.json' },
        ],
      }),
      // 插件文件没写 source：按目录项
      [`${FILES}plugins/acme.json`]: JSON.stringify(plugin({ author: 'Cairn' })),
      // 插件文件自称官方，但目录项是第三方
      [`${FILES}plugins/claims.json`]: JSON.stringify(plugin({ id: 'claims', source: 'official' })),
      // 目录项是官方，插件文件却写第三方
      [`${FILES}plugins/mixed.json`]: JSON.stringify(
        plugin({ id: 'mixed', source: 'third-party' }),
      ),
      // 两边都没写（当前目录仓库 main 的格式）
      [`${FILES}plugins/bare.json`]: JSON.stringify(plugin({ id: 'bare' })),
    }
    const { catalog, plugins } = setup(routes)
    const origins: Record<string, string> = {}
    for (const id of ['acme', 'claims', 'mixed', 'bare']) {
      const preview = await catalog.preview({ id })
      origins[id] = preview.plugin.origin
      await catalog.install({ id, sha256: preview.sha256 })
    }
    expect(origins).toEqual({
      acme: 'official',
      claims: 'third-party',
      mixed: 'third-party',
      bare: 'third-party',
    })
    expect(
      Object.fromEntries(plugins.list().plugins.map((p) => [p.id, [p.origin, p.author]])),
    ).toEqual({
      acme: ['official', 'Cairn'],
      bare: ['third-party', undefined],
      claims: ['third-party', undefined],
      mixed: ['third-party', undefined],
    })
  })

  it('refuses a plugin file whose type is not provider', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}plugins/beta.json`]: JSON.stringify(plugin({ id: 'beta', type: 'theme' })),
    })
    expect(await codeOf(catalog.preview({ id: 'beta' }))).toBe('providers.plugin.unsupported_type')
  })

  it('falls back to Gitee when GitHub is unreachable and reports fallback metadata', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: 503,
      [`${giteeFiles}index.json`]: JSON.stringify(index),
    })
    const indexSession = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof globalThis.fetch,
      errors: {
        unreachable: 'providers.catalog.unreachable',
        invalid: 'providers.catalog.invalid',
      },
    })
    const plugins = createProviderPluginService({ dir: path.join(dir, 'provider-plugins') })
    const catalog = createProviderCatalogService({ plugins, index: indexSession })
    const listed = await catalog.list()
    expect(listed.origin).toBe('gitee')
    expect(listed.fallbackFrom).toBe('github')
    expect(listed.source).toBe(OFFICIAL_CATALOG_SOURCES.gitee.page)
  })

  it('loads from a pinned source only', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${giteeFiles}index.json`]: JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const indexSession = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof globalThis.fetch,
      errors: {
        unreachable: 'providers.catalog.unreachable',
        invalid: 'providers.catalog.invalid',
      },
    })
    const plugins = createProviderPluginService({ dir: path.join(dir, 'provider-plugins') })
    const catalog = createProviderCatalogService({ plugins, index: indexSession })
    const listed = await catalog.list({ pin: 'gitee' })
    expect(listed.origin).toBe('gitee')
    expect(listed.pinned).toBe(true)
    expect(listed.plugins).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]![0])).toBe(`${giteeFiles}index.json`)
  })

  it('lists minimal entries without optional catalog metadata fields', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ id: 'min', name: 'Min', type: 'provider' }],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins).toEqual([{ id: 'min', name: 'Min', source: 'third-party' }])
  })

  it('treats malformed plugin JSON as third-party when inferring origin', async () => {
    const plugins = createProviderPluginService({ dir: path.join(dir, 'provider-plugins') })
    const previewText = vi.spyOn(plugins, 'previewText').mockImplementation((_text, ctx) => {
      expect(ctx.origin).toBe('third-party')
      throw new RpcError('providers.plugin.invalid')
    })
    const fetch = fakeFetch(
      withGiteeUnreachable({
        [`${FILES}index.json`]: JSON.stringify({
          schemaVersion: 1,
          plugins: [
            {
              id: 'broken',
              name: 'Broken',
              type: 'provider',
              source: 'official',
              url: 'plugins/broken.json',
            },
          ],
        }),
        [`${FILES}plugins/broken.json`]: 'not-json',
      }),
    )
    const catalog = createProviderCatalogService({
      plugins,
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(catalog.preview({ id: 'broken' }))).toBe('providers.plugin.invalid')
    expect(previewText).toHaveBeenCalled()
  })

  it('rejects oversized plugin downloads as invalid catalog content', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ id: 'huge', name: 'Huge', type: 'provider', url: 'plugins/huge.json' }],
      }),
      [`${FILES}plugins/huge.json`]: 'x'.repeat(300_000),
    })
    expect(await codeOf(catalog.preview({ id: 'huge' }))).toBe('providers.catalog.invalid')
  })

  it('previews from a local catalog without public-only fetch restrictions', async () => {
    const base = 'http://127.0.0.1:8123/'
    const text = JSON.stringify(plugin({ id: 'local' }))
    const fetch = fakeFetch({
      [`${base}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ id: 'local', name: 'Local', type: 'provider', url: 'plugins/local.json' }],
      }),
      [`${base}plugins/local.json`]: text,
    })
    const catalog = catalogWithFetch(
      createProviderPluginService({ dir }),
      fetch as unknown as typeof globalThis.fetch,
      base,
    )
    const preview = await catalog.preview({ id: 'local' })
    expect(preview.plugin.id).toBe('local')
  })

  it('lists plugins when the catalog service omits its own fetch implementation', async () => {
    const fetch = fakeFetch(withGiteeUnreachable({ [`${FILES}index.json`]: JSON.stringify(index) }))
    const plugins = createProviderPluginService({ dir: path.join(dir, 'provider-plugins') })
    const indexSession = createOfficialCatalogIndexSession({
      fetch: fetch as unknown as typeof globalThis.fetch,
      errors: {
        unreachable: ProviderCatalogErrorCode.Unreachable,
        invalid: ProviderCatalogErrorCode.Invalid,
      },
    })
    const catalog = createProviderCatalogService({ plugins, index: indexSession })
    const listed = await catalog.list()
    expect(listed.plugins.length).toBeGreaterThan(0)
  })

  it('lists entries with optional catalog metadata fields when present', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: 'rich',
            name: 'Rich',
            type: 'provider',
            author: 'Labs',
            description: 'Desc',
            version: '2.0.0',
            homepage: 'https://example.com',
            icon: 'icons/rich.svg',
            url: 'plugins/rich.json',
          },
        ],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]).toEqual({
      id: 'rich',
      name: 'Rich',
      author: 'Labs',
      description: 'Desc',
      version: '2.0.0',
      homepage: 'https://example.com',
      icon: `${FILES}icons/rich.svg`,
      source: 'third-party',
    })
  })

  it('keeps official origin when the plugin file also declares official explicitly', async () => {
    const text = JSON.stringify(plugin({ source: 'official', author: 'Cairn' }))
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: 'acme',
            name: 'Acme Cloud',
            type: 'provider',
            source: 'official',
            url: 'plugins/acme.json',
          },
        ],
      }),
      [`${FILES}plugins/acme.json`]: text,
    })
    const preview = await catalog.preview({ id: 'acme' })
    expect(preview.plugin.origin).toBe('official')
  })

  it('reports HTTP status when a plugin file fetch fails', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}plugins/acme/plugin.json`]: 502,
    })
    try {
      await catalog.preview({ id: 'acme' })
      throw new Error('expected preview to fail')
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'providers.catalog.unreachable',
        params: { status: 502 },
      })
    }
  })

  it('reuses parsed catalog entries within the service TTL without refetching index.json', async () => {
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    await catalog.list()
    fetch.mockClear()
    await catalog.list()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('index.json'))).toBe(false)
  })

  it('parses index.json that starts with a UTF-8 BOM', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: `\uFEFF${JSON.stringify({ schemaVersion: 1, plugins: [] })}`,
    })
    await expect(catalog.list()).resolves.toMatchObject({ plugins: [] })
  })

  it('resolves in-repo https plugin URLs that share the catalog files root', async () => {
    const inRepo = `${FILES}plugins/inrepo.json`
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ id: 'inrepo', name: 'In repo', type: 'provider', url: inRepo }],
      }),
      [inRepo]: JSON.stringify(plugin({ id: 'inrepo' })),
    })
    const preview = await catalog.preview({ id: 'inrepo' })
    expect(preview.plugin.id).toBe('inrepo')
  })

  it('resolves relative plugin paths that contain empty segments', async () => {
    const text = JSON.stringify(plugin({ id: 'dotted' }))
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { id: 'dotted', name: 'Dotted', type: 'provider', path: 'plugins/./dotted.json' },
        ],
      }),
      [`${FILES}plugins/dotted.json`]: text,
    })
    const preview = await catalog.preview({ id: 'dotted' })
    expect(preview.plugin.id).toBe('dotted')
  })

  it('marks plugins third-party when the file declares third-party despite an official catalog entry', async () => {
    const text = JSON.stringify(plugin({ id: 'mixed', source: 'third-party' }))
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: 'mixed',
            name: 'Mixed',
            type: 'provider',
            source: 'official',
            url: 'plugins/mixed.json',
          },
        ],
      }),
      [`${FILES}plugins/mixed.json`]: text,
    })
    const preview = await catalog.preview({ id: 'mixed' })
    expect(preview.plugin.origin).toBe('third-party')
  })

  it('includes fallback metadata when listing from the secondary mirror', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: 503,
      [`${giteeFiles}index.json`]: JSON.stringify(index),
    })
    const plugins = createProviderPluginService({ dir: path.join(dir, 'provider-plugins') })
    const catalog = createProviderCatalogService({
      plugins,
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    const listed = await catalog.list()
    expect(listed.fallbackFrom).toBe('github')
    expect(listed.origin).toBe('gitee')
  })

  it('downloads plugins through global fetch when the catalog service omits fetch', async () => {
    const text = JSON.stringify(plugin({ id: 'global' }))
    const routes = withGiteeUnreachable({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ id: 'global', name: 'Global', type: 'provider', url: 'plugins/global.json' }],
      }),
      [`${FILES}plugins/global.json`]: text,
    })
    const injected = fakeFetch(routes)
    const original = globalThis.fetch
    globalThis.fetch = injected as typeof globalThis.fetch
    try {
      const catalog = createProviderCatalogService({
        plugins: createProviderPluginService({ dir: path.join(dir, 'provider-plugins') }),
        index: createOfficialCatalogIndexSession({
          fetch: injected as unknown as typeof globalThis.fetch,
          errors: {
            unreachable: ProviderCatalogErrorCode.Unreachable,
            invalid: ProviderCatalogErrorCode.Invalid,
          },
        }),
      })
      const preview = await catalog.preview({ id: 'global' })
      expect(preview.plugin.id).toBe('global')
    } finally {
      globalThis.fetch = original
    }
  })

  it('treats official catalog entries as official when the plugin file omits source', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: 'nosrc',
            name: 'No source',
            type: 'provider',
            source: 'official',
            url: 'plugins/nosrc.json',
          },
        ],
      }),
      [`${FILES}plugins/nosrc.json`]: JSON.stringify(plugin({ id: 'nosrc' })),
    })
    const preview = await catalog.preview({ id: 'nosrc' })
    expect(preview.plugin.origin).toBe('official')
  })

  it('infers origin from plugin bytes that start with a UTF-8 BOM', async () => {
    const text = `\uFEFF${JSON.stringify(plugin({ id: 'bom', source: 'official', author: 'Cairn' }))}`
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: 'bom',
            name: 'BOM',
            type: 'provider',
            source: 'official',
            url: 'plugins/bom.json',
          },
        ],
      }),
      [`${FILES}plugins/bom.json`]: text,
    })
    const preview = await catalog.preview({ id: 'bom' })
    expect(preview.plugin.origin).toBe('official')
  })

  it('maps plugin download network failures to unreachable without HTTP status', async () => {
    const fetch = vi.fn(async (input: URL | string) => {
      const url = String(input)
      if (url.endsWith('index.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            plugins: [
              {
                id: 'acme',
                name: 'Acme Cloud',
                type: 'provider',
                url: 'plugins/acme/plugin.json',
              },
            ],
          }),
        )
      }
      throw new TypeError('offline')
    })
    const catalog = createProviderCatalogService({
      plugins: createProviderPluginService({ dir: path.join(dir, 'provider-plugins') }),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: ProviderCatalogErrorCode.Unreachable,
          invalid: ProviderCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.preview({ id: 'acme' })).rejects.toMatchObject({
      code: ProviderCatalogErrorCode.Unreachable,
      params: undefined,
    })
  })
})
