import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import { createThemePluginService } from './theme-plugin-service.js'

const errorCode = (action: () => unknown): string | undefined => {
  try {
    action()
    return undefined
  } catch (error) {
    return (error as { code?: string }).code
  }
}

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
    vi.restoreAllMocks()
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

  it('returns an empty list when the directory is missing or not a directory', () => {
    const missingDir = createThemePluginService({ dir })
    expect(missingDir.list()).toEqual({ plugins: [], skipped: [] })

    const file = path.join(root, 'not-a-dir')
    fs.writeFileSync(file, 'x')
    expect(createThemePluginService({ dir: file }).list()).toEqual({ plugins: [], skipped: [] })
  })

  it('skips malformed, oversized, symlinked, duplicate and non-file plugin entries', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'invalid.json'), 'not json')
    fs.writeFileSync(path.join(dir, 'big.json'), ' '.repeat(256 * 1024 + 1))
    fs.mkdirSync(path.join(dir, 'dir.json'))
    const source = path.join(root, 'source.json')
    fs.writeFileSync(source, SAMPLE_THEME_JSON)
    // Windows 上创建符号链接通常需要开发者模式或管理员权限，跳过这两个文件。
    const symlinks = process.platform !== 'win32'
    if (symlinks) {
      fs.symlinkSync(source, path.join(dir, 'link.json'))
      fs.symlinkSync(path.join(root, 'missing.json'), path.join(dir, 'dangling.json'))
    }
    fs.writeFileSync(path.join(dir, 'a.json'), SAMPLE_THEME_JSON)
    fs.writeFileSync(
      path.join(dir, 'b.json'),
      SAMPLE_THEME_JSON.replace('Prism Optical', 'Prism Copy'),
    )

    const result = createThemePluginService({ dir }).list()
    expect(result.plugins.map((plugin) => plugin.id)).toEqual(['prism-optical'])
    const expected = [
      { file: 'big.json', code: 'themes.plugin.too_large' },
      { file: 'b.json', code: 'themes.plugin.duplicate' },
      { file: 'dir.json', code: 'themes.plugin.invalid' },
      { file: 'invalid.json', code: 'themes.plugin.invalid' },
    ]
    if (symlinks) {
      expected.push(
        { file: 'dangling.json', code: 'themes.plugin.invalid' },
        { file: 'link.json', code: 'themes.plugin.invalid' },
      )
    }
    expect(result.skipped).toEqual(expect.arrayContaining(expected))
  })

  it('reads provenance defensively and ignores malformed records', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'prism-optical.json'), SAMPLE_THEME_JSON)
    const provenance = path.join(dir, '.provenance.json')
    fs.writeFileSync(provenance, 'not json')
    expect(createThemePluginService({ dir }).list().plugins[0]?.origin).toBe('local')

    fs.writeFileSync(provenance, JSON.stringify({ version: 1 }))
    expect(createThemePluginService({ dir }).list().plugins[0]?.origin).toBe('local')

    fs.writeFileSync(
      provenance,
      JSON.stringify({
        version: 1,
        plugins: {
          'prism-optical': { origin: 'unknown', sha256: 'x' },
          other: { origin: 'official', sha256: 42 },
        },
      }),
    )
    expect(createThemePluginService({ dir }).list().plugins[0]?.origin).toBe('local')
  })

  it('replaces an existing file with the same plugin id and clears provenance on remove', () => {
    const service = createThemePluginService({ dir })
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'old-name.json'), SAMPLE_THEME_JSON)
    const source = path.join(root, 'source.json')
    fs.writeFileSync(source, SAMPLE_THEME_JSON)

    const installed = service.install({ path: source, confirm: true })
    expect(installed.replaces).toBe(true)
    expect(fs.existsSync(path.join(dir, 'old-name.json'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'prism-optical.json'))).toBe(true)

    service.installText(SAMPLE_THEME_JSON, { origin: 'official' })
    service.remove({ id: 'prism-optical' })
    const records = JSON.parse(fs.readFileSync(path.join(dir, '.provenance.json'), 'utf8')) as {
      plugins: Record<string, unknown>
    }
    expect(records.plugins['prism-optical']).toBeUndefined()
  })

  it('reports missing files, invalid ids and catalog id mismatches', () => {
    const service = createThemePluginService({ dir })
    expect(errorCode(() => service.install({ path: path.join(root, 'missing.json') }))).toBe(
      'themes.plugin.not_found',
    )
    expect(errorCode(() => service.remove({ id: 'Bad Id' }))).toBe('themes.plugin.not_found')
    expect(errorCode(() => service.remove({ id: 'absent' }))).toBe('themes.plugin.not_found')
    expect(
      errorCode(() =>
        service.installText(SAMPLE_THEME_JSON, { expectId: 'another', origin: 'official' }),
      ),
    ).toBe('providers.catalog.invalid')
  })

  it('rethrows parse errors with and without an issue path', () => {
    const service = createThemePluginService({ dir })
    expect(errorCode(() => service.previewText('not json', { origin: 'official' }))).toBe(
      'themes.plugin.invalid',
    )
    const unknownToken = JSON.stringify({
      schemaVersion: 1,
      type: 'theme',
      id: 'prism-optical',
      name: 'Prism',
      themes: [
        {
          id: 'bad',
          name: 'Bad',
          appearance: 'dark',
          tokens: { '--nope': '#000' },
        },
      ],
    })
    try {
      service.previewText(unknownToken, { origin: 'official' })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(RpcError)
      expect((error as RpcError).code).toBe('themes.plugin.invalid')
      expect((error as RpcError).params).toMatchObject({ path: expect.stringContaining('tokens') })
    }
  })

  it('picks a file through the optional dialog', async () => {
    await expect(createThemePluginService({ dir }).pick()).resolves.toEqual({})
    await expect(
      createThemePluginService({ dir, pickFile: async () => '/tmp/theme.json' }).pick(),
    ).resolves.toEqual({ path: '/tmp/theme.json' })
    await expect(
      createThemePluginService({ dir, pickFile: async () => undefined }).pick(),
    ).resolves.toEqual({})
  })

  it('resolves relative icons when the catalog source is provided', () => {
    const manifest = {
      schemaVersion: 1,
      type: 'theme',
      id: 'prism-optical',
      name: 'Prism',
      icon: './icon.png',
      themes: [
        {
          id: 'dark',
          name: 'Dark',
          appearance: 'dark',
          tokens: { '--paper': '#000' },
        },
      ],
    }
    const preview = createThemePluginService({ dir }).previewText(JSON.stringify(manifest), {
      base: 'https://example.com/plugins/',
      origin: 'official',
    })
    expect(preview.plugin.icon).toBe('https://example.com/plugins/icon.png')
  })

  it('records unexpected filesystem errors as invalid and rethrows readdir failures', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'a.json'), SAMPLE_THEME_JSON)
    const service = createThemePluginService({ dir })
    const readFileSync = fs.readFileSync.bind(fs)

    vi.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => {
      if (String(file).endsWith('a.json')) throw new Error('boom')
      return readFileSync(file, ...args)
    })
    expect(service.list()).toEqual({
      plugins: [],
      skipped: [{ file: 'a.json', code: 'themes.plugin.invalid' }],
    })

    vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
      throw new Error('readdir boom')
    })
    expect(() => service.list()).toThrow('readdir boom')
  })

  it('continues when a file disappears between readdir and load', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'a.json'), SAMPLE_THEME_JSON)
    const readFileSync = fs.readFileSync.bind(fs)
    vi.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => {
      if (String(file).endsWith('a.json')) {
        const error = new Error('gone') as Error & { code: string }
        error.code = 'ENOENT'
        throw error
      }
      return readFileSync(file, ...args)
    })
    expect(createThemePluginService({ dir }).list()).toEqual({ plugins: [], skipped: [] })
  })

  it('rethrows non-missing errors while installing a file', () => {
    fs.mkdirSync(dir, { recursive: true })
    const source = path.join(dir, 'a.json')
    fs.writeFileSync(source, SAMPLE_THEME_JSON)
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw new Error('install boom')
    })
    expect(() => createThemePluginService({ dir }).install({ path: source })).toThrow(
      'install boom',
    )
  })
})
