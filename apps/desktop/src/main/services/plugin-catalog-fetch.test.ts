import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PLUGIN_CATALOG_URL } from '@cairn/protocol'
import { fetchPluginCatalog } from './plugin-catalog-fetch.js'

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
})
