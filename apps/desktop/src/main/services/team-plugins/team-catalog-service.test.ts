import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER, BUILTIN_EXPLORER, BUILTIN_REVIEWER } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from '../../../../../../packages/core/src/team-plugins.fixture.js'
import { createTeamCatalogService, OFFICIAL_TEAM_CATALOG } from './team-catalog-service.js'
import { createTeamPluginService } from './team-plugin-service.js'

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

function setup(routes: Routes) {
  const fetch = fakeFetch(routes)
  const plugins = createTeamPluginService({ dir: path.join(dir, 'team-plugins'), agents: agents() })
  const catalog = createTeamCatalogService({
    plugins,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => 0,
  })
  return { fetch, plugins, catalog }
}

describe('official team catalog (ADR-0055)', () => {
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

    const done = await catalog.install({ id: 'team-review-loop', sha256: preview.sha256 })
    expect(done.installed).toBe(true)
    expect(plugins.list().plugins[0]?.id).toBe('team-review-loop')
  })
})