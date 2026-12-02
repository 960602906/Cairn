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

  it('handles pick, duplicates, skipped invalid files, replacements, and error cases', async () => {
    const picked = createThemePluginService({ dir, pickFile: async () => '/tmp/theme.json' })
    expect(await picked.pick()).toEqual({ path: '/tmp/theme.json' })
    expect(await createThemePluginService({ dir }).pick()).toEqual({})

    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'a-prism.json'), SAMPLE_THEME_JSON)
    fs.writeFileSync(path.join(dir, 'b-prism.json'), SAMPLE_THEME_JSON)
    fs.writeFileSync(path.join(dir, 'broken.json'), '{not-json')
    fs.writeFileSync(path.join(dir, '.provenance.json'), '{bad-json')

    const service = createThemePluginService({ dir })
    const listed = service.list()
    expect(listed.plugins).toHaveLength(1)
    expect(listed.skipped.map((s) => s.code)).toEqual([
      'themes.plugin.duplicate',
      'themes.plugin.invalid',
    ])

    // Replacing existing via installText cleans up old filename
    const replaced = service.installText(SAMPLE_THEME_JSON, {
      expectId: 'prism-optical',
      origin: 'third-party',
    })
    expect(replaced.replaces).toBe(true)
    expect(fs.existsSync(path.join(dir, 'a-prism.json'))).toBe(false)

    // Preview mismatch & error paths
    expect(() => service.previewText(SAMPLE_THEME_JSON, { expectId: 'other-id' })).toThrow()
    expect(() => service.previewText('{bad', {})).toThrow()
    expect(() => service.install({ path: path.join(root, 'missing.json') })).toThrow()
    expect(() => service.install({ path: dir })).toThrow()
    expect(() => service.remove({ id: 'BAD ID' })).toThrow()
    expect(() => service.remove({ id: 'nonexistent' })).toThrow()

    // Oversized file rejected
    const bigFile = path.join(root, 'big.json')
    fs.writeFileSync(bigFile, 'x'.repeat(300 * 1024))
    expect(() => service.install({ path: bigFile })).toThrow()

    // Non-existent dir lists empty cleanly
    expect(createThemePluginService({ dir: path.join(root, 'never-created') }).list()).toEqual({
      plugins: [],
      skipped: [],
    })
  })
})
