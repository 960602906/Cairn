// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { Settings, SettingsPatch, ThemePluginInfo } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { ThemeSync } from '../ThemeSync.js'
import { GeneralSettings } from './GeneralSettings.js'
import { ThemePluginsSection } from './ThemePluginsSection.js'

afterEach(cleanup)

const OFFICIAL_PLUGIN: ThemePluginInfo = {
  id: 'prism-optical',
  name: 'Prism Optical',
  author: 'Cairn',
  origin: 'official',
  version: '1.0.0',
  description: 'Optical themes',
  homepage: 'https://github.com/960602906/Cairn',
  themes: [
    {
      id: 'prism-optical.obsidian-dark',
      pluginId: 'prism-optical',
      name: 'Obsidian Dark',
      description: 'Deep dark slate',
      mode: 'dark',
      dark: { '--chrome': '#08080a', '--paper': '#0d0e11', '--accent': '#8b93ff' },
      swatches: {
        chrome: '#08080a',
        paper: '#0d0e11',
        raise: '#131419',
        accent: '#8b93ff',
        fg: '#f2f4f8',
      },
    },
    {
      id: 'prism-optical.adaptive',
      pluginId: 'prism-optical',
      name: 'Prism Adaptive',
      mode: 'adaptive',
      light: { '--chrome': '#e8eef6', '--paper': '#f6f8fc', '--accent': '#2563eb' },
      dark: { '--chrome': '#08080a', '--paper': '#0d0e11', '--accent': '#8b93ff' },
      swatches: {
        chrome: '#08080a',
        paper: '#0d0e11',
        raise: '#131419',
        accent: '#8b93ff',
        fg: '#f2f4f8',
      },
      lightSwatches: {
        chrome: '#e8eef6',
        paper: '#f6f8fc',
        raise: '#ffffff',
        accent: '#2563eb',
        fg: '#141a24',
      },
      darkSwatches: {
        chrome: '#08080a',
        paper: '#0d0e11',
        raise: '#131419',
        accent: '#8b93ff',
        fg: '#f2f4f8',
      },
    },
  ],
}

function setup(options?: {
  plugins?: ThemePluginInfo[]
  skipped?: { file: string; code: string }[]
  initialThemePlugin?: string
}) {
  let settings: Settings = {
    locale: 'zh-CN',
    providers: [],
    ...(options?.initialThemePlugin ? { themePlugin: options.initialThemePlugin } : {}),
  }
  const updates: SettingsPatch[] = []
  const request = vi.fn(async (method: string, params: unknown) => {
    if (method === 'settings.get') return settings
    if (method === 'settings.update') {
      const patch = params as SettingsPatch
      updates.push(patch)
      const { themePlugin, ...rest } = patch
      settings = { ...settings, ...rest } as Settings
      if (themePlugin !== undefined) {
        const { themePlugin: _, ...without } = settings
        settings = themePlugin === null ? without : { ...without, themePlugin }
      }
      return settings
    }
    if (method === 'themePlugin.list') {
      return { plugins: options?.plugins ?? [], skipped: options?.skipped ?? [] }
    }
    return {}
  })
  const api: MainApi = {
    ready: async () => undefined,
    request: request as MainApi['request'],
    on: () => () => undefined,
  }
  const store = createSessionStore(api)
  const i18n = createI18n('zh-CN')
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>
        <ThemeSync />
        <ThemePluginsSection />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { store, request, updates }
}

describe('ThemePluginsSection', () => {
  it('activates an installed theme plugin and switches back to a built-in theme', async () => {
    const { updates } = setup({ plugins: [OFFICIAL_PLUGIN] })

    const obsidianBtn = await screen.findByRole('radio', { name: /Obsidian Dark/ })
    fireEvent.click(obsidianBtn)
    await waitFor(
      () => expect(updates.at(-1)).toEqual({ themePlugin: 'prism-optical.obsidian-dark' }),
      { timeout: 500 },
    )

    fireEvent.click(screen.getByRole('radio', { name: /^浅色/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ theme: 'light', themePlugin: null }), {
      timeout: 500,
    })

    fireEvent.click(screen.getByRole('radio', { name: /Prism Adaptive/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ themePlugin: 'prism-optical.adaptive' }), {
      timeout: 500,
    })
  })

  it('shows skipped files and keeps installed plugin metadata visible', async () => {
    setup({
      plugins: [OFFICIAL_PLUGIN],
      skipped: [{ file: 'broken.json', code: 'themes.plugin.invalid' }],
    })
    expect(await screen.findByText(/broken\.json/)).toBeTruthy()
    expect(screen.getByText('Prism Optical')).toBeTruthy()
    expect(screen.getByText('官方')).toBeTruthy()
  })

  it('clears single-mode theme plugin when selecting built-in theme, but preserves adaptive theme', async () => {
    const updates: SettingsPatch[] = []
    let settings: Settings = {
      locale: 'zh-CN',
      providers: [],
      theme: 'system',
      themePlugin: 'prism-optical.obsidian-dark',
    }
    const request = vi.fn(async (method: string, params: unknown) => {
      if (method === 'settings.get') return settings
      if (method === 'settings.update') {
        const patch = params as SettingsPatch
        updates.push(patch)
        const { themePlugin, ...rest } = patch
        settings = { ...settings, ...rest } as Settings
        if (themePlugin !== undefined) {
          const { themePlugin: _, ...without } = settings
          settings = themePlugin === null ? without : { ...without, themePlugin }
        }
        return settings
      }
      if (method === 'themePlugin.list') return { plugins: [OFFICIAL_PLUGIN], skipped: [] }
      if (method === 'settings.shell') return { detected: 'zsh', options: ['auto'] }
      if (method === 'sandbox.status') {
        return {
          platform: 'darwin',
          mechanism: 'seatbelt',
          policy: { profile: 'workspace-write', network: 'none' },
          unavailable: 'deny',
          capability: {
            available: true,
            supported: true,
            mechanism: 'seatbelt',
            networkIsolated: true,
            checks: {},
          },
        }
      }
      return {}
    })
    const store = createSessionStore({
      ready: async () => undefined,
      request: request as MainApi['request'],
      on: () => () => undefined,
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <GeneralSettings />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    // Clicking built-in light clears any active theme plugin
    await screen.findByRole('radio', { name: /Obsidian Dark/ })
    fireEvent.click(screen.getByRole('radio', { name: /^浅色/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ theme: 'light', themePlugin: null }))

    // Switch to adaptive plugin -> clicking built-in dark also switches directly to built-in dark
    fireEvent.click(screen.getByRole('radio', { name: /Prism Adaptive/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ themePlugin: 'prism-optical.adaptive' }))
    fireEvent.click(screen.getByRole('radio', { name: /^深色/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ theme: 'dark', themePlugin: null }))
  })
})
