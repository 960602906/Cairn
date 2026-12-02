import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_EXPLORER_PLUGIN_TEXT, BUILTIN_TOOL_CATALOG } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { createAgentCatalogService, OFFICIAL_AGENT_CATALOG } from './agent-catalog-service.js'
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-agent-catalog-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function setup(routes: Routes, now = () => 0) {
  const fetch = fakeFetch(routes)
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
  const catalog = createAgentCatalogService({
    plugins,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
  })
  return { fetch, plugins, catalog }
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
      },
      {
        id: 'claims',
        name: { 'zh-CN': 'Claims', 'en-US': 'Claims' },
        source: 'third-party',
      },
    ])
    await catalog.list()
    expect(fetch).toHaveBeenCalledTimes(1)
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
    const down = setup({ [`${FILES}index.json`]: 503 })
    try {
      await down.catalog.list()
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
    for (const body of ['{', JSON.stringify({ schemaVersion: '1', plugins: [] })]) {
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
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('reuses a cached download when the install sha256 matches the preview', async () => {
    const text = AGENT_EXPLORER_PLUGIN_TEXT
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}agents/agent-explorer.json`]: text,
    }
    const { catalog, fetch } = setup(routes)
    const preview = await catalog.preview({ id: 'agent-explorer' })
    const callsBefore = fetch.mock.calls.length
    await catalog.install({ id: 'agent-explorer', sha256: preview.sha256 })
    expect(fetch.mock.calls.length).toBe(callsBefore)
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
      const catalog = createAgentCatalogService({
        plugins: createAgentPluginService({
          dir: path.join(dir, 'global-fetch'),
          validationContext: () => ({
            knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
            mcpServers: [],
            mcpTools: [],
            skillNames: [],
            hasModel: () => true,
          }),
        }),
      })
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
    const offline = createAgentCatalogService({
      plugins: createAgentPluginService({
        dir: path.join(dir, 'offline'),
        validationContext: () => ({
          knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
          mcpServers: [],
          mcpTools: [],
          skillNames: [],
          hasModel: () => true,
        }),
      }),
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    try {
      await offline.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({ code: 'agents.catalog.unreachable' })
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
    const offline = createAgentCatalogService({
      plugins: createAgentPluginService({
        dir: path.join(dir, 'offline'),
        validationContext: () => ({
          knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
          mcpServers: [],
          mcpTools: [],
          skillNames: [],
          hasModel: () => true,
        }),
      }),
      fetch: (async () => {
        throw new SafeFetchError('network')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(offline.list())).toBe('agents.catalog.unreachable')
  })

  it('maps generic fetch read failures to unreachable without status', async () => {
    const catalog = createAgentCatalogService({
      plugins: createAgentPluginService({
        dir: path.join(dir, 'offline-read'),
        validationContext: () => ({
          knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
          mcpServers: [],
          mcpTools: [],
          skillNames: [],
          hasModel: () => true,
        }),
      }),
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(catalog.list())).toBe('agents.catalog.unreachable')
  })

  it('uses TypeError offline fetch as unreachable without status params', async () => {
    const offline = createAgentCatalogService({
      plugins: createAgentPluginService({
        dir: path.join(dir, 'offline'),
        validationContext: () => ({
          knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
          mcpServers: [],
          mcpTools: [],
          skillNames: [],
          hasModel: () => true,
        }),
      }),
      fetch: (async () => {
        throw new TypeError('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(offline.list())).toBe('agents.catalog.unreachable')
  })

  it('can target a local catalog in development', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8123/index.json': JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = createAgentCatalogService({
      plugins: createAgentPluginService({
        dir: path.join(dir, 'agent-plugins'),
        validationContext: () => ({
          knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
          mcpServers: [],
          mcpTools: [],
          skillNames: [],
          hasModel: () => true,
        }),
      }),
      files: 'http://127.0.0.1:8123/',
      page: 'http://127.0.0.1:8123/',
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.list()).resolves.toEqual({
      source: 'http://127.0.0.1:8123/',
      plugins: [],
    })
  })
})

async function catalogPreviewMissing() {
  const { catalog } = setup({
    [`${FILES}index.json`]: JSON.stringify(index),
  })
  return catalog.preview({ id: 'missing' })
}
