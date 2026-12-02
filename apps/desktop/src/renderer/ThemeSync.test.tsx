// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { ThemeSync } from './ThemeSync.js'

afterEach(cleanup)

const SWATCHES = {
  chrome: '#111111',
  paper: '#222222',
  raise: '#333333',
  accent: '#444444',
  fg: '#555555',
}

const PLUGIN_THEME = {
  id: 'prism.obsidian',
  pluginId: 'prism',
  name: 'Obsidian',
  mode: 'dark' as const,
  dark: { '--paper': '#000000' },
  swatches: SWATCHES,
}

const PLUGIN_LIST = {
  plugins: [
    {
      id: 'prism',
      name: 'Prism',
      origin: 'official' as const,
      themes: [PLUGIN_THEME],
    },
  ],
  skipped: [],
}

function setupThemeSync(initial: Settings) {
  let settings = initial
  const request = vi.fn(async (method: string, params: unknown) => {
    if (method === 'settings.get') return settings
    if (method === 'themePlugin.list') return PLUGIN_LIST
    if (method === 'settings.update') {
      settings = { ...settings, ...(params as Partial<Settings>) }
      return settings
    }
    return {}
  })
  const api = { ready: async () => {}, request, on: () => () => {} } as unknown as MainApi
  const store = createSessionStore(api)
  const attrs = new Map<string, string>()
  const props = new Map<string, string>()
  const root = {
    setAttribute: (key: string, value: string) => attrs.set(key, value),
    removeAttribute: (key: string) => attrs.delete(key),
    style: {
      setProperty: (key: string, value: string) => props.set(key, value),
      removeProperty: (key: string) => {
        props.delete(key)
      },
    },
  }
  render(
    <SessionStoreProvider store={store}>
      <ThemeSync env={{ root }} />
    </SessionStoreProvider>,
  )
  return { attrs, props, store }
}

describe('ThemeSync', () => {
  it('loads settings and applies the saved theme, then follows updates', async () => {
    let settings: Settings = { locale: 'zh-CN', providers: [], theme: 'dark' }
    const request = vi.fn(async (method: string, params: unknown) => {
      if (method === 'settings.get') return settings
      if (method === 'settings.update') {
        settings = { ...settings, ...(params as Partial<Settings>) }
        return settings
      }
      return {}
    })
    const api = { ready: async () => {}, request, on: () => () => {} } as unknown as MainApi
    const store = createSessionStore(api)
    const root = { setAttribute: vi.fn() }
    const env = { root }
    render(
      <SessionStoreProvider store={store}>
        <ThemeSync env={env} />
      </SessionStoreProvider>,
    )
    // 设置读到之前跟随系统（测试环境没有 matchMedia，按浅色处理）
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'light')
    await vi.waitFor(() => expect(root.setAttribute).toHaveBeenLastCalledWith('data-theme', 'dark'))
    await act(() => store.getState().updateSettings({ theme: 'light' }))
    expect(root.setAttribute).toHaveBeenLastCalledWith('data-theme', 'light')
  })

  it('applies the selected installed plugin theme', async () => {
    const { attrs, props } = setupThemeSync({
      locale: 'zh-CN',
      providers: [],
      theme: 'system',
      themePlugin: 'prism.obsidian',
    })
    await vi.waitFor(() => expect(attrs.get('data-theme-plugin')).toBe('prism.obsidian'))
    expect(attrs.get('data-theme')).toBe('dark')
    expect(props.get('--paper')).toBe('#000000')
  })

  it('falls back to the built-in theme when the selected plugin theme is gone', async () => {
    const { attrs, props } = setupThemeSync({
      locale: 'zh-CN',
      providers: [],
      theme: 'dark',
      themePlugin: 'prism.missing',
    })
    await vi.waitFor(() => expect(attrs.get('data-theme')).toBe('dark'))
    expect(attrs.has('data-theme-plugin')).toBe(false)
    expect(props.size).toBe(0)
  })
})
