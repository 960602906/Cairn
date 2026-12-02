import { describe, expect, it } from 'vitest'
import {
  isSafeThemeTokenValue,
  ThemePluginEntry,
  ThemePluginInfo,
  ThemePluginManifest,
  ThemeTokens,
} from './themes.js'

const entry = {
  id: 'dark',
  name: 'Dark',
  appearance: 'dark',
  tokens: { '--paper': '#000000' },
}

const manifest = {
  schemaVersion: 1,
  type: 'theme',
  id: 'prism-optical',
  name: 'Prism',
  themes: [entry],
}

describe('isSafeThemeTokenValue', () => {
  it('accepts only known tokens with short, safe values', () => {
    expect(isSafeThemeTokenValue('--not-a-token', '#000')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', '')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', '   ')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', '#ffffff')).toBe(true)
    expect(isSafeThemeTokenValue('--paper', `#${'a'.repeat(241)}`)).toBe(false)
    expect(isSafeThemeTokenValue('--paper', '#000; color: red')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', 'url(https://evil.example/a.png)')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', 'red /* comment */')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', '@import "x"')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', 'expression(alert(1))')).toBe(false)
    expect(isSafeThemeTokenValue('--paper', 'javascript:alert(1)')).toBe(false)
  })

  it('restricts the select chevron to inline SVG data URLs', () => {
    const svg = `url("data:image/svg+xml,${encodeURIComponent('<svg></svg>')}")`
    expect(isSafeThemeTokenValue('--select-chevron', svg)).toBe(true)
    expect(isSafeThemeTokenValue('--select-chevron', 'url(https://evil.example/x.svg)')).toBe(false)
    expect(isSafeThemeTokenValue('--select-chevron', 'url("data:image/svg+xml,<script>")')).toBe(
      false,
    )
  })
})

describe('theme plugin schemas', () => {
  it('requires at least one safe, known token', () => {
    expect(ThemeTokens.safeParse({}).success).toBe(false)
    expect(ThemeTokens.safeParse({ '--not-a-token': '#000' }).success).toBe(false)
    expect(ThemeTokens.safeParse({ '--paper': '#000; color: red' }).success).toBe(false)
    expect(ThemeTokens.safeParse({ '--paper': '#000000' }).success).toBe(true)
  })

  it('rejects mixed modes and incomplete adaptive themes', () => {
    expect(
      ThemePluginEntry.safeParse({
        ...entry,
        light: { '--paper': '#fff' },
        dark: { '--paper': '#000' },
      }).success,
    ).toBe(false)
    expect(ThemePluginEntry.safeParse({ ...entry, appearance: undefined }).success).toBe(false)
    expect(
      ThemePluginEntry.safeParse({
        id: 'adaptive',
        name: 'Adaptive',
        light: { '--paper': '#fff' },
      }).success,
    ).toBe(false)
    expect(
      ThemePluginEntry.safeParse({
        id: 'adaptive',
        name: 'Adaptive',
        light: { '--paper': '#fff' },
        dark: { '--paper': '#000' },
      }).success,
    ).toBe(true)
  })

  it('accepts https, data and relative icons and rejects everything else', () => {
    expect(ThemePluginManifest.safeParse({ ...manifest, icon: 'https://x/y.png' }).success).toBe(
      true,
    )
    expect(
      ThemePluginManifest.safeParse({ ...manifest, icon: 'data:image/png;base64,AAAA' }).success,
    ).toBe(true)
    expect(ThemePluginManifest.safeParse({ ...manifest, icon: './icon.png' }).success).toBe(true)
    expect(ThemePluginManifest.safeParse({ ...manifest, icon: 'ftp://x/y.png' }).success).toBe(
      false,
    )
    expect(ThemePluginManifest.safeParse({ ...manifest, icon: 'data:text/plain,x' }).success).toBe(
      false,
    )
  })

  it('rejects duplicate theme ids and malformed manifests', () => {
    expect(
      ThemePluginManifest.safeParse({ ...manifest, themes: [entry, { ...entry, name: 'Again' }] })
        .success,
    ).toBe(false)
    expect(
      ThemePluginManifest.safeParse({ type: 'theme', id: 'x', name: 'X', themes: [] }).success,
    ).toBe(false)
  })

  it('validates installed plugin icons with the stricter https/data schema', () => {
    const info = { id: 'prism', name: 'Prism', origin: 'local', themes: [] }
    expect(ThemePluginInfo.safeParse({ ...info, icon: 'https://x/y.png' }).success).toBe(true)
    expect(ThemePluginInfo.safeParse({ ...info, icon: 'data:image/png;base64,AAAA' }).success).toBe(
      true,
    )
    expect(ThemePluginInfo.safeParse({ ...info, icon: './icon.png' }).success).toBe(false)
  })
})
