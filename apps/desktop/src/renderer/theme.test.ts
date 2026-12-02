import { describe, expect, it, vi } from 'vitest'
import { applyTheme, isDarkTheme, resolveTheme, themeChoice } from './theme.js'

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
  it('maps system and the legacy palette names onto light and dark', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    for (const legacy of ['graphite', 'obsidian', 'bluestone', 'slate'] as const) {
      expect(resolveTheme(legacy, false)).toBe('dark')
      expect(themeChoice(legacy)).toBe('dark')
    }
    for (const legacy of ['paper', 'tundra'] as const) {
      expect(resolveTheme(legacy, true)).toBe('light')
      expect(themeChoice(legacy)).toBe('light')
    }
    expect(themeChoice('system')).toBe('system')
    expect(isDarkTheme('dark')).toBe(true)
    expect(isDarkTheme('light')).toBe(false)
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

  it('applies single-mode and adaptive theme plugin tokens and cleans up on reset', () => {
    const props = new Map<string, string>()
    const attrs = new Map<string, string>()
    const root = {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        removeProperty: (k: string) => {
          props.delete(k)
        },
      },
    }
    const fake = fakeMedia(false)
    const env = { root, matchMedia: () => fake.media as unknown as MediaQueryList }

    // Single-mode dark theme ignores system light
    applyTheme('system', env, undefined, {
      id: 'prism.obsidian',
      pluginId: 'prism',
      name: 'Obsidian',
      mode: 'dark',
      dark: { '--chrome': '#08080a', '--paper': '#0d0e11' },
      swatches: {
        chrome: '#08080a',
        paper: '#0d0e11',
        raise: '#131419',
        accent: '#8b93ff',
        fg: '#f2f4f8',
      },
    })()
    expect(attrs.get('data-theme')).toBe('dark')
    expect(attrs.get('data-theme-plugin')).toBe('prism.obsidian')
    expect(props.get('--chrome')).toBe('#08080a')

    // Adaptive theme follows system light -> dark
    const dispose = applyTheme('system', env, undefined, {
      id: 'prism.adaptive',
      pluginId: 'prism',
      name: 'Adaptive',
      mode: 'adaptive',
      light: { '--chrome': '#e8eef6' },
      dark: { '--chrome': '#08080a' },
      swatches: {
        chrome: '#08080a',
        paper: '#0d0e11',
        raise: '#131419',
        accent: '#8b93ff',
        fg: '#f2f4f8',
      },
    })
    expect(attrs.get('data-theme')).toBe('light')
    expect(props.get('--chrome')).toBe('#e8eef6')
    expect(props.has('--paper')).toBe(false)
    fake.set(true)
    expect(attrs.get('data-theme')).toBe('dark')
    expect(props.get('--chrome')).toBe('#08080a')
    dispose()

    // Clearing plugin restores built-in theme and removes inline token overrides
    applyTheme('light', env)()
    expect(attrs.get('data-theme')).toBe('light')
    expect(attrs.has('data-theme-plugin')).toBe(false)
    expect(props.size).toBe(0)
  })

  it('forces a single-mode light plugin even when the system is dark', () => {
    const props = new Map<string, string>()
    const attrs = new Map<string, string>()
    const root = {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        removeProperty: (k: string) => {
          props.delete(k)
        },
      },
    }
    const fake = fakeMedia(true)
    applyTheme(
      'system',
      { root, matchMedia: () => fake.media as unknown as MediaQueryList },
      undefined,
      {
        id: 'prism.paper',
        pluginId: 'prism',
        name: 'Paper',
        mode: 'light',
        light: { '--chrome': '#ffffff' },
        swatches: {
          chrome: '#ffffff',
          paper: '#ffffff',
          raise: '#ffffff',
          accent: '#18181b',
          fg: '#18181b',
        },
      },
    )()
    expect(attrs.get('data-theme')).toBe('light')
    expect(attrs.get('data-theme-plugin')).toBe('prism.paper')
    expect(props.get('--chrome')).toBe('#ffffff')
  })
})
