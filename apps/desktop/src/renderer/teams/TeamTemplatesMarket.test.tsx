// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { RpcError, type TeamPluginInfo } from '@cairn/protocol'
import { SessionStoreContext } from '../store-context.js'
import { createSessionStore } from '../session-store.js'
import type { MainApi } from '../api.js'
import {
  TeamCatalogErrorBanner,
  TeamInstallFromFileButton,
  TeamMarketButton,
  TeamOriginBadge,
  TeamPluginPreviewDialog,
} from './TeamTemplatesMarket.js'

const i18n = createI18n('zh-CN')
afterEach(cleanup)

const plugin: TeamPluginInfo = {
  id: 'team-review-loop',
  name: 'team-review-loop',
  displayName: { 'en-US': 'Code review pair' },
  origin: 'official',
  team: {
    name: { 'en-US': 'Code review pair' },
    description: { 'en-US': 'Pair' },
    coordinator: 'builtin.coder',
    members: ['agent-explorer', 'agent-reviewer'],
    pattern: 'review-loop',
    reviewLoop: { maker: 'agent-explorer', checker: 'agent-reviewer', maxRounds: 2 },
  },
  bundledAgentIds: ['agent-explorer', 'agent-reviewer'],
}

function renderMarket(
  api: MainApi,
  options?: { readonly installed?: readonly TeamPluginInfo[]; readonly onInstalled?: () => void },
) {
  const store = createSessionStore(api)
  if (options?.installed) {
    store.setState({ teamPlugins: { plugins: [...options.installed], skipped: [] } })
  }
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreContext.Provider value={store}>
        <TeamMarketButton onInstalled={options?.onInstalled ?? (() => undefined)} />
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
  return store
}

describe('TeamTemplatesMarket', () => {
  it('renders origin badges', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <TeamOriginBadge source="official" />
      </I18nextProvider>,
    )
    expect(screen.getByText('官方')).toBeDefined()
    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <TeamOriginBadge source="user" />
      </I18nextProvider>,
    )
    expect(screen.queryByText('官方')).toBeNull()
    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <TeamOriginBadge source="local" />
      </I18nextProvider>,
    )
    expect(screen.getByText('本地文件')).toBeDefined()
    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <TeamOriginBadge source="third-party" />
      </I18nextProvider>,
    )
    expect(screen.getByText('第三方')).toBeDefined()
  })

  it('shows catalog error banner and retries', () => {
    const onRetry = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <TeamCatalogErrorBanner error={{ code: 'teams.catalog.unreachable' }} onRetry={onRetry} />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('labels file-sourced preview dialogs', () => {
    const store = createSessionStore({
      request: async () => ({ agents: [] }),
      on: () => () => {},
    } as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamPluginPreviewDialog
            preview={{
              plugin,
              agents: { toImport: [], existing: [] },
              replaces: false,
              origin: 'file',
              install: async () => ({ ok: true as const }),
            }}
            onClose={() => undefined}
            onFailed={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    expect(screen.getByText(/来自本地插件文件/)).toBeDefined()
  })

  it('renders preview dialog icon and bundled-agent list', () => {
    const store = createSessionStore({
      request: async () => ({ agents: [] }),
      on: () => () => {},
    } as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamPluginPreviewDialog
            preview={{
              plugin: { ...plugin, icon: 'https://example.com/team.png' },
              agents: {
                toImport: [{ id: 'agent-explorer', name: { 'en-US': 'Explorer' } }],
                existing: [],
              },
              replaces: true,
              origin: 'catalog',
              install: async () => ({ ok: true as const }),
            }}
            onClose={() => undefined}
            onFailed={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    expect(document.querySelector('img[src="https://example.com/team.png"]')).toBeTruthy()
    expect(screen.getByText('Explorer')).toBeDefined()
  })

  it('surfaces preview install failures in the team preview dialog', async () => {
    const onFailed = vi.fn()
    const store = createSessionStore({
      request: async () => ({ agents: [] }),
      on: () => () => {},
    } as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamPluginPreviewDialog
            preview={{
              plugin,
              agents: { toImport: [], existing: [] },
              replaces: true,
              origin: 'catalog',
              install: async () => ({ ok: false, error: { code: 'teams.plugin.invalid' } }),
            }}
            onClose={() => undefined}
            onFailed={onFailed}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(onFailed).toHaveBeenCalled())
  })

  it('confirms team preview install', async () => {
    const install = vi.fn(async () => ({ ok: true as const }))
    const store = createSessionStore({
      request: async () => ({ agents: [] }),
      on: () => () => {},
    } as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamPluginPreviewDialog
            preview={{
              plugin,
              agents: { toImport: [], existing: [] },
              replaces: false,
              origin: 'catalog',
              install,
            }}
            onClose={() => undefined}
            onFailed={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(install).toHaveBeenCalled())
  })

  it('shows a quiet fallback note when the catalog loaded from Gitee', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
            origin: 'gitee',
            fallbackFrom: 'github',
            pinned: false,
            plugins: [],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    expect(await screen.findByText('GitHub 暂不可达，已从 Gitee 加载。')).toBeTruthy()
  })

  it('shows catalog failure and retries from the market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') throw { code: 'teams.catalog.unreachable' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    store.setState({ teamPlugins: { plugins: [], skipped: [] } })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(api.request).toHaveBeenCalledTimes(2)
  })

  it('opens team catalog preview from the market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string, _params?: unknown) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
              },
            ],
          }
        }
        if (method === 'teamCatalog.preview') {
          return {
            replaces: false,
            sha256: 'hash-team',
            plugin: {
              id: 'team-review-loop',
              name: 'team-review-loop',
              displayName: { 'en-US': 'Code review pair' },
              origin: 'official',
              team: plugin.team,
              bundledAgentIds: plugin.bundledAgentIds,
            },
            agents: { toImport: [], existing: [] },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Code review pair')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Code review pair' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('teamCatalog.preview', { id: 'team-review-loop' }),
    )
  })

  it('surfaces team file install failures', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamPlugin.pick') return { path: '/tmp/team-review-loop.json' }
        if (method === 'teamPlugin.install') throw { code: 'teams.plugin.invalid' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onFailed = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamInstallFromFileButton onPreview={() => undefined} onFailed={onFailed} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(onFailed).toHaveBeenCalled())
  })

  it('returns a failed outcome when file install confirmation fails', async () => {
    let confirmInstall: (() => Promise<{ ok: boolean }>) | undefined
    const api = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'teamPlugin.pick') return { path: '/tmp/team-review-loop.json' }
        if (method === 'teamPlugin.install') {
          if ((params as { confirm?: boolean }).confirm) {
            throw new RpcError('teams.plugin.invalid')
          }
          return {
            installed: false,
            replaces: false,
            plugin,
            agents: { toImport: [], existing: [] },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamInstallFromFileButton
            onPreview={(preview) => {
              confirmInstall = preview.install
            }}
            onFailed={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(confirmInstall).toBeDefined())
    expect((await confirmInstall!()).ok).toBe(false)

    confirmInstall = undefined
    cleanup()
    const apiOk = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'teamPlugin.pick') return { path: '/tmp/team-review-loop.json' }
        if (method === 'teamPlugin.install') {
          if ((params as { confirm?: boolean }).confirm) {
            return {
              installed: true,
              replaces: false,
              plugin,
              agents: { toImport: [], existing: [] },
            }
          }
          return {
            installed: false,
            replaces: false,
            plugin,
            agents: { toImport: [], existing: [] },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const storeOk = createSessionStore(apiOk as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={storeOk}>
          <TeamInstallFromFileButton
            onPreview={(preview) => {
              confirmInstall = preview.install
            }}
            onFailed={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(confirmInstall).toBeDefined())
    expect((await confirmInstall!()).ok).toBe(true)
  })

  it('installs from a picked team plugin file', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamPlugin.pick') return { path: '/tmp/team-review-loop.json' }
        if (method === 'teamPlugin.install') {
          return {
            installed: false,
            replaces: false,
            plugin,
            agents: { toImport: [], existing: [] },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onPreview = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamInstallFromFileButton onPreview={onPreview} onFailed={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(onPreview).toHaveBeenCalled())
  })

  it('surfaces preview install failures', async () => {
    const onFailed = vi.fn()
    const store = createSessionStore({
      request: async () => ({ agents: [] }),
      on: () => () => {},
    } as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamPluginPreviewDialog
            preview={{
              plugin,
              agents: { toImport: [], existing: [] },
              replaces: true,
              origin: 'catalog',
              install: async () => ({ ok: false, error: { code: 'teams.plugin.invalid' } }),
            }}
            onClose={() => undefined}
            onFailed={onFailed}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(onFailed).toHaveBeenCalled())
  })

  it('shows update badges and third-party groups in the market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
                version: '2.0.0',
              },
              {
                id: 'team-custom',
                name: { 'en-US': 'Custom team' },
                source: 'third-party',
                version: '1.0.0',
                description: 'Third-party team',
              },
            ],
          }
        }
        if (method === 'teamCatalog.preview') {
          const { id } = params as { id: string }
          return {
            replaces: id === 'team-review-loop',
            sha256: `hash-${id}`,
            plugin: {
              ...plugin,
              id,
              origin: id === 'team-review-loop' ? 'official' : 'third-party',
            },
            agents: { toImport: [], existing: [] },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, {
      installed: [{ ...plugin, version: '1.0.0' }],
    })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('第三方模板')).toBeDefined())
    expect(screen.getByText('可更新')).toBeDefined()
    expect(screen.getByText('Third-party team')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '安装 Code review pair' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('teamCatalog.preview', { id: 'team-review-loop' }),
    )
  })

  it('reports catalog preview failures inside the market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
              },
            ],
          }
        }
        if (method === 'teamCatalog.preview') throw { code: 'teams.catalog.not_found' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Code review pair')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Code review pair' }))
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0))
  })

  it('surfaces catalog install failures from the preview flow', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
              },
            ],
          }
        }
        if (method === 'teamCatalog.preview') {
          return {
            replaces: false,
            sha256: 'b'.repeat(64),
            plugin,
            agents: { toImport: [], existing: [] },
          }
        }
        if (method === 'teamCatalog.install') throw new RpcError('teams.catalog.changed')
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onInstalled = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={onInstalled} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Code review pair')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Code review pair' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '安装' })).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('teamCatalog.install', {
        id: 'team-review-loop',
        sha256: 'b'.repeat(64),
      }),
    )
    expect(onInstalled).not.toHaveBeenCalled()
  })

  it('calls onInstalled after a successful catalog install', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
              },
            ],
          }
        }
        if (method === 'teamCatalog.preview') {
          return {
            replaces: true,
            sha256: 'hash-team',
            plugin: { ...plugin, author: 'Cairn', homepage: 'https://example.com' },
            agents: {
              toImport: [{ id: 'agent-new', name: { 'en-US': 'New agent' } }],
              existing: ['agent-explorer'],
            },
          }
        }
        if (method === 'teamCatalog.install') {
          return { installed: true, replaces: true, plugin, agents: { toImport: [], existing: [] } }
        }
        if (method === 'team.list') return { teams: [] }
        if (method === 'agent.list') return { agents: [] }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={onInstalled} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Code review pair')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Code review pair' }))
    await waitFor(() => expect(screen.getByText('New agent')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(onInstalled).toHaveBeenCalled())
  })

  it('shows installed state when a team plugin is already on this device', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, {
      installed: [{ ...plugin, version: '1.0.0' }],
    })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getAllByText('已安装').length).toBeGreaterThan(0))
    const rowButton = screen.getByRole('button', { name: '安装 Code review pair' })
    expect(rowButton.textContent).toContain('已安装')
    expect((rowButton as HTMLButtonElement).disabled).toBe(true)
  })

  it('filters team catalog by description and id', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                description: 'unique-team-desc',
                source: 'official',
              },
              {
                id: 'team-other',
                name: { 'en-US': 'Other team' },
                description: 'other',
                source: 'third-party',
              },
            ],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi)
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Code review pair')).toBeDefined())
    expect(screen.queryByText('已安装')).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索团队名称或描述'), {
      target: { value: 'unique-team-desc' },
    })
    expect(screen.getByText('Code review pair')).toBeDefined()
    expect(screen.queryByText('Other team')).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索团队名称或描述'), {
      target: { value: 'team-other' },
    })
    expect(screen.getByText('Other team')).toBeDefined()
  })

  it('shows third-party hints and catalog row icons', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
                icon: 'https://example.com/team.png',
                version: '2.0.0',
              },
              {
                id: 'team-other',
                name: { 'en-US': 'Other team' },
                source: 'third-party',
              },
            ],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, {
      installed: [{ ...plugin, version: '1.0.0' }],
    })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('第三方模板')).toBeDefined())
    expect(screen.getByText(/由各自作者维护/)).toBeDefined()
    expect(document.querySelector('img[src="https://example.com/team.png"]')).toBeTruthy()
    expect(screen.getByText('可更新')).toBeDefined()
  })

  it('loads team catalog in market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
              },
            ],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamMarketButton onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Code review pair')).toBeDefined())
    fireEvent.change(screen.getByLabelText('搜索团队名称或描述'), {
      target: { value: 'missing-name' },
    })
    expect(screen.getByText('目录中还没有团队模板。')).toBeDefined()
  })

  it('uninstalls an installed catalog team from the market row', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair', 'zh-CN': '代码审查对' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        if (method === 'teamPlugin.remove') return {}
        if (method === 'team.list') return { teams: [] }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, { installed: [plugin], onInstalled })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getAllByText('已安装').length).toBeGreaterThan(0))
    fireEvent.click(screen.getByRole('button', { name: '卸载 代码审查对' }))
    fireEvent.click(await screen.findByRole('button', { name: '卸载插件' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('teamPlugin.remove', { id: 'team-review-loop' }),
    )
    expect(onInstalled).toHaveBeenCalled()
  })

  it('does not offer uninstall for user teams in the market', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'user.team',
                name: { 'en-US': 'Mine' },
                source: 'third-party',
              },
            ],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi)
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Mine')).toBeDefined())
    expect(screen.queryByRole('button', { name: /卸载/ })).toBeNull()
  })
  it('does not repeat a local team already listed in the catalog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, { installed: [{ ...plugin, origin: 'local' }] })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getAllByText('已安装').length).toBeGreaterThan(0))
    expect(screen.queryByText('本地安装')).toBeNull()
  })

  it('keeps the team when uninstall fails', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'team-review-loop',
                name: { 'en-US': 'Code review pair' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        if (method === 'teamPlugin.remove') throw new RpcError('teams.plugin.invalid')
        if (method === 'team.list') return { teams: [] }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, { installed: [plugin], onInstalled })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getAllByText('已安装').length).toBeGreaterThan(0))
    fireEvent.click(screen.getByRole('button', { name: '卸载 Code review pair' }))
    fireEvent.click(await screen.findByRole('button', { name: '卸载插件' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('teamPlugin.remove', { id: 'team-review-loop' }),
    )
    expect(onInstalled).not.toHaveBeenCalled()
  })
  it('renders no catalog error banner without an error', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <TeamCatalogErrorBanner error={undefined} onRetry={() => undefined} />
      </I18nextProvider>,
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does nothing when the file picker is cancelled', async () => {
    const api = {
      request: vi.fn(async (method: string) =>
        method === 'teamPlugin.pick' ? { path: undefined } : {},
      ),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onPreview = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <TeamInstallFromFileButton onPreview={onPreview} onFailed={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(api.request).toHaveBeenCalledWith('teamPlugin.pick', {}))
    expect(onPreview).not.toHaveBeenCalled()
  })
  it('lists file-installed teams outside the catalog with uninstall', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'teamCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [],
          }
        }
        if (method === 'teamPlugin.remove') return {}
        if (method === 'team.list') return { teams: [] }
        return {}
      }),
      on: () => () => {},
    }
    renderMarket(api as unknown as MainApi, {
      installed: [
        {
          ...plugin,
          id: 'team-local-only',
          name: 'team-local-only',
          displayName: { 'zh-CN': '仅本地模板' },
          origin: 'local',
        },
      ],
      onInstalled,
    })
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('仅本地模板')).toBeDefined())
    expect(screen.getByText('本地安装')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '卸载 仅本地模板' }))
    fireEvent.click(await screen.findByRole('button', { name: '卸载插件' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('teamPlugin.remove', { id: 'team-local-only' }),
    )
    expect(onInstalled).toHaveBeenCalled()
  })
})
