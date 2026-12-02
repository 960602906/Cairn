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

  it('covers size, JSON, schemaVersion, mode refinements, chevron SVG, and icon resolution', () => {
    expect(() => parseThemePlugin('x'.repeat(THEME_PLUGIN_MAX_BYTES + 1))).toThrowError(
      ThemePluginError,
    )
    expect(() => parseThemePlugin('{bad json')).toThrowError(ThemePluginError)
    expect(() =>
      parseThemePlugin(JSON.stringify({ ...VALID_PLUGIN, schemaVersion: 99 })),
    ).toThrowError(ThemePluginError)

    for (const badEntry of [
      { id: 'a', name: 'A', tokens: { '--paper': '#fff' } },
      {
        id: 'b',
        name: 'B',
        appearance: 'dark',
        tokens: { '--paper': '#000' },
        light: { '--paper': '#fff' },
      },
      { id: 'c', name: 'C', light: { '--paper': '#fff' } },
      { id: 'd', name: 'D', appearance: 'dark', tokens: {} },
      { id: 'e', name: 'E', appearance: 'dark', tokens: { '--paper': '   ' } },
      {
        id: 'f',
        name: 'F',
        appearance: 'dark',
        tokens: { '--select-chevron': 'url("https://evil.example/x.svg")' },
      },
    ]) {
      expect(() =>
        parseThemePlugin(JSON.stringify({ ...VALID_PLUGIN, themes: [badEntry] })),
      ).toThrowError(ThemePluginError)
    }

    const withChevron = parseThemePlugin(
      JSON.stringify({
        ...VALID_PLUGIN,
        icon: 'icons/prism.svg',
        themes: [
          {
            id: 'light-only',
            name: 'Light Only',
            appearance: 'light',
            tokens: {
              '--select-chevron':
                'url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E")',
            },
          },
        ],
      }),
    )
    const resolved = resolveThemePluginIcon(
      withChevron,
      'https://raw.githubusercontent.com/960602906/cairn-provider-plugins/main/index.json',
    )
    expect(resolved.icon).toBe(
      'https://raw.githubusercontent.com/960602906/cairn-provider-plugins/main/icons/prism.svg',
    )
    const info = themePluginInfo(resolved)
    expect(info.icon).toBe(resolved.icon)
    expect(info.themes[0]?.mode).toBe('light')
    expect(resolveThemePluginIcon(withChevron, undefined).icon).toBeUndefined()
  })
})
