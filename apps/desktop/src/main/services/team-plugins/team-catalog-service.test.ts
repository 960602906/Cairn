import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER, BUILTIN_EXPLORER, BUILTIN_REVIEWER } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from '@cairn/core'
import {
  createOfficialCatalogIndexSession,
  OFFICIAL_CATALOG_SOURCES,
  resetOfficialCatalogIndexSessionForTests,
} from '../official-catalog-index.js'
import {
  createTeamCatalogService,
  OFFICIAL_TEAM_CATALOG,
  TeamCatalogErrorCode,
} from './team-catalog-service.js'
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
  resetOfficialCatalogIndexSessionForTests()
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

function withGiteeUnreachable(routes: Routes): Routes {
  const giteeIndex = `${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`
  if (routes[giteeIndex] === undefined) routes[giteeIndex] = 503
  return routes
}

function setup(routes: Routes, now: () => number = () => 0) {
  const fetch = fakeFetch(withGiteeUnreachable(routes))
  const plugins = createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() })
  const index = createOfficialCatalogIndexSession({
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
    errors: {
      unreachable: 'teams.catalog.unreachable',
      invalid: 'teams.catalog.invalid',
    },
  })
  const catalog = createTeamCatalogService({
    plugins,
    index,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now,
  })
  return { fetch, plugins, catalog }
}

function catalogWithFetch(
  plugins: ReturnType<typeof createTeamPluginService>,
  fetch: typeof globalThis.fetch,
  filesOverride?: string,
) {
  return createTeamCatalogService({
    plugins,
    fetch,
    index: createOfficialCatalogIndexSession({
      ...(filesOverride ? { filesOverride, pageOverride: filesOverride } : {}),
      fetch,
      errors: {
        unreachable: TeamCatalogErrorCode.Unreachable,
        invalid: TeamCatalogErrorCode.Invalid,
      },
    }),
  })
}

describe('official team catalog (ADR-0056)', () => {
  it('refetches the index after the in-memory TTL expires', async () => {
    let clock = 0
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) }, () => clock)
    await catalog.list()
    fetch.mockClear()
    clock = 61_000
    await catalog.list()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('index.json'))).toBe(true)
  })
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
    expect(fetch).toHaveBeenCalledTimes(2)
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

  it('rejects installing an unknown catalog entry', async () => {
    const { catalog } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    expect(await codeOf(catalog.install({ id: 'missing', sha256: 'f'.repeat(64) }))).toBe(
      'teams.catalog.not_found',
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
    resetOfficialCatalogIndexSessionForTests()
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
    const base = 'http://127.0.0.1:9/'
    const down = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      fakeFetch({ [`${base}index.json`]: 503 }) as unknown as typeof globalThis.fetch,
      base,
    )
    try {
      await down.list()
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
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('re-downloads on install and verifies the preview sha256', async () => {
    const text = TEAM_REVIEW_LOOP_PLUGIN_TEXT
    const routes: Routes = {
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}teams/team-review-loop.json`]: text,
    }
    const { catalog, fetch } = setup(routes)
    const preview = await catalog.preview({ id: 'team-review-loop' })
    const callsBefore = fetch.mock.calls.length
    await catalog.install({ id: 'team-review-loop', sha256: preview.sha256 })
    expect(fetch.mock.calls.length).toBe(callsBefore + 1)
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
      const catalog = catalogWithFetch(
        createTeamPluginService({ dir: path.join(dir, 'global-fetch'), agents: agents() }),
        fetch as unknown as typeof globalThis.fetch,
      )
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
    const offline = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'offline'), agents: agents() }),
      vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    )
    try {
      await offline.list()
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'teams.catalog.unreachable',
        params: { bothFailed: true },
      })
    }
  })

  it('can target a local catalog in development', async () => {
    const fetch = fakeFetch({
      'http://127.0.0.1:8123/index.json': JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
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
    const offline = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'offline'), agents: agents() }),
      (async () => {
        throw new SafeFetchError('network')
      }) as unknown as typeof globalThis.fetch,
    )
    expect(await codeOf(offline.list())).toBe('teams.catalog.unreachable')
  })

  it('maps non-SafeFetch read failures to unreachable without status', async () => {
    const catalog = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'non-safe'), agents: agents() }),
      vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    )
    expect(await codeOf(catalog.list())).toBe('teams.catalog.unreachable')
  })

  it('maps generic fetch read failures to unreachable without status', async () => {
    const catalog = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'offline-read'), agents: agents() }),
      vi.fn(async () => {
        throw new Error('offline')
      }) as unknown as typeof globalThis.fetch,
    )
    expect(await codeOf(catalog.list())).toBe('teams.catalog.unreachable')
  })

  it('uses TypeError offline fetch as unreachable without status params', async () => {
    const offline = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'offline'), agents: agents() }),
      (async () => {
        throw new TypeError('offline')
      }) as unknown as typeof globalThis.fetch,
    )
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

  it('falls back to Gitee and can pin GitHub for listing', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${giteeFiles}index.json`]: JSON.stringify({ schemaVersion: 1, plugins: [] }),
    })
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: TeamCatalogErrorCode.Unreachable,
          invalid: TeamCatalogErrorCode.Invalid,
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
        plugins: [{ type: 'team', id: 'min', name: 'Min' }],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins).toEqual([expect.objectContaining({ id: 'min', source: 'third-party' })])
  })

  it('treats malformed team plugin JSON as third-party when inferring origin', async () => {
    const plugins = createTeamPluginService({
      dir: path.join(dir, 'origin-broken'),
      agents: agents(),
    })
    const previewText = vi.spyOn(plugins, 'previewText').mockImplementation((_text, ctx) => {
      expect(ctx.origin).toBe('third-party')
      throw new RpcError('teams.plugin.invalid')
    })
    const fetch = fakeFetch(
      withGiteeUnreachable({
        [`${FILES}index.json`]: JSON.stringify({
          schemaVersion: 1,
          plugins: [
            {
              type: 'team',
              id: 'broken',
              name: 'Broken',
              source: 'official',
              url: 'teams/broken.json',
            },
          ],
        }),
        [`${FILES}teams/broken.json`]: 'not-json',
      }),
    )
    const catalog = createTeamCatalogService({
      plugins,
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: TeamCatalogErrorCode.Unreachable,
          invalid: TeamCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.preview({ id: 'broken' })).rejects.toMatchObject({
      code: 'teams.plugin.invalid',
    })
    expect(previewText).toHaveBeenCalled()
  })

  it('rejects oversized team plugin downloads as invalid catalog content', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [{ type: 'team', id: 'huge', name: 'Huge', url: 'plugins/huge.json' }],
      }),
      [`${FILES}plugins/huge.json`]: 'x'.repeat(300_000),
    })
    try {
      await catalog.preview({ id: 'huge' })
    } catch (error) {
      expect((error as RpcError).code).toBe('teams.catalog.invalid')
    }
  })

  it('lists teams when the catalog service omits its own fetch implementation', async () => {
    const fetch = fakeFetch({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${OFFICIAL_CATALOG_SOURCES.gitee.files}index.json`]: 503,
    })
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: TeamCatalogErrorCode.Unreachable,
          invalid: TeamCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.list()).resolves.toMatchObject({ origin: 'github' })
  })

  it('reports HTTP status when a team plugin file fetch fails', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}teams/team-review-loop.json`]: 502,
    })
    try {
      await catalog.preview({ id: 'team-review-loop' })
    } catch (error) {
      expect((error as RpcError).toInfo()).toEqual({
        code: 'teams.catalog.unreachable',
        params: { status: 502 },
      })
    }
  })

  it('lists team entries with optional catalog metadata fields when present', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'rich',
            name: 'Rich',
            author: 'Labs',
            description: 'Desc',
            version: '3.0.0',
            homepage: 'https://example.com',
            icon: 'icons/rich.svg',
            url: 'teams/rich.json',
          },
        ],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]).toMatchObject({
      id: 'rich',
      author: 'Labs',
      description: 'Desc',
      version: '3.0.0',
      homepage: 'https://example.com',
      icon: `${FILES}icons/rich.svg`,
      source: 'third-party',
    })
  })

  it('keeps official origin when the team plugin file also declares official explicitly', async () => {
    const text = JSON.stringify({
      ...JSON.parse(TEAM_REVIEW_LOOP_PLUGIN_TEXT),
      source: 'official',
    })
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
      [`${FILES}teams/team-review-loop.json`]: text,
    })
    const preview = await catalog.preview({ id: 'team-review-loop' })
    expect(preview.plugin.origin).toBe('official')
  })

  it('reuses parsed team catalog entries within the service TTL without refetching index.json', async () => {
    const { catalog, fetch } = setup({ [`${FILES}index.json`]: JSON.stringify(index) })
    await catalog.list()
    fetch.mockClear()
    await catalog.list()
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('index.json'))).toBe(false)
  })

  it('parses team index.json that starts with a UTF-8 BOM', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: `\uFEFF${JSON.stringify({ schemaVersion: 1, plugins: [] })}`,
    })
    await expect(catalog.list()).resolves.toMatchObject({ plugins: [] })
  })

  it('prefers teamName metadata over slash-separated index names', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'Ignored / Split',
            teamName: { 'en-US': 'Review loop', 'zh-CN': '审查循环' },
            url: 'teams/team-review-loop.json',
          },
        ],
      }),
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({ 'en-US': 'Review loop', 'zh-CN': '审查循环' })
  })

  it('resolves in-repo https team URLs that share the catalog files root', async () => {
    const inRepo = `${FILES}teams/team-review-loop.json`
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'team-review-loop',
            url: inRepo,
          },
        ],
      }),
      [inRepo]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const preview = await catalog.preview({ id: 'team-review-loop' })
    expect(preview.plugin.id).toBe('team-review-loop')
  })

  it('splits slash-separated index names when teamName is omitted', async () => {
    const { catalog } = setup({
      [`${FILES}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          { type: 'team', id: 'split', name: '审查循环 / Review loop', url: 'teams/split.json' },
        ],
      }),
    })
    const listed = await catalog.list()
    expect(listed.plugins[0]?.name).toEqual({
      'zh-CN': '审查循环',
      'en-US': 'Review loop',
    })
  })

  it('includes fallback metadata when listing teams from the secondary mirror', async () => {
    const giteeFiles = OFFICIAL_CATALOG_SOURCES.gitee.files
    const fetch = fakeFetch({
      [`${FILES}index.json`]: 503,
      [`${giteeFiles}index.json`]: JSON.stringify(index),
    })
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: TeamCatalogErrorCode.Unreachable,
          invalid: TeamCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    const listed = await catalog.list()
    expect(listed.fallbackFrom).toBe('github')
    expect(listed.origin).toBe('gitee')
  })

  it('marks teams third-party when the file declares third-party despite an official catalog entry', async () => {
    const text = JSON.stringify({
      ...JSON.parse(TEAM_REVIEW_LOOP_PLUGIN_TEXT),
      source: 'third-party',
    })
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
      [`${FILES}teams/team-review-loop.json`]: text,
    })
    const preview = await catalog.preview({ id: 'team-review-loop' })
    expect(preview.plugin.origin).toBe('third-party')
  })

  it('previews from a local catalog without public-only fetch restrictions', async () => {
    const base = 'http://127.0.0.1:8123/'
    const fetch = fakeFetch({
      [`${base}index.json`]: JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            type: 'team',
            id: 'team-review-loop',
            name: 'team-review-loop',
            url: 'teams/team-review-loop.json',
          },
        ],
      }),
      [`${base}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const catalog = catalogWithFetch(
      createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      fetch as unknown as typeof globalThis.fetch,
      base,
    )
    await expect(catalog.preview({ id: 'team-review-loop' })).resolves.toMatchObject({
      plugin: { id: 'team-review-loop' },
    })
  })

  it('maps team plugin download network failures to unreachable without HTTP status', async () => {
    const fetch = vi.fn(async (input: URL | string) => {
      const url = String(input)
      if (url.endsWith('index.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            plugins: [
              {
                type: 'team',
                id: 'team-review-loop',
                name: 'team-review-loop',
                url: 'teams/team-review-loop.json',
              },
            ],
          }),
        )
      }
      throw new TypeError('offline')
    })
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: TeamCatalogErrorCode.Unreachable,
          invalid: TeamCatalogErrorCode.Invalid,
        },
      }),
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    await expect(catalog.preview({ id: 'team-review-loop' })).rejects.toMatchObject({
      code: TeamCatalogErrorCode.Unreachable,
      params: undefined,
    })
  })

  it('downloads team plugins through global fetch when the catalog service omits fetch', async () => {
    const routes = withGiteeUnreachable({
      [`${FILES}index.json`]: JSON.stringify(index),
      [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
    })
    const injected = fakeFetch(routes)
    const original = globalThis.fetch
    globalThis.fetch = injected as typeof globalThis.fetch
    try {
      const catalog = createTeamCatalogService({
        plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
        index: createOfficialCatalogIndexSession({
          fetch: injected as unknown as typeof globalThis.fetch,
          errors: {
            unreachable: TeamCatalogErrorCode.Unreachable,
            invalid: TeamCatalogErrorCode.Invalid,
          },
        }),
      })
      await expect(catalog.preview({ id: 'team-review-loop' })).resolves.toMatchObject({
        plugin: { id: 'team-review-loop' },
      })
    } finally {
      globalThis.fetch = original
    }
  })

  it('previews teams when only the index session supplies fetch', async () => {
    const fetch = fakeFetch(
      withGiteeUnreachable({
        [`${FILES}index.json`]: JSON.stringify(index),
        [`${FILES}teams/team-review-loop.json`]: TEAM_REVIEW_LOOP_PLUGIN_TEXT,
      }),
    )
    const catalog = createTeamCatalogService({
      plugins: createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() }),
      fetch: fetch as unknown as typeof globalThis.fetch,
      index: createOfficialCatalogIndexSession({
        fetch: fetch as unknown as typeof globalThis.fetch,
        errors: {
          unreachable: TeamCatalogErrorCode.Unreachable,
          invalid: TeamCatalogErrorCode.Invalid,
        },
      }),
    })
    await expect(catalog.preview({ id: 'team-review-loop' })).resolves.toMatchObject({
      plugin: { id: 'team-review-loop' },
    })
  })
})
