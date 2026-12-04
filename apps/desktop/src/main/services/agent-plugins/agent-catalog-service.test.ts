import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_EXPLORER_PLUGIN_TEXT, BUILTIN_TOOL_CATALOG } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import {
  createOfficialCatalogIndexSession,
  OFFICIAL_CATALOG_SOURCES,
  resetOfficialCatalogIndexSessionForTests,
} from '../official-catalog-index.js'
import {
  AgentCatalogErrorCode,
  createAgentCatalogService,
  OFFICIAL_AGENT_CATALOG,
} from './agent-catalog-service.js'
import { createAgentPluginService } from './agent-plugin-service.js'
import { SafeFetchError } from '../safe-fetch.js'

const FILES = OFFICIAL_AGENT_CATALOG.files

const index = {
  schemaVersion: 1,
  plugins: [
    {
      type: 'agent',
      id: 'agent-explorer',
      name: '代码探索员 / Explorer',
      agentName: { 'en-US': 'Explorer', 'zh-CN': '代码探索员' },
      author: 'Cairn',
      source: 'official',
      version: '1.0.0',
      url: 'agents/agent-explorer.json',
    },
    { id: 'acme', name: 'Acme', type: 'provider', url: 'plugins/acme.json' },
    { id: 'agent-explorer', name: 'dup', type: 'agent', url: 'agents/agent-explorer.json' },
    {
      id: 'claims',
      name: 'Claims',
      type: 'agent',
      source: 'third-party',
      url: 'agents/claims.json',
    },
    { id: 'elsewhere', name: 'Elsewhere', type: 'agent', url: 'https://evil.example/a.json' },
    'not an object',
  ],
}

type Routes = Record<string, string | number>

const fakeFetch = (routes: Routes) =>
  vi.fn(async (input: URL | string) => {
    const route = routes[String(input)]
    if (route === undefined) return new Response('missing', { status: 404 })
    if (typeof route === 'number') return new Response(null, { status: route })
    return new Response(route)
  })

let dir: string
beforeEach(() => {
  resetOfficialCatalogIndexSessionForTests()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-agent-catalog-'))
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
  const plugins = createAgentPluginService({
    dir: path.join(dir, 'agent-plugins'),
    validationContext: () => ({
      knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
      mcpServers: [],
      mcpTools: [],
      skillNames: [],
      hasModel: () => true,
    }),
  })
  const index = createOfficialCatalogIndexSession({
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
    errors: {
      unreachable: 'agents.catalog.unreachable',
      invalid: 'agents.catalog.invalid',
    },
  })
  const catalog = createAgentCatalogService({
    plugins,
    index,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
  })
  return { fetch, plugins, catalog }
}

const agentValidation = () => ({
  knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
  mcpServers: [],
  mcpTools: [],
  skillNames: [],
  hasModel: () => true,
})

function agentPluginsAt(sub: string) {
  return createAgentPluginService({
    dir: path.join(dir, sub),
    validationContext: agentValidation,
  })
}

function catalogWithFetch(
  plugins: ReturnType<typeof createAgentPluginService>,
  fetch: typeof globalThis.fetch,
  filesOverride?: string,
) {
  return createAgentCatalogService({
    plugins,
    fetch,
    index: createOfficialCatalogIndexSession({
      ...(filesOverride ? { filesOverride, pageOverride: filesOverride } : {}),
      fetch,
      errors: {
        unreachable: AgentCatalogErrorCode.Unreachable,
        invalid: AgentCatalogErrorCode.Invalid,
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

describe('official agent catalog (ADR-0057)', () => {
  it('refetches the index after the in-memory TTL expires', async () => {
    let clock = 0
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) }, () => clock)
    await catalog.list()
    fetch.mockClear()
    clock = 61_000
    await catalog.list()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('index.json'))).toBe(true)
  })
  it('lists only type agent entries and uses agentName for display', async () => {
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    const listed = await catalog.list()
    expect(listed.plugins.map((item) => item.id)).toEqual(['agent-explorer', 'claims'])
    expect(listed.plugins).toEqual([
      {
        id: 'agent-explorer',
        name: { 'en-US': 'Explorer', 'zh-CN': '代码探索员' },
        author: 'Cairn',
        source: 'official',
        version: '1.0.0',
        icon: 'sparkles',
      },
      {
        id: 'claims',
        name: { 'zh-CN': 'Claims', 'en-US': 'Claims' },
        source: 'third-party',
      },
    ])
    await catalog.list()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('previews and installs agent plugin from agents/ path', async () => {
    const text = AGENT_EXPLORER_PLUGIN_TEXT
    const { catalog, plugins } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: text,
    })
    const preview = await catalog.preview({ id: 'agent-explorer' })
    expect(preview.sha256).toBe(createHash('sha256').update(text).digest('hex'))
    expect(preview.plugin.displayName['en-US']).toBe('Explorer')
    expect(plugins.list().plugins).toEqual([])

    const done = await catalog.install({ id: 'agent-explorer', sha256: preview.sha256 })
    expect(done.installed).toBe(true)
    expect(plugins.list().plugins[0]?.id).toBe('agent-explorer')
  })

  it('refuses same-version catalog reinstall when the plugin is already installed', async () => {
    const text = AGENT_EXPLORER_PLUGIN_TEXT
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: text,
    })
    const preview = await catalog.preview({ id: 'agent-explorer' })
    await catalog.install({ id: 'agent-explorer', sha256: preview.sha256 })
    expect(await codeOf(catalog.install({ id: 'agent-explorer', sha256: preview.sha256 }))).toBe(
      AgentCatalogErrorCode.AlreadyInstalled,
    )
  })

  it('rejects installing an unknown catalog entry', async () => {
    const { catalog } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    expect(await codeOf(catalog.install({ id: 'missing', sha256: 'f'.repeat(64) }))).toBe(
      'agents.catalog.not_found',
    )
  })

  it('refuses to install content that changed after the preview', async () => {
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    }
    const { catalog } = setup(routes)
    const preview = await catalog.preview({ id: 'agent-explorer' })
    routes[`${FILES}agents/agent-explorer.json`] = AGENT_EXPLORER_PLUGIN_TEXT.replace(
      '1.0.0',
      '9.0.0',
    )
    expect(await codeOf(catalog.install({ id: 'agent-explorer', sha256: 'f'.repeat(64) }))).toBe(
      'agents.catalog.changed',
    )
    expect(await codeOf(catalog.install({ id: 'agent-explorer', sha256: preview.sha256 }))).toBe(
      'agents.catalog.changed',
    )
  })

  it('rejects oversize index payloads', async () => {
    expect(
      await codeOf(setup({ [`${FILES}index.json`]: 'x'.repeat(600_000) }).catalog.list()),
    ).toBe('agents.catalog.invalid')
  })

  it('reports unreachable, invalid, and unsupported catalog versions', async () => {
    expect(await codeOf(setup({}).catalog.list())).toBe('agents.catalog.unreachable')
    const base = 'http://127.0.0.1:9/'
    const down = catalogWithFetch(
      agentPluginsAt('agents'),
      fakeFetch({ [`${base}index.json`]: 503 }) as unknown as typeof globalThis.fetch,
      base,
    )
    try {
      await down.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'agents.catalog.unreachable',
        params: { status: 503 },
      })
    }
    expect(
      await codeOf(
        setup({
          [`${FILES}index.json`]: JSON.stringify({ schemaVersion: 2, plugins: [] }),
        }).catalog.list(),
      ),
    ).toBe('agents.catalog.unsupported_version')
    resetOfficialCatalogIndexSessionForTests()
    for (const body of ['{', JSON.stringify({ schemaVersion: '1', plugins: [] })]) {
      resetOfficialCatalogIndexSessionForTests()
      expect(await codeOf(setup({ [`${FILES}index.json`]: body }).catalog.list())).toBe(
        'agents.catalog.invalid',
      )
    }
    expect(await codeOf(catalogPreviewMissing())).toBe('agents.catalog.not_found')
  })

  it('uses the same string for both locales when the index name has no slash', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Mononym',
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({ 'zh-CN': 'Mononym', 'en-US': 'Mononym' })
  })

  it('resolves catalog list icons from envelope, agentIcon metadata, or official defaults', async () => {
    const customIndex = {
      schemaVersion: 1,
      plugins: [
        {
          type: 'agent',
          id: 'agent-writer',
          name: 'Writer',
          source: 'official',
          icon: 'icons/writer.svg',
          agentIcon: 'file-text',
          url: 'agents/agent-writer.json',
        },
        {
          type: 'agent',
          id: 'agent-planner',
          name: 'Planner',
          source: 'official',
          agentIcon: 'list-checks',
          url: 'agents/agent-planner.json',
        },
      ],
    }
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify(customIndex),
      [`${FILES}icons/writer.svg`]: '<svg/>',
    })
    const listed = await catalog.list()
    expect(listed.plugins.find((item) => item.id === 'agent-writer')?.icon).toBe(
      `${FILES}icons/writer.svg`,
    )
    expect(listed.plugins.find((item) => item.id === 'agent-planner')?.icon).toBe('list-checks')
  })

  it('ignores invalid agentName metadata on index entries', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Fallback / Name',
            agentName: { bad: 'value' },
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({ 'zh-CN': 'Fallback', 'en-US': 'Name' })
    expect(listed.plugins[0]).not.toHaveProperty('agentName')
  })

  it('falls back to split index names and lists metadata fields', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: '中文名 / English',
            description: 'desc',
            homepage: 'https://example.com',
            icon: 'icons/explorer.svg',
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]).toMatchObject({
      description: 'desc',
      homepage: 'https://example.com',
      name: { 'zh-CN': '中文名', 'en-US': 'English' },
    })
    expect(listed.plugins[0]?.icon).toContain('icons/explorer.svg')
  })

  it('refetches the catalog index after the cache ttl', async () => {
    let now = 0
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) }, () => now)
    await catalog.list()
    now = 60_001
    await catalog.list()
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('re-downloads on install and verifies the preview sha256', async () => {
    const text = AGENT_EXPLORER_PLUGIN_TEXT
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: text,
    }
    const { catalog, fetch } = setup(routes)
    const preview = await catalog.preview({ id: 'agent-explorer' })
    const callsBefore = fetch.mock.calls.length
    await catalog.install({ id: 'agent-explorer', sha256: preview.sha256 })
    expect(fetch.mock.calls.length).toBe(callsBefore + 1)
  })

  it('marks third-party when the plugin file declares a non-official source', async () => {
    const thirdPartyText = AGENT_EXPLORER_PLUGIN_TEXT.replace(
      '"source": "official"',
      '"source": "third-party"',
    )
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'agent-explorer',
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: thirdPartyText,
    }
    const { catalog } = setup(routes)
    expect((await catalog.preview({ id: 'agent-explorer' })).plugin.origin).toBe('third-party')
  })

  it('uses the global fetch implementation when none is injected', async () => {
    const original = globalThis.fetch
    const fetch = vi.fn(async () => new Response(JSON.stringify({ schemaVersion: 1, plugins: [] })))
    globalThis.fetch = fetch as typeof globalThis.fetch
    try {
      const catalog = catalogWithFetch(
        agentPluginsAt('global-fetch'),
        fetch as unknown as typeof globalThis.fetch,
      )
      await catalog.list()
      expect(fetch).toHaveBeenCalled()
    } finally {
      globalThis.fetch = original
    }
  })

  it('loads plugins from the default agents path and reports unreachable without status', async () => {
    const text = AGENT_EXPLORER_PLUGIN_TEXT
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { type: 'agent', id: 'agent-explorer', name: 'agent-explorer', source: 'official' },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: text,
    })
    await expect(catalog.preview({ id: 'agent-explorer' })).resolves.toMatchObject({
      plugin: { id: 'agent-explorer' },
    })
    const offline = catalogWithFetch(
      agentPluginsAt('offline'),
      vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    )
    try {
      await offline.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'agents.catalog.unreachable',
        params: { bothFailed: true },
      })
    }
  })

  it('finds agent plugins by path or default agents location', async () => {
    const gamma = AGENT_EXPLORER_PLUGIN_TEXT.replaceAll('agent-explorer', 'agent-gamma')
    const legacy = AGENT_EXPLORER_PLUGIN_TEXT.replaceAll('agent-explorer', 'agent-legacy')
    const { catalog, fetch } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { type: 'agent', id: 'agent-gamma', name: 'Gamma', url: 'agents/gamma.json' },
          { type: 'agent', id: 'agent-legacy', name: 'Legacy', path: 'agents/old-name.json' },
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            url: 'agents/agent-explorer.json',
          },
          { type: 'agent', id: 'elsewhere', name: 'Elsewhere', url: 'https://evil.example/a.json' },
        ],
      }),
      [`${FILES}agents/gamma.json`]: gamma,
      [`${FILES}agents/old-name.json`]: legacy,
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    expect((await catalog.preview({ id: 'agent-gamma' })).plugin.id).toBe('agent-gamma')
    expect((await catalog.preview({ id: 'agent-legacy' })).plugin.id).toBe('agent-legacy')
    expect(await codeOf(catalog.preview({ id: 'elsewhere' }))).toBe('agents.catalog.not_found')
    expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain(
      'https://evil.example/a.json',
    )
  })

  it('marks official only when catalog entry and plugin file agree', async () => {
    const agentJson = (id: string, fileSource?: 'official' | 'third-party') => {
      const manifest = JSON.parse(AGENT_EXPLORER_PLUGIN_TEXT.replaceAll('agent-explorer', id)) as {
        source?: string
      }
      if (fileSource === undefined) delete manifest.source
      else manifest.source = fileSource
      return JSON.stringify(manifest)
    }
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
          {
            type: 'agent',
            id: 'agent-claims',
            name: 'Claims',
            source: 'third-party',
            url: 'agents/claims.json',
          },
          {
            type: 'agent',
            id: 'agent-mixed',
            name: 'Mixed',
            source: 'official',
            url: 'agents/mixed.json',
          },
          { type: 'agent', id: 'agent-bare', name: 'Bare', url: 'agents/bare.json' },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: agentJson('agent-explorer'),
      [`${FILES}agents/claims.json`]: agentJson('agent-claims', 'official'),
      [`${FILES}agents/mixed.json`]: agentJson('agent-mixed', 'third-party'),
      [`${FILES}agents/bare.json`]: agentJson('agent-bare'),
    }
    const { catalog, plugins } = setup(routes)
    const origins: Record<string, string> = {}
    for (const id of ['agent-explorer', 'agent-claims', 'agent-mixed', 'agent-bare']) {
      const preview = await catalog.preview({ id })
      origins[id] = preview.plugin.origin
      await catalog.install({ id, sha256: preview.sha256 })
    }
    expect(origins).toEqual({
      'agent-explorer': 'official',
      'agent-claims': 'third-party',
      'agent-mixed': 'third-party',
      'agent-bare': 'third-party',
    })
    expect(
      Object.fromEntries(plugins.list().plugins.map((plugin) => [plugin.id, plugin.origin])),
    ).toMatchObject({
      'agent-explorer': 'official',
      'agent-claims': 'third-party',
      'agent-mixed': 'third-party',
      'agent-bare': 'third-party',
    })
  })

  it('rejects broken plugin payloads at preview time', async () => {
    expect(
      await codeOf(
        setup({
          [`${FILES}index.json`]: JSON.stringify({
            schemaVersion: 1,
            plugins: [{ type: 'agent', id: 'bad', name: 'bad', url: 'agents/bad.json' }],
          }),
          [`${FILES}agents/bad.json`]: '{',
        }).catalog.preview({ id: 'bad' }),
      ),
    ).toBe('agents.plugin.invalid')
  })

  it('resolves catalog entries whose url is an absolute file under the files base', async () => {
    const abs = `${FILES}agents/agent-explorer.json`
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            url: abs,
          },
        ],
      }),
      [abs]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    await expect(catalog.preview({ id: 'agent-explorer' })).resolves.toMatchObject({
      plugin: { id: 'agent-explorer' },
    })
  })

  it('maps SafeFetch failures without HTTP status to unreachable', async () => {
    const offline = catalogWithFetch(agentPluginsAt('offline'), (async () => {
      throw new SafeFetchError('network')
    }) as unknown as typeof globalThis.fetch)
    expect(await codeOf(offline.list())).toBe('agents.catalog.unreachable')
  })

  it('maps generic fetch read failures to unreachable without status', async () => {
    const catalog = catalogWithFetch(
      agentPluginsAt('offline-read'),
      vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    )
    expect(await codeOf(catalog.list())).toBe('agents.catalog.unreachable')
  })

  it('uses TypeError offline fetch as unreachable without status params', async () => {
    const offline = catalogWithFetch(agentPluginsAt('offline'), (async () => {
      throw new TypeError('offline')
    }) as unknown as typeof globalThis.fetch)
    expect(await codeOf(offline.list())).toBe('agents.catalog.unreachable')
  })

  it('can target a local catalog in development', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8123/index.json': JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = catalogWithFetch(
      agentPluginsAt('agent-plugins'),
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

  it('falls back to Gitee and can pin GitHub for listing', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${giteeFiles}index.json`]: JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = createAgentCatalogService({
      plugins: agentPluginsAt('agent-plugins'),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: AgentCatalogErrorCode.Unreachable,
          invalid: AgentCatalogErrorCode.Invalid,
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
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ type: 'agent', id: 'min', name: 'Min' }],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins).toEqual([expect.objectContaining({ id: 'min', source: 'third-party' })])
    expect(listed.plugins[0]?.name).toBeDefined()
  })

  it('treats malformed agent plugin JSON as third-party when inferring origin', async () => {
    const plugins = agentPluginsAt('origin-broken')
    const previewText = vi.spyOn(plugins, 'previewText').mockImplementation((_text, ctx) => {
      expect(ctx.origin).toBe('third-party')
      throw new RpcError('agents.plugin.invalid')
    })
    const fetch = fakeFetch(
      withGiteeUnreachable({
        [`${FILES}index.json`]: JSON.stringify({
          schemaVersion: 1,
          plugins: [
            {
              type: 'agent',
              id: 'broken',
              name: 'Broken',
              source: 'official',
              url: 'agents/broken.json',
            },
          ],
        }),
        [`${FILES}agents/broken.json`]: 'not-json',
      }),
    )
    const catalog = createAgentCatalogService({
      plugins,
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: AgentCatalogErrorCode.Unreachable,
          invalid: AgentCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.preview({ id: 'broken' })).rejects.toMatchObject({
      code: 'agents.plugin.invalid',
    })
    expect(previewText).toHaveBeenCalled()
  })

  it('rejects oversized agent plugin downloads as invalid catalog content', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ type: 'agent', id: 'huge', name: 'Huge', url: 'agents/huge.json' }],
      }),
      [`${FILES}agents/huge.json`]: 'x'.repeat(300_000),
    })
    try {
      await catalog.preview({ id: 'huge' })
    } catch (error) {
      expect((error as RpcError).code).toBe('agents.catalog.invalid')
    }
  })

  it('lists agents when the catalog service omits its own fetch implementation', async () => {
    const fetch = fakeFetch({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`]: 503,
    })
    const catalog = createAgentCatalogService({
      plugins: agentPluginsAt('no-fetch'),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: AgentCatalogErrorCode.Unreachable,
          invalid: AgentCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.list()).resolves.toMatchObject({ origin: 'github' })
  })

  it('reports HTTP status when an agent plugin file fetch fails', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: 502,
    })
    try {
      await catalog.preview({ id: 'agent-explorer' })
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'agents.catalog.unreachable',
        params: { status: 502 },
      })
    }
  })

  it('lists agent entries with optional catalog metadata fields when present', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'rich',
            name: 'Rich',
            author: 'Labs',
            description: 'Desc',
            version: '1.2.0',
            homepage: 'https://example.com',
            icon: 'icons/rich.svg',
            url: 'agents/rich.json',
          },
        ],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]).toMatchObject({
      id: 'rich',
      author: 'Labs',
      description: 'Desc',
      version: '1.2.0',
      homepage: 'https://example.com',
      icon: `${FILES}icons/rich.svg`,
      source: 'third-party',
    })
  })

  it('keeps official origin when the agent plugin file also declares official explicitly', async () => {
    const text = JSON.stringify({
      ...JSON.parse(AGENT_EXPLORER_PLUGIN_TEXT),
      source: 'official',
    })
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: text,
    })
    const preview = await catalog.preview({ id: 'agent-explorer' })
    expect(preview.plugin.origin).toBe('official')
  })

  it('reuses parsed agent catalog entries within the service TTL without refetching index.json', async () => {
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    await catalog.list()
    fetch.mockClear()
    await catalog.list()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('index.json'))).toBe(false)
  })

  it('parses agent index.json that starts with a UTF-8 BOM', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: `\uFEFF${JSON.stringify({ schemaVersion: 1, plugins: [] })}`,
    })
    await expect(catalog.list()).resolves.toMatchObject({ plugins: [] })
  })

  it('prefers agentName metadata over slash-separated index names', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Ignored / Split',
            agentName: { 'en-US': 'Explorer', 'zh-CN': '探索员' },
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({ 'en-US': 'Explorer', 'zh-CN': '探索员' })
  })

  it('resolves in-repo https agent URLs that share the catalog files root', async () => {
    const inRepo = `${FILES}agents/agent-explorer.json`
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            url: inRepo,
          },
        ],
      }),
      [inRepo]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const preview = await catalog.preview({ id: 'agent-explorer' })
    expect(preview.plugin.id).toBe('agent-explorer')
  })

  it('splits slash-separated index names when agentName is omitted', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { type: 'agent', id: 'split', name: '代码探索员 / Explorer', url: 'agents/split.json' },
        ],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({
      'zh-CN': '代码探索员',
      'en-US': 'Explorer',
    })
  })

  it('includes fallback metadata when listing agents from the secondary mirror', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: 503,
      [`${giteeFiles}index.json`]: JSON.stringify(index),
    })
    const catalog = createAgentCatalogService({
      plugins: agentPluginsAt('fallback'),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: AgentCatalogErrorCode.Unreachable,
          invalid: AgentCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    const listed = await catalog.list()
    expect(listed.fallbackFrom).toBe('github')
    expect(listed.origin).toBe('gitee')
  })

  it('marks agents third-party when the file declares third-party despite an official catalog entry', async () => {
    const text = JSON.stringify({
      ...JSON.parse(AGENT_EXPLORER_PLUGIN_TEXT),
      source: 'third-party',
    })
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            source: 'official',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${FILES}agents/agent-explorer.json`]: text,
    })
    const preview = await catalog.preview({ id: 'agent-explorer' })
    expect(preview.plugin.origin).toBe('third-party')
  })

  it('previews from a local catalog without public-only fetch restrictions', async () => {
    const base = 'http://127.0.0.1:8123/'
    const fetch = fakeFetch({
      [`${base}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'agent',
            id: 'agent-explorer',
            name: 'Explorer',
            url: 'agents/agent-explorer.json',
          },
        ],
      }),
      [`${base}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const catalog = catalogWithFetch(
      agentPluginsAt('local-preview'),
      fetch as unknown as typeof globalThis.fetch,
      base,
    )
    await expect(catalog.preview({ id: 'agent-explorer' })).resolves.toMatchObject({
      plugin: { id: 'agent-explorer' },
    })
  })

  it('maps agent plugin download network failures to unreachable without HTTP status', async () => {
    const fetch = vi.fn(async (input: URL | string) => {
      const url = String(input)
      if (url.endsWith('index.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            plugins: [
              {
                type: 'agent',
                id: 'agent-explorer',
                name: 'Explorer',
                url: 'agents/agent-explorer.json',
              },
            ],
          }),
        )
      }
      throw new TypeError('offline')
    })
    const catalog = createAgentCatalogService({
      plugins: agentPluginsAt('offline-agent'),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: AgentCatalogErrorCode.Unreachable,
          invalid: AgentCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.preview({ id: 'agent-explorer' })).rejects.toMatchObject({
      code: AgentCatalogErrorCode.Unreachable,
      params: undefined,
    })
  })

  it('downloads agent plugins through global fetch when the catalog service omits fetch', async () => {
    const routes = withGiteeUnreachable({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
    })
    const injected = fakeFetch(routes)
    const original = globalThis.fetch
    globalThis.fetch = injected as typeof globalThis.fetch
    try {
      const catalog = createAgentCatalogService({
        plugins: agentPluginsAt('global-only'),
        index: createOfficialCatalogIndexSession({
          fetch: injected as unknown as typeof globalThis.fetch,
          errors: {
            unreachable: AgentCatalogErrorCode.Unreachable,
            invalid: AgentCatalogErrorCode.Invalid,
          },
        }),
      })
      await expect(catalog.preview({ id: 'agent-explorer' })).resolves.toMatchObject({
        plugin: { id: 'agent-explorer' },
      })
    } finally {
      globalThis.fetch = original
    }
  })

  it('previews agents when only the index session supplies fetch', async () => {
    const fetch = fakeFetch(
      withGiteeUnreachable({
        [`${FILES}index.json`]: JSON.stringify(index),
        [`${FILES}agents/agent-explorer.json`]: AGENT_EXPLORER_PLUGIN_TEXT,
      }),
    )
    const catalog = createAgentCatalogService({
      plugins: agentPluginsAt('solo-fetch'),
      fetch: fetch as unknown as typeof globalThis.fetch,
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: AgentCatalogErrorCode.Unreachable,
          invalid: AgentCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.preview({ id: 'agent-explorer' })).resolves.toMatchObject({
      plugin: { id: 'agent-explorer' },
    })
  })
})

async function catalogPreviewMissing() {
  resetOfficialCatalogIndexSessionForTests()
  const { catalog } = setup({
    [`${FILES}index.json`]: JSON.stringify(index),
  })
  return catalog.preview({ id: 'missing' })
}
