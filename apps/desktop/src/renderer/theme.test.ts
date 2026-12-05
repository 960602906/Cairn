import { describe, expect, it, vi } from 'vitest'
import { applyTheme, isDarkTheme, previewPalettes, resolveTheme, themeChoice } from './theme.js'

function fakeMedia(matches: boolean) {
  const listeners = new Set<() => void>()
  const media = {
    matches,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  }
  return {
    media,
    listeners,
    set(next: boolean) {
      media.matches = next
      for (const l of listeners) l()
    },
  }
}

describe('resolveTheme', () => {
  it('keeps base palettes and resolves the Prism suite', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')

    // 两套自适应主题随系统明暗切换。
    expect(resolveTheme('prism-crystal-obsidian', true)).toBe('prism-crystal-dark')
    expect(resolveTheme('prism-crystal-obsidian', false)).toBe('prism-crystal-light')
    expect(resolveTheme('prism-alabaster-charcoal', true)).toBe('prism-warm-dark')
    expect(resolveTheme('prism-alabaster-charcoal', false)).toBe('prism-warm-light')

    // 四套固定主题各取其中一套配色。
    expect(resolveTheme('prism-obsidian-dark', false)).toBe('prism-crystal-dark')
    expect(resolveTheme('prism-warm-charcoal', false)).toBe('prism-warm-dark')
    expect(resolveTheme('prism-daylight-crystal', true)).toBe('prism-crystal-light')
    expect(resolveTheme('prism-warm-alabaster', true)).toBe('prism-warm-light')
  })

  it('normalizes legacy palette names', () => {
    for (const legacy of ['paper', 'tundra'] as const) {
      expect(themeChoice(legacy)).toBe('light')
    }
    for (const legacy of ['bluestone', 'obsidian', 'slate', 'graphite'] as const) {
      expect(themeChoice(legacy)).toBe('dark')
    }
    for (const choice of [
      'system',
      'prism-crystal-obsidian',
      'prism-alabaster-charcoal',
      'prism-obsidian-dark',
      'prism-warm-charcoal',
      'prism-daylight-crystal',
      'prism-warm-alabaster',
    ] as const) {
      expect(themeChoice(choice)).toBe(choice)
    }
  })

  it('classifies palettes by appearance', () => {
    for (const palette of ['dark', 'prism-crystal-dark', 'prism-warm-dark'] as const) {
      expect(isDarkTheme(palette)).toBe(true)
    }
    for (const palette of ['light', 'prism-crystal-light', 'prism-warm-light'] as const) {
      expect(isDarkTheme(palette)).toBe(false)
    }
  })

  it('previews one palette for fixed themes and two for adaptive themes', () => {
    expect(previewPalettes('light')).toEqual(['light'])
    expect(previewPalettes('dark')).toEqual(['dark'])
    expect(previewPalettes('system')).toEqual(['light', 'dark'])
    expect(previewPalettes('prism-crystal-obsidian')).toEqual([
      'prism-crystal-light',
      'prism-crystal-dark',
    ])
    expect(previewPalettes('prism-alabaster-charcoal')).toEqual([
      'prism-warm-light',
      'prism-warm-dark',
    ])
    expect(previewPalettes('prism-obsidian-dark')).toEqual(['prism-crystal-dark'])
  })
})

describe('applyTheme', () => {
  it('writes an explicit theme without listening to the system', () => {
    const root = { setAttribute: vi.fn() }
    const matchMedia = vi.fn()
    const onResolved = vi.fn()
    applyTheme('dark', { root, matchMedia }, onResolved)()
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'dark')
    expect(matchMedia).not.toHaveBeenCalled()
    expect(onResolved).toHaveBeenCalledWith('dark', true)
  })

  it('resolves a fixed Prism theme to its palette', () => {
    const root = { setAttribute: vi.fn() }
    const onResolved = vi.fn()
    applyTheme('prism-warm-alabaster', { root }, onResolved)()
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'prism-warm-light')
    expect(onResolved).toHaveBeenCalledWith('prism-warm-light', false)
  })

  it('follows system changes for adaptive Prism themes until disposed', () => {
    const root = { setAttribute: vi.fn() }
    const fake = fakeMedia(false)
    const onResolved = vi.fn()
    const dispose = applyTheme(
      'prism-crystal-obsidian',
      { root, matchMedia: () => fake.media as unknown as MediaQueryList },
      onResolved,
    )
    expect(root.setAttribute).toHaveBeenLastCalledWith('data-theme', 'prism-crystal-light')
    fake.set(true)
    expect(root.setAttribute).toHaveBeenLastCalledWith('data-theme', 'prism-crystal-dark')
    expect(onResolved).toHaveBeenLastCalledWith('prism-crystal-dark', true)
    dispose()
    expect(fake.listeners.size).toBe(0)
  })

  it('follows system changes until disposed', () => {
    const root = { setAttribute: vi.fn() }
    const fake = fakeMedia(false)
    const dispose = applyTheme('system', {
      root,
      matchMedia: () => fake.media as unknown as MediaQueryList,
    })
    expect(root.setAttribute).toHaveBeenLastCalledWith('data-theme', 'light')
    fake.set(true)
    expect(root.setAttribute).toHaveBeenLastCalledWith('data-theme', 'dark')
    dispose()
    expect(fake.listeners.size).toBe(0)
  })

  it('treats system as light without matchMedia', () => {
    const root = { setAttribute: vi.fn() }
    applyTheme('system', { root })()
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'light')
  })
})
