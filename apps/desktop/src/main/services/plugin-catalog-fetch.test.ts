import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PLUGIN_CATALOG_URL, RpcError } from '@cairn/protocol'
import { fetchPluginCatalog, mergePluginCatalogs } from './plugin-catalog-fetch.js'

const officialIndex = {
  schemaVersion: 1 as const,
  updatedAt: '2026-12-22T13:27:31Z',
  plugins: [
    {
      id: 'cairn-starter',
      name: 'Cairn 入门插件',
      description: '纯文本入门插件',
      version: '0.1.0',
      author: 'Cairn',
      repoUrl: 'https://github.com/960602906/cairn-plugins.git',
      ref: 'v0.1.0',
      subpath: 'plugins/cairn-starter',
      capabilities: {
        skills: ['plugin:cairn-starter:commit-message'],
        rules: ['concise-diff.md'],
        commands: ['cairn-starter:review'],
        agents: [],
        hookCommands: [],
        mcpServers: [],
        hasExecutable: false,
      },
      tags: ['starter'],
    },
  ],
}

describe('fetchPluginCatalog', () => {
  it('parses the official index.json shape', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => officialIndex,
    })) as unknown as typeof fetch
    const catalog = await fetchPluginCatalog(DEFAULT_PLUGIN_CATALOG_URL, fetchImpl)
    expect(catalog.plugins[0]?.id).toBe('cairn-starter')
    expect(fetchImpl).toHaveBeenCalledWith(
      DEFAULT_PLUGIN_CATALOG_URL,
      expect.objectContaining({ headers: { Accept: 'application/json' } }),
    )
  })

  it('merges catalogs with later ids overriding', () => {
    const merged = mergePluginCatalogs([
      officialIndex,
      {
        schemaVersion: 1,
        plugins: [
          {
            ...officialIndex.plugins[0]!,
            version: '0.2.0',
            name: 'Custom override',
          },
          {
            id: 'extra.plugin',
            name: 'Extra',
            description: '',
            version: '1.0.0',
            repoUrl: 'https://github.com/x/p.git',
            ref: 'main',
          },
        ],
      },
    ])
    expect(merged.plugins).toHaveLength(2)
    expect(merged.plugins.find((p) => p.id === 'cairn-starter')?.version).toBe('0.2.0')
    expect(merged.plugins.find((p) => p.id === 'extra.plugin')?.name).toBe('Extra')
  })

  it('merges an empty catalog list', () => {
    expect(mergePluginCatalogs([])).toEqual({ schemaVersion: 1, plugins: [] })
  })

  it('keeps plugins without updatedAt when merging', () => {
    const merged = mergePluginCatalogs([
      { schemaVersion: 1, plugins: officialIndex.plugins },
      { schemaVersion: 1, plugins: [] },
    ])
    expect(merged.updatedAt).toBeUndefined()
    expect(merged.plugins).toHaveLength(1)
  })

  it('rejects empty catalog URLs and fetch failures', async () => {
    await expect(fetchPluginCatalog('  ', fetch)).rejects.toMatchObject({
      code: 'plugins.invalid_catalog',
    })
    const fetchFail = vi.fn(async () => {
      throw new TypeError('network down')
    }) as unknown as typeof fetch
    const fetchStringFail = vi.fn(async () => {
      throw 'offline'
    }) as unknown as typeof fetch
    await expect(fetchPluginCatalog(DEFAULT_PLUGIN_CATALOG_URL, fetchFail)).rejects.toBeInstanceOf(
      RpcError,
    )
    await expect(
      fetchPluginCatalog(DEFAULT_PLUGIN_CATALOG_URL, fetchStringFail),
    ).rejects.toBeInstanceOf(RpcError)
    const fetchBadStatus = vi.fn(async () => ({
      ok: false,
      status: 404,
    })) as unknown as typeof fetch
    await expect(
      fetchPluginCatalog(DEFAULT_PLUGIN_CATALOG_URL, fetchBadStatus),
    ).rejects.toMatchObject({ code: 'plugins.invalid_catalog' })
    const fetchBadJson = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('bad json')
      },
    })) as unknown as typeof fetch
    await expect(
      fetchPluginCatalog(DEFAULT_PLUGIN_CATALOG_URL, fetchBadJson),
    ).rejects.toMatchObject({
      code: 'plugins.invalid_catalog',
    })
    const fetchBadSchema = vi.fn(async () => ({
      ok: true,
      json: async () => ({ schemaVersion: 2, plugins: [] }),
    })) as unknown as typeof fetch
    await expect(
      fetchPluginCatalog(DEFAULT_PLUGIN_CATALOG_URL, fetchBadSchema),
    ).rejects.toMatchObject({ code: 'plugins.invalid_catalog' })
  })
})
