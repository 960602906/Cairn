import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  parseThemePlugin,
  resolveThemePluginIcon,
  THEME_PLUGIN_MAX_BYTES,
  ThemePluginError,
  ThemePluginErrorCode,
  themePluginInfo,
} from './theme-plugins.js'

const VALID_PLUGIN = {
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
      tokens: {
        '--chrome': '#08080a',
        '--paper': '#0d0e11',
        '--accent': '#8b93ff',
      },
    },
    {
      id: 'adaptive-prism',
      name: 'Adaptive Prism',
      light: {
        '--chrome': '#e8eef6',
        '--paper': '#f6f8fc',
        '--accent': '#2563eb',
      },
      dark: {
        '--chrome': '#08080a',
        '--paper': '#0d0e11',
        '--accent': '#8b93ff',
      },
    },
  ],
}

describe('parseThemePlugin & themePluginInfo', () => {
  it('parses single-mode and adaptive themes and computes swatches', () => {
    const manifest = parseThemePlugin(JSON.stringify(VALID_PLUGIN))
    const info = themePluginInfo(manifest, 'official')
    expect(info.id).toBe('prism-optical')
    expect(info.origin).toBe('official')
    expect(info.themes).toHaveLength(2)

    const [single, adaptive] = info.themes
    expect(single!.id).toBe('prism-optical.obsidian-dark')
    expect(single!.mode).toBe('dark')
    expect(single!.swatches.paper).toBe('#0d0e11')
    expect(single!.dark?.['--chrome']).toBe('#08080a')
    expect(single!.light).toBeUndefined()

    expect(adaptive!.id).toBe('prism-optical.adaptive-prism')
    expect(adaptive!.mode).toBe('adaptive')
    expect(adaptive!.lightSwatches?.paper).toBe('#f6f8fc')
    expect(adaptive!.darkSwatches?.paper).toBe('#0d0e11')
  })

  it('rejects non-theme plugins with UnsupportedType', () => {
    expect(() =>
      parseThemePlugin(JSON.stringify({ ...VALID_PLUGIN, type: 'provider' })),
    ).toThrowError(ThemePluginError)
    try {
      parseThemePlugin(JSON.stringify({ ...VALID_PLUGIN, type: 'provider' }))
    } catch (error) {
      expect((error as ThemePluginError).code).toBe(ThemePluginErrorCode.UnsupportedType)
    }
  })

  it('rejects unknown CSS tokens and CSS injection attempts', () => {
    const withUnknownToken = {
      ...VALID_PLUGIN,
      themes: [
        {
          id: 'bad',
          name: 'Bad',
          appearance: 'dark',
          tokens: { '--not-a-cairn-token': '#000' },
        },
      ],
    }
    expect(() => parseThemePlugin(JSON.stringify(withUnknownToken))).toThrowError(ThemePluginError)

    const withRemoteUrl = {
      ...VALID_PLUGIN,
      themes: [
        {
          id: 'bad-url',
          name: 'Bad URL',
          appearance: 'dark',
          tokens: { '--paper': 'url(https://evil.example/a.png)' },
        },
      ],
    }
    expect(() => parseThemePlugin(JSON.stringify(withRemoteUrl))).toThrowError(ThemePluginError)

    const withSemicolon = {
      ...VALID_PLUGIN,
      themes: [
        {
          id: 'bad-semi',
          name: 'Bad Semi',
          appearance: 'dark',
          tokens: { '--paper': '#000; color: red' },
        },
      ],
    }
    expect(() => parseThemePlugin(JSON.stringify(withSemicolon))).toThrowError(ThemePluginError)
  })

  it('validates the bundled Prism Optical example theme plugin JSON', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
    const json = fs.readFileSync(path.join(repoRoot, 'docs/dev/examples/prism-themes.json'), 'utf8')
    const manifest = parseThemePlugin(json)
    const info = themePluginInfo(manifest, 'official')
    expect(info.id).toBe('prism-optical')
    expect(info.themes).toHaveLength(6)
    expect(info.themes.filter((t) => t.mode === 'adaptive')).toHaveLength(2)
  })

  it('rejects oversized files, unsupported versions and non-numeric versions', () => {
    const codeOf = (text: string): string | undefined => {
      try {
        parseThemePlugin(text)
        return undefined
      } catch (error) {
        return (error as ThemePluginError).code
      }
    }

    expect(codeOf('x'.repeat(THEME_PLUGIN_MAX_BYTES + 1))).toBe(ThemePluginErrorCode.TooLarge)
    expect(codeOf(JSON.stringify({ ...VALID_PLUGIN, schemaVersion: 2 }))).toBe(
      ThemePluginErrorCode.UnsupportedVersion,
    )
    expect(codeOf(JSON.stringify({ ...VALID_PLUGIN, schemaVersion: '1' }))).toBe(
      ThemePluginErrorCode.Invalid,
    )
  })

  it('expands light and adaptive themes with sparse token fallbacks', () => {
    const manifest = parseThemePlugin(
      JSON.stringify({
        schemaVersion: 1,
        type: 'theme',
        id: 'fallback',
        name: 'Fallback',
        themes: [
          {
            id: 'light',
            name: 'Light',
            appearance: 'light',
            tokens: { '--paper': '#fafafa' },
          },
          {
            id: 'adaptive',
            name: 'Adaptive',
            description: 'Adapts to the system',
            light: { '--chrome': '#eeeeee', '--ink': '#111111' },
            dark: { '--raise': '#222222' },
          },
          {
            id: 'dark',
            name: 'Dark',
            appearance: 'dark',
            description: 'Dark description',
            tokens: { '--paper': '#000000', '--accent': '#ff0000', '--fg': '#ffffff' },
          },
        ],
      }),
    )
    const info = themePluginInfo(manifest)
    expect(info.origin).toBe('local')
    expect(info.author).toBeUndefined()
    expect(info.version).toBeUndefined()
    expect(info.description).toBeUndefined()
    expect(info.homepage).toBeUndefined()
    expect(info.icon).toBeUndefined()

    const [light, adaptive, dark] = info.themes
    expect(light?.mode).toBe('light')
    expect(light?.light).toEqual({ '--paper': '#fafafa' })
    expect(light?.dark).toBeUndefined()
    expect(light?.swatches).toEqual({
      chrome: '#f5f5f6',
      paper: '#fafafa',
      raise: '#fafafa',
      accent: '#18181b',
      fg: '#18181b',
    })

    expect(adaptive?.mode).toBe('adaptive')
    expect(adaptive?.description).toBe('Adapts to the system')
    expect(adaptive?.lightSwatches).toEqual({
      chrome: '#eeeeee',
      paper: '#ffffff',
      raise: '#ffffff',
      accent: '#111111',
      fg: '#18181b',
    })
    expect(adaptive?.darkSwatches).toEqual({
      chrome: '#0a0c10',
      paper: '#0f1217',
      raise: '#222222',
      accent: '#8b93ff',
      fg: '#edf0f6',
    })
    expect(adaptive?.swatches).toEqual(adaptive?.darkSwatches)

    expect(dark?.description).toBe('Dark description')
    expect(dark?.swatches).toEqual({
      chrome: '#0a0c10',
      paper: '#000000',
      raise: '#000000',
      accent: '#ff0000',
      fg: '#ffffff',
    })
  })

  it('resolves relative icons and copies optional metadata', () => {
    const full = {
      ...VALID_PLUGIN,
      author: 'Cairn',
      version: '1.0.0',
      description: 'A theme plugin',
      homepage: 'https://example.com/prism',
      icon: 'https://example.com/icon.png',
      themes: [
        {
          id: 'dark',
          name: 'Dark',
          description: 'Dark theme',
          appearance: 'dark',
          tokens: { '--paper': '#000000' },
        },
      ],
    }
    const manifest = parseThemePlugin(JSON.stringify(full))
    expect(themePluginInfo(manifest)).toMatchObject({
      author: 'Cairn',
      version: '1.0.0',
      description: 'A theme plugin',
      homepage: 'https://example.com/prism',
      icon: 'https://example.com/icon.png',
    })
    expect(themePluginInfo(manifest).themes[0]?.description).toBe('Dark theme')

    const relative = parseThemePlugin(JSON.stringify({ ...full, icon: './icon.png' }))
    expect(resolveThemePluginIcon(relative, undefined).icon).toBeUndefined()
    expect(resolveThemePluginIcon(relative, 'https://example.com/plugins/').icon).toBe(
      'https://example.com/plugins/icon.png',
    )
    expect(themePluginInfo(relative).icon).toBeUndefined()
  })
})
