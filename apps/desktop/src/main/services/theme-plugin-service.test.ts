import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createThemePluginService } from './theme-plugin-service.js'

const SAMPLE_THEME_JSON = JSON.stringify({
  schemaVersion: 1,
  type: 'theme',
  id: 'prism-optical',
  name: 'Prism Optical',
  author: 'Cairn',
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

describe('createThemePluginService', () => {
  let root: string
  let dir: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-theme-plugins-'))
    dir = path.join(root, 'theme-plugins')
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('previews, installs, lists, and removes local theme plugins', () => {
    const source = path.join(root, 'prism.json')
    fs.writeFileSync(source, SAMPLE_THEME_JSON)
    const service = createThemePluginService({ dir })

    const preview = service.install({ path: source })
    expect(preview.installed).toBe(false)
    expect(preview.replaces).toBe(false)
    expect(preview.plugin.id).toBe('prism-optical')
    expect(service.list().plugins).toHaveLength(0)

    const installed = service.install({ path: source, confirm: true })
    expect(installed.installed).toBe(true)
    expect(service.list().plugins).toHaveLength(1)
    expect(service.list().plugins[0]?.origin).toBe('local')

    service.remove({ id: 'prism-optical' })
    expect(service.list().plugins).toHaveLength(0)
  })

  it('preserves official provenance for catalog installs unless file is tampered', () => {
    const service = createThemePluginService({ dir })
    service.installText(SAMPLE_THEME_JSON, {
      expectId: 'prism-optical',
      origin: 'official',
    })
    expect(service.list().plugins[0]?.origin).toBe('official')

    const file = path.join(dir, 'prism-optical.json')
    fs.appendFileSync(file, '\n')
    expect(service.list().plugins[0]?.origin).toBe('local')
  })
})
