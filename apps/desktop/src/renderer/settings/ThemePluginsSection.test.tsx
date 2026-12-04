// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import {
  RpcError,
  type ProviderCatalogItem,
  type Settings,
  type SettingsPatch,
  type ThemePluginInfo,
} from '@cairn/protocol'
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

const CATALOG_ITEMS: ProviderCatalogItem[] = [
  {
    id: 'prism-optical',
    name: 'Prism Optical',
    author: 'Cairn',
    source: 'official',
    version: '1.1.0',
    description: 'Optical themes',
    homepage: 'https://github.com/960602906/Cairn',
  },
  {
    id: 'community-theme',
    name: 'Community Theme',
    author: 'Alice',
    source: 'third-party',
    version: '0.2.0',
    description: 'Community palette',
  },
]

function setup(options?: {
  plugins?: ThemePluginInfo[]
  skipped?: { file: string; code: string }[]
  catalog?: ProviderCatalogItem[] | Error
  previewPlugin?: ThemePluginInfo
  previewError?: Error
  installError?: Error
  initialThemePlugin?: string
}) {
  let installed = [...(options?.plugins ?? [])]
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
      return { plugins: installed, skipped: options?.skipped ?? [] }
    }
    if (method === 'themePlugin.remove') {
      const { id } = params as { id: string }
      installed = installed.filter((p) => p.id !== id)
      return {}
    }
    if (method === 'themeCatalog.list') {
      if (options?.catalog instanceof Error) throw options.catalog
      return {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: options?.catalog ?? CATALOG_ITEMS,
      }
    }
    if (method === 'themeCatalog.preview') {
      if (options?.previewError) throw options.previewError
      const { id } = params as { id: string }
      const plugin =
        options?.previewPlugin ??
        (id === 'prism-optical'
          ? OFFICIAL_PLUGIN
          : { ...OFFICIAL_PLUGIN, id, name: 'Community Theme', origin: 'third-party' as const })
      return {
        replaces: installed.some((p) => p.id === id),
        sha256: 'a'.repeat(64),
        plugin,
      }
    }
    if (method === 'themeCatalog.install') {
      if (options?.installError) throw options.installError
      const { id } = params as { id: string }
      const plugin =
        id === 'prism-optical'
          ? OFFICIAL_PLUGIN
          : { ...OFFICIAL_PLUGIN, id, name: 'Community Theme', origin: 'third-party' as const }
      installed = [...installed.filter((p) => p.id !== id), plugin]
      return { installed: true, replaces: false, plugin }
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
  const view = render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>
        <ThemeSync />
        <ThemePluginsSection />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { view, store, request, updates }
}

describe('ThemePluginsSection', () => {
  it('browses official theme marketplace, previews, installs, activates, resets, and removes', async () => {
    const { updates } = setup()

    // Open marketplace dialog
    fireEvent.click(await screen.findByRole('button', { name: '主题市场' }))
    expect(await screen.findByText('Prism Optical')).toBeTruthy()
    expect(screen.getByText('Community Theme')).toBeTruthy()

    // Preview and install Prism Optical
    const inspectButtons = screen.getAllByRole('button', { name: /^安装 / })
    fireEvent.click(inspectButtons[0]!)
    expect(await screen.findByText('安装主题插件「Prism Optical」')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(screen.queryByText(/安装主题插件/)).toBeNull())
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // Now installed themes appear in the unified radiogroup; activate Obsidian Dark
    const obsidianBtn = await screen.findByRole('radio', { name: /Obsidian Dark/ })
    fireEvent.click(obsidianBtn)
    await waitFor(
      () => expect(updates.at(-1)).toEqual({ themePlugin: 'prism-optical.obsidian-dark' }),
      { timeout: 500 },
    )

    // Click built-in light card to switch back to built-in
    fireEvent.click(screen.getByRole('radio', { name: /^浅色/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ theme: 'light', themePlugin: null }), {
      timeout: 500,
    })

    // Activate adaptive theme, then remove the plugin (auto-resets themePlugin)
    fireEvent.click(screen.getByRole('radio', { name: /Prism Adaptive/ }))
    await waitFor(() => expect(updates.at(-1)).toEqual({ themePlugin: 'prism-optical.adaptive' }), {
      timeout: 500,
    })

    fireEvent.click(screen.getByRole('button', { name: '卸载主题插件 Prism Optical' }))
    fireEvent.click(await screen.findByRole('button', { name: '卸载插件' }, { timeout: 500 }))
    await waitFor(() => expect(screen.queryByText('Prism Optical')).toBeNull(), { timeout: 500 })
    expect(updates.at(-1)).toEqual({ themePlugin: null })
  })

  it('handles catalog fetch failure, retry, empty catalog, preview/install errors, and skipped files', async () => {
    const user = userEvent.setup()
    setup({
      plugins: [OFFICIAL_PLUGIN],
      skipped: [{ file: 'broken.json', code: 'themes.plugin.invalid' }],
      catalog: new RpcError('providers.catalog.unreachable', { bothFailed: true }),
    })

    expect(await screen.findByText(/broken\.json/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '主题市场' }))
    expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '重试' }))
    cleanup()

    // Empty catalog + preview error + install error
    setup({ catalog: [] })
    await user.click(screen.getByRole('button', { name: '主题市场' }))
    expect(await screen.findByText(/暂时还没有主题插件/)).toBeTruthy()
    cleanup()

    setup({
      plugins: [OFFICIAL_PLUGIN],
      catalog: CATALOG_ITEMS,
      previewError: new RpcError('providers.catalog.not_found'),
    })
    await user.click(screen.getByRole('button', { name: '主题市场' }))
    await user.click(await screen.findByRole('button', { name: '安装 Prism Optical' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    cleanup()

    setup({
      plugins: [OFFICIAL_PLUGIN],
      catalog: CATALOG_ITEMS,
      installError: new RpcError('providers.catalog.changed'),
    })
    await user.click(screen.getByRole('button', { name: '主题市场' }))
    await user.click(await screen.findByRole('button', { name: '安装 Prism Optical' }))
    expect(await screen.findByText(/已安装同 ID 的主题插件/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(screen.queryByText('安装主题插件「Prism Optical」')).toBeNull())
    cleanup()

    // Same-version install state, refresh button, and unmatched themePlugin fallback in ThemeSync
    const sameVersionCatalog: ProviderCatalogItem[] = [{ ...CATALOG_ITEMS[0]!, version: '1.0.0' }]
    setup({
      plugins: [OFFICIAL_PLUGIN],
      catalog: sameVersionCatalog,
      initialThemePlugin: 'prism-optical.missing-theme',
    })
    await user.click(screen.getByRole('button', { name: '主题市场' }))
    const market = await screen.findByRole('dialog')
    const installed = await within(market).findByRole('button', { name: '安装 Prism Optical' })
    expect(installed.textContent).toContain('已安装')
    expect((installed as HTMLButtonElement).disabled).toBe(true)
  }, 20_000)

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

  it('shows homepage-only rows in the theme market list', async () => {
    setup({
      catalog: [
        {
          id: 'row-meta',
          name: 'Row Meta',
          source: 'third-party',
          homepage: 'https://example.com/row',
        },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: '主题市场' }))
    const link = await screen.findByRole('link', { name: 'example.com' })
    expect(link.getAttribute('href')).toBe('https://example.com/row')
  })

  it('shows author-only rows in the theme market list', async () => {
    setup({
      catalog: [
        {
          id: 'row-author',
          name: 'Row Author',
          source: 'third-party',
          author: 'Palette Labs',
        },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: '主题市场' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('作者：Palette Labs')).toBeTruthy()
    expect(
      within(dialog)
        .queryAllByRole('link')
        .some((node) => node.getAttribute('href') === 'https://example.com/row'),
    ).toBe(false)
  })

  it('shows homepage-only metadata in the theme preview dialog', async () => {
    setup({
      catalog: [
        {
          id: 'meta',
          name: 'Meta Theme',
          source: 'third-party',
          homepage: 'https://example.com/themes',
        },
      ],
      previewPlugin: {
        ...OFFICIAL_PLUGIN,
        id: 'meta',
        name: 'Meta Theme',
        author: undefined,
        homepage: 'https://example.com/themes',
      },
    })
    fireEvent.click(screen.getByRole('button', { name: '主题市场' }))
    expect(await screen.findByText('Meta Theme')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '安装 Meta Theme' }))
    expect(await screen.findByText('安装主题插件「Meta Theme」')).toBeTruthy()
    const link = await screen.findByRole('link', { name: 'example.com' })
    expect(link.getAttribute('href')).toBe('https://example.com/themes')
    expect(screen.queryByText(/作者：Cairn/)).toBeNull()
  })

  it('shows a quiet fallback note in the theme market when GitHub is unreachable', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'themePlugin.list') return { plugins: [], skipped: [] }
      if (method === 'themeCatalog.list') {
        return {
          source: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
          origin: 'gitee',
          fallbackFrom: 'github',
          pinned: false,
          plugins: [],
        }
      }
      return {}
    })
    const store = createSessionStore({ request, on: () => () => undefined } as unknown as MainApi)
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <ThemePluginsSection />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '主题市场' }))
    expect(await screen.findByText('GitHub 暂不可达，已从 Gitee 加载。')).toBeTruthy()
  })
})
