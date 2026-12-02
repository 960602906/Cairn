import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

describe('createThemeCatalogService', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-theme-catalog-'))
  })

  afterEach(() => {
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

    const catalog = createThemeCatalogService({
      plugins,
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

  it('handles unreachable, invalid index, unsupported version, changed sha256, and not_found', async () => {
    const plugins = createThemePluginService({ dir: path.join(root, 'theme-plugins-err') })
    const makeCatalog = (handler: (url: string) => Promise<Response>) =>
      createThemeCatalogService({
        plugins,
        files: 'http://127.0.0.1:9999/',
        fetch: (input) => handler(String(input)),
      })

    await expect(
      makeCatalog(async () => new Response('down', { status: 503 })).list(),
    ).rejects.toMatchObject({ code: 'providers.catalog.unreachable' })

    await expect(
      makeCatalog(async () => new Response('{bad-json', { status: 200 })).list(),
    ).rejects.toMatchObject({ code: 'providers.catalog.invalid' })

    await expect(
      makeCatalog(
        async () =>
          new Response(JSON.stringify({ schemaVersion: 99, plugins: [] }), { status: 200 }),
      ).list(),
    ).rejects.toMatchObject({ code: 'providers.catalog.unsupported_version' })

    const okCatalog = makeCatalog(async (url) => {
      if (url.endsWith('/index.json')) return new Response(INDEX_JSON, { status: 200 })
      return new Response(THEME_JSON, { status: 200 })
    })
    await expect(okCatalog.preview({ id: 'missing' })).rejects.toMatchObject({
      code: 'providers.catalog.not_found',
    })
    await expect(
      okCatalog.install({ id: 'prism-optical', sha256: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'providers.catalog.changed' })
  })
})
