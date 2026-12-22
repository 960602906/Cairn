import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PLUGIN_CATALOG_URL,
  PluginCatalogSchema,
  listPluginCatalogSourceUrls,
  resolvePluginCatalogUrl,
} from './plugin-catalog.js'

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
      tags: ['starter', 'text-only'],
    },
  ],
}

describe('plugin catalog (ADR-0072)', () => {
  it('parses the official cairn-plugins index shape', () => {
    expect(PluginCatalogSchema.parse(officialIndex)).toEqual(officialIndex)
  })

  it('defaults to the official catalog URL when unset', () => {
    expect(DEFAULT_PLUGIN_CATALOG_URL).toBe(
      'https://raw.githubusercontent.com/960602906/cairn-plugins/main/index.json',
    )
    expect(resolvePluginCatalogUrl(undefined)).toBe(DEFAULT_PLUGIN_CATALOG_URL)
    expect(resolvePluginCatalogUrl('')).toBe(DEFAULT_PLUGIN_CATALOG_URL)
    expect(resolvePluginCatalogUrl('https://example.com/index.json')).toBe(
      'https://example.com/index.json',
    )
    expect(listPluginCatalogSourceUrls(undefined)).toEqual([DEFAULT_PLUGIN_CATALOG_URL])
    expect(listPluginCatalogSourceUrls('https://example.com/custom.json')).toEqual([
      DEFAULT_PLUGIN_CATALOG_URL,
      'https://example.com/custom.json',
    ])
    expect(listPluginCatalogSourceUrls(DEFAULT_PLUGIN_CATALOG_URL)).toEqual([
      DEFAULT_PLUGIN_CATALOG_URL,
    ])
    expect(listPluginCatalogSourceUrls('  https://custom.test/index.json  ')).toEqual([
      DEFAULT_PLUGIN_CATALOG_URL,
      'https://custom.test/index.json',
    ])
  })
})
