import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER, BUILTIN_EXPLORER, BUILTIN_REVIEWER } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from '@cairn/core'
import { createTeamCatalogService, OFFICIAL_TEAM_CATALOG } from './team-catalog-service.js'
import { createTeamPluginService } from './team-plugin-service.js'
import { SafeFetchError } from '../safe-fetch.js'

const FILES = OFFICIAL_TEAM_CATALOG.files

const index = {
  schemaVersion: 1,
  plugins: [
    {
      type: 'team',
      id: 'team-review-loop',
      name: 'team-review-loop',
      teamName: { 'en-US': 'Code review pair', 'zh-CN': '代码审查小组' },
      author: 'Cairn',
      source: 'official',
      version: '1.0.0',
      url: 'teams/team-review-loop.json',
    },
    { id: 'acme', name: 'Acme', type: 'provider', url: 'plugins/acme.json' },
    { id: 'team-review-loop', name: 'dup', type: 'team', url: 'teams/team-review-loop.json' },
    {
      id: 'elsewhere',
      name: 'Elsewhere',
      type: 'team',
      url: 'https://evil.example/t.json',
    },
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-team-catalog-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const agents = () => {
  const published = new Map([
    [BUILTIN_CODER.id, BUILTIN_CODER],
    [BUILTIN_EXPLORER.id, BUILTIN_EXPLORER],
    [BUILTIN_REVIEWER.id, BUILTIN_REVIEWER],
  ])
  return {
    agentExists: (id: string) => published.has(id),
    importPublishedFromPlugin: () => ({ imported: true, agentId: 'x' }),
    get: ({ agentId }: { agentId: string }) => {
      const pub = published.get(agentId)
      if (!pub) throw new RpcError('agent.not_found', { agentId })
      return {
        agentId,
        source: 'builtin',
        archived: false,
        published: pub,
        validation: { ok: true, errors: [], warnings: [] },
      }
    },
  } as never
}

function setup(routes: Routes, now: () => number = () => 0) {
  const fetch = fakeFetch(routes)
  const plugins = createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() })
  const catalog = createTeamCatalogService({
    plugins,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
  })
  return { fetch, plugins, catalog }
}

describe('official team catalog (ADR-0056)', () => {
  it('lists only type team entries and uses teamName for display', async () => {
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    const listed = await catalog.list()
    expect(listed.plugins).toEqual([
      {
        id: 'team-review-loop',
        name: { 'en-US': 'Code review pair', 'zh-CN': '代码审查小组' },
        author: 'Cairn',
        source: 'official',
        version: '1.0.0',
      },
    ])
    await catalog.list()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  const codeOf = async (promise: Promise<unknown>) => {
    try {
      await promise
    } catch (error) {
      expect(error).toBeInstanceOf(RpcError)
      return (error as RpcError).code
    }
    throw new Error('expected an error')
  }

  it('reports unreachable catalog and changed content on install', async () => {
    expect(await codeOf(setup({}).catalog.list())).toBe('teams.catalog.unreachable')
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    }
    const { catalog } = setup(routes)
    await catalog.preview({ id: 'team-review-loop' })
    routes[`${FILES}teams/team-review-loop.json`] = TEAM_REVIEW_LOOP_PLUGIN_TEXT.replace(
      '1.0.0',
      '9.0.0',
    )
    expect(await codeOf(catalog.install({ id: 'team-review-loop', sha256: 'f'.repeat(64) }))).toBe(
      'teams.catalog.changed',
    )
  })

  it('resolves catalog paths and single-part index names', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'OnlyEnglish',
            source: 'third-party',
            path: 'teams/team-review-loop.json',
            description: 'desc',
          },
        ],
      }),
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]).toMatchObject({
      name: { 'zh-CN': 'OnlyEnglish', 'en-US': 'OnlyEnglish' },
      source: 'third-party',
      description: 'desc',
    })
  })

  it('ignores invalid teamName metadata on index entries', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'Fallback / Name',
            teamName: { bad: 'value' },
            source: 'official',
            url: 'teams/team-review-loop.json',
          },
        ],
      }),
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({ 'zh-CN': 'Fallback', 'en-US': 'Name' })
  })

  it('uses teamName from the index and falls back to split names', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: '中文 / English',
            teamName: { 'en-US': 'Named team', 'zh-CN': '命名团队' },
            source: 'official',
            url: 'teams/team-review-loop.json',
          },
        ],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({ 'en-US': 'Named team', 'zh-CN': '命名团队' })
  })

  it('rejects unsupported catalog versions and missing plugins', async () => {
    expect(
      await codeOf(
        setup({
          [`${FILES}index.json`]: JSON.stringify({ schemaVersion: 2, plugins: [] }),
        }).catalog.list(),
      ),
    ).toBe('teams.catalog.unsupported_version')
    const { catalog } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    expect(await codeOf(catalog.preview({ id: 'missing' }))).toBe('teams.catalog.not_found')
  })

  it('rejects oversize index payloads and invalid index JSON', async () => {
    expect(
      await codeOf(setup({ [`${FILES}index.json`]: 'x'.repeat(600_000) }).catalog.list()),
    ).toBe('teams.catalog.invalid')
    for (const body of ['{', JSON.stringify({ schemaVersion: '1', plugins: [] })]) {
      expect(await codeOf(setup({ [`${FILES}index.json`]: body }).catalog.list())).toBe(
        'teams.catalog.invalid',
      )
    }
  })

  it('reports unreachable with HTTP status from the catalog', async () => {
    const down = setup({ [`${FILES}index.json`]: 503 })
    try {
      await down.catalog.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'teams.catalog.unreachable',
        params: { status: 503 },
      })
    }
  })

  it('falls back to split index names and lists metadata fields', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: '中文名 / English',
            description: 'desc',
            homepage: 'https://example.com',
            icon: 'icons/team.svg',
            source: 'official',
            url: 'teams/team-review-loop.json',
          },
        ],
      }),
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]).toMatchObject({
      description: 'desc',
      homepage: 'https://example.com',
      name: { 'zh-CN': '中文名', 'en-US': 'English' },
    })
    expect(listed.plugins[0]?.icon).toContain('icons/team.svg')
  })

  it('refetches the catalog index after the cache ttl', async () => {
    let at = 0
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) }, () => at)
    await catalog.list()
    at = 60_001
    await catalog.list()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('reuses a cached download when the install sha256 matches the preview', async () => {
    const text = TEAM_REVIEW_LOOP_PLUGIN_TEXT
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}teams/team-review-loop.json`]: text,
    }
    const { catalog, fetch } = setup(routes)
    const preview = await catalog.preview({ id: 'team-review-loop' })
    const callsBefore = fetch.mock.calls.length
    await catalog.install({ id: 'team-review-loop', sha256: preview.sha256 })
    expect(fetch.mock.calls.length).toBe(callsBefore)
  })

  it('marks third-party when the plugin file declares a non-official source', async () => {
    const thirdPartyText = TEAM_REVIEW_LOOP_PLUGIN_TEXT.replace(
      '"source": "official"',
      '"source": "third-party"',
    )
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'team-review-loop',
            source: 'official',
            url: 'teams/team-review-loop.json',
          },
        ],
      }),
      [`${FILES}teams/team-review-loop.json`]: thirdPartyText,
    })
    expect((await catalog.preview({ id: 'team-review-loop' })).plugin.origin).toBe('third-party')
  })

  it('uses the global fetch implementation when none is injected', async () => {
    const original = globalThis.fetch
    const fetch = vi.fn(async () => new Response(JSON.stringify({ schemaVersion: 1, plugins: [] })))
    globalThis.fetch = fetch as typeof globalThis.fetch
    try {
      const catalog = createTeamCatalogService({
        plugins: createTeamPluginService({ dir: path.join(dir, 'global-fetch'), agents: agents() }),
      })
      await catalog.list()
      expect(fetch).toHaveBeenCalled()
    } finally {
      globalThis.fetch = original
    }
  })

  it('loads plugins from the default plugins path and reports unreachable without status', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { type: 'team', id: 'team-review-loop', name: 'team-review-loop', source: 'official' },
        ],
      }),
      [`${FILES}plugins/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    await expect(catalog.preview({ id: 'team-review-loop' })).resolves.toMatchObject({
      plugin: { id: 'team-review-loop' },
    })
    const offline = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'offline'), agents: agents() }),
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    try {
      await offline.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({ code: 'teams.catalog.unreachable' })
    }
  })

  it('can target a local catalog in development', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8123/index.json': JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      files: 'http://127.0.0.1:8123/',
      page: 'http://127.0.0.1:8123/',
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.list()).resolves.toEqual({
      source: 'http://127.0.0.1:8123/',
      plugins: [],
    })
  })

  it('finds team plugins by path or default plugins location', async () => {
    const gamma = TEAM_REVIEW_LOOP_PLUGIN_TEXT.replaceAll('team-review-loop', 'team-gamma')
    const legacy = TEAM_REVIEW_LOOP_PLUGIN_TEXT.replaceAll('team-review-loop', 'team-legacy')
    const { catalog, fetch } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { type: 'team', id: 'team-gamma', name: 'Gamma', url: 'teams/gamma.json' },
          { type: 'team', id: 'team-legacy', name: 'Legacy', path: 'teams/old-name.json' },
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'team-review-loop',
            url: 'teams/team-review-loop.json',
          },
          { type: 'team', id: 'elsewhere', name: 'Elsewhere', url: 'https://evil.example/t.json' },
        ],
      }),
      [`${FILES}teams/gamma.json`]: gamma,
      [`${FILES}teams/old-name.json`]: legacy,
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    expect((await catalog.preview({ id: 'team-gamma' })).plugin.id).toBe('team-gamma')
    expect((await catalog.preview({ id: 'team-legacy' })).plugin.id).toBe('team-legacy')
    expect(await codeOf(catalog.preview({ id: 'elsewhere' }))).toBe('teams.catalog.not_found')
    expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain(
      'https://evil.example/t.json',
    )
  })

  it('marks official only when catalog entry and plugin file agree', async () => {
    const teamJson = (id: string, fileSource?: 'official' | 'third-party') => {
      const manifest = JSON.parse(
        TEAM_REVIEW_LOOP_PLUGIN_TEXT.replaceAll('team-review-loop', id),
      ) as {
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
            type: 'team',
            id: 'team-review-loop',
            name: 'team-review-loop',
            source: 'official',
            url: 'teams/team-review-loop.json',
          },
          {
            type: 'team',
            id: 'team-claims',
            name: 'Claims',
            source: 'third-party',
            url: 'teams/claims.json',
          },
          {
            type: 'team',
            id: 'team-mixed',
            name: 'Mixed',
            source: 'official',
            url: 'teams/mixed.json',
          },
          { type: 'team', id: 'team-bare', name: 'Bare', url: 'teams/bare.json' },
        ],
      }),
      [`${FILES}teams/team-review-loop.json`]: teamJson('team-review-loop'),
      [`${FILES}teams/claims.json`]: teamJson('team-claims', 'official'),
      [`${FILES}teams/mixed.json`]: teamJson('team-mixed', 'third-party'),
      [`${FILES}teams/bare.json`]: teamJson('team-bare'),
    }
    const { catalog, plugins } = setup(routes)
    const origins: Record<string, string> = {}
    for (const id of ['team-review-loop', 'team-claims', 'team-mixed', 'team-bare']) {
      const preview = await catalog.preview({ id })
      origins[id] = preview.plugin.origin
      await catalog.install({ id, sha256: preview.sha256, replaceAgents: true })
    }
    expect(origins).toEqual({
      'team-review-loop': 'official',
      'team-claims': 'third-party',
      'team-mixed': 'third-party',
      'team-bare': 'third-party',
    })
    expect(
      plugins
        .list()
        .plugins.map((plugin) => plugin.id)
        .sort(),
    ).toEqual(['team-bare', 'team-claims', 'team-mixed', 'team-review-loop'])
  })

  it('rejects broken team plugin payloads at preview time', async () => {
    expect(
      await codeOf(
        setup({
          [`${FILES}index.json`]: JSON.stringify({
            schemaVersion: 1,
            plugins: [{ type: 'team', id: 'bad', name: 'bad', url: 'teams/bad.json' }],
          }),
          [`${FILES}teams/bad.json`]: '{',
        }).catalog.preview({ id: 'bad' }),
      ),
    ).toBe('teams.plugin.invalid')
  })

  it('resolves catalog entries whose url is an absolute file under the files base', async () => {
    const abs = `${FILES}teams/team-review-loop.json`
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'team-review-loop',
            url: abs,
          },
        ],
      }),
      [abs]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    await expect(catalog.preview({ id: 'team-review-loop' })).resolves.toMatchObject({
      plugin: { id: 'team-review-loop' },
    })
  })

  it('maps SafeFetch failures without HTTP status to unreachable', async () => {
    const offline = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'offline'), agents: agents() }),
      fetch: (async () => {
        throw new SafeFetchError('network')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(offline.list())).toBe('teams.catalog.unreachable')
  })

  it('maps non-SafeFetch read failures to unreachable without status', async () => {
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'non-safe'), agents: agents() }),
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(catalog.list())).toBe('teams.catalog.unreachable')
  })

  it('maps generic fetch read failures to unreachable without status', async () => {
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'offline-read'), agents: agents() }),
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(catalog.list())).toBe('teams.catalog.unreachable')
  })

  it('uses TypeError offline fetch as unreachable without status params', async () => {
    const offline = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'offline'), agents: agents() }),
      fetch: (async () => {
        throw new TypeError('offline')
      }) as unknown as typeof globalThis.fetch,
    })
    expect(await codeOf(offline.list())).toBe('teams.catalog.unreachable')
  })

  it('previews and installs team plugin from teams/ path', async () => {
    const text = TEAM_REVIEW_LOOP_PLUGIN_TEXT
    const { catalog, plugins } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}teams/team-review-loop.json`]: text,
    })
    const preview = await catalog.preview({ id: 'team-review-loop' })
    expect(preview.sha256).toBe(createHash('sha256').update(text).digest('hex'))
    expect(preview.plugin.displayName['en-US']).toBe('Code review pair')
    expect(plugins.list().plugins).toEqual([])

    const done = await catalog.install({
      id: 'team-review-loop',
      sha256: preview.sha256,
      replaceAgents: true,
    })
    expect(done.installed).toBe(true)
    expect(plugins.list().plugins[0]?.id).toBe('team-review-loop')
  })
})
