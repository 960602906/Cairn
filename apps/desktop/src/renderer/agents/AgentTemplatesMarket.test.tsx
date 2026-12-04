// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { RpcError, type AgentPluginInfo } from '@cairn/protocol'
import { SessionStoreContext } from '../store-context.js'
import { createSessionStore } from '../session-store.js'
import type { MainApi } from '../api.js'
import {
  AgentCatalogErrorBanner,
  AgentInstallFromFileButton,
  AgentMarketButton,
  AgentOriginBadge,
  AgentPluginPreviewDialog,
} from './AgentTemplatesMarket.js'

const i18n = createI18n('zh-CN')
afterEach(cleanup)

const plugin: AgentPluginInfo = {
  id: 'agent-explorer',
  name: 'agent-explorer',
  displayName: { 'en-US': 'Explorer', 'zh-CN': '代码探索员' },
  origin: 'official',
  version: '1.0.0',
  description: 'Read-only exploration',
}

describe('AgentTemplatesMarket', () => {
  it('renders origin badges', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AgentOriginBadge source="official" />
      </I18nextProvider>,
    )
    expect(screen.getByText('官方')).toBeDefined()
    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <AgentOriginBadge source="local" />
      </I18nextProvider>,
    )
    expect(screen.getByText('本地文件')).toBeDefined()
    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <AgentOriginBadge source="third-party" />
      </I18nextProvider>,
    )
    expect(screen.getByText('第三方')).toBeDefined()
  })

  it('shows catalog error banner and retries', () => {
    const onRetry = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <AgentCatalogErrorBanner
          error={{ code: 'agents.catalog.unreachable', params: { status: 503 } }}
          onRetry={onRetry}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('renders purpose-specific icons in catalog rows and preview', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-planner',
                name: { 'en-US': 'Planner' },
                source: 'official',
                icon: 'list-checks',
              },
            ],
          }
        }
        if (method === 'agentCatalog.preview') {
          return {
            replaces: false,
            sha256: 'hash',
            plugin: { ...plugin, id: 'agent-planner', icon: 'list-checks' },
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
          <AgentMarketButton installedAgents={[]} onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(document.querySelector('.lucide-list-checks')).toBeTruthy())
  })

  it('renders preview dialog icon and replace warning', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AgentPluginPreviewDialog
          preview={{
            plugin: { ...plugin, icon: 'https://example.com/icon.png' },
            replaces: true,
            origin: 'catalog',
            install: async () => ({ ok: true }),
          }}
          onClose={() => undefined}
          onFailed={() => undefined}
        />
      </I18nextProvider>,
    )
    expect(document.querySelector('img[src="https://example.com/icon.png"]')).toBeTruthy()
    expect(screen.getByText(i18n.t('agents:plugin.previewReplaces'))).toBeDefined()
  })

  it('surfaces preview install failures', async () => {
    const onFailed = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <AgentPluginPreviewDialog
          preview={{
            plugin,
            replaces: true,
            origin: 'catalog',
            install: async () => ({ ok: false, error: { code: 'agents.plugin.invalid' } }),
          }}
          onClose={() => undefined}
          onFailed={onFailed}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(onFailed).toHaveBeenCalled())
  })

  it('surfaces file install failures', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') throw { code: 'agents.plugin.invalid' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onFailed = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentInstallFromFileButton onPreview={() => undefined} onFailed={onFailed} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(onFailed).toHaveBeenCalled())
  })

  it('returns ok when file install confirmation succeeds', async () => {
    let confirmInstall: (() => Promise<{ ok: boolean }>) | undefined
    const api = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') {
          if ((params as { confirm?: boolean }).confirm) {
            return { installed: true, replaces: false, plugin }
          }
          return { installed: false, replaces: false, plugin }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentInstallFromFileButton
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
    await expect(confirmInstall!()).resolves.toEqual({ ok: true })
  })

  it('returns a failed outcome when file install confirmation fails', async () => {
    let confirmInstall: (() => Promise<{ ok: boolean }>) | undefined
    const api = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') {
          if ((params as { confirm?: boolean }).confirm) {
            throw new RpcError('agents.plugin.invalid')
          }
          return { installed: false, replaces: false, plugin }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentInstallFromFileButton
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
    const outcome = await confirmInstall!()
    expect(outcome.ok).toBe(false)
  })

  it('installs from a picked file through the file button', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') return { installed: false, replaces: false, plugin }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onPreview = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentInstallFromFileButton onPreview={onPreview} onFailed={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(onPreview).toHaveBeenCalled())
  })

  it('labels file-sourced preview dialogs', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AgentPluginPreviewDialog
          preview={{
            plugin,
            replaces: false,
            origin: 'file',
            install: async () => ({ ok: true as const }),
          }}
          onClose={() => undefined}
          onFailed={() => undefined}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText(/来自本地插件文件/)).toBeDefined()
  })

  it('confirms catalog preview install', async () => {
    const install = vi.fn(async () => ({ ok: true as const }))
    const onClose = vi.fn()
    const onFailed = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <AgentPluginPreviewDialog
          preview={{
            plugin,
            replaces: false,
            origin: 'catalog',
            install,
          }}
          onClose={onClose}
          onFailed={onFailed}
        />
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(install).toHaveBeenCalled())
    expect(onClose).toHaveBeenCalled()
    expect(onFailed).not.toHaveBeenCalled()
  })

  it('shows a quiet fallback note when the catalog loaded from Gitee', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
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
          <AgentMarketButton installedAgents={[]} onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    expect(await screen.findByText('GitHub 暂不可达，已从 Gitee 加载。')).toBeTruthy()
  })

  it('shows catalog failure and retries from the market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') throw { code: 'agents.catalog.unreachable' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton installedAgents={[]} onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(api.request).toHaveBeenCalledTimes(2)
  })

  it('opens catalog preview for a new plugin and for an update', async () => {
    const api = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                source: 'official',
                version: '2.0.0',
              },
              {
                id: 'agent-other',
                name: { 'en-US': 'Other' },
                source: 'third-party',
                version: '1.0.0',
              },
            ],
          }
        }
        if (method === 'agentCatalog.preview') {
          const { id } = params as { id: string }
          return {
            replaces: id === 'agent-explorer',
            sha256: `hash-${id}`,
            plugin: {
              id,
              name: id,
              displayName: { 'en-US': id },
              origin: id === 'agent-explorer' ? 'official' : 'third-party',
              version: '2.0.0',
            },
          }
        }
        if (method === 'agent.pickPlugin') return { path: undefined }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                description: {},
                source: 'official',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('第三方插件')).toBeDefined())
    expect(screen.getByText('Other')).toBeDefined()
    expect(screen.getByText('可更新')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '安装 Explorer' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('agentCatalog.preview', { id: 'agent-explorer' }),
    )
  })

  it('surfaces catalog install failures from the preview flow', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        if (method === 'agentCatalog.preview') {
          return {
            replaces: false,
            sha256: 'b'.repeat(64),
            plugin,
          }
        }
        if (method === 'agentCatalog.install') throw new RpcError('agents.catalog.changed')
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    const onInstalled = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton installedAgents={[]} onInstalled={onInstalled} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Explorer')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Explorer' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '安装' })).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('agentCatalog.install', {
        id: 'agent-explorer',
        sha256: 'b'.repeat(64),
      }),
    )
    expect(onInstalled).not.toHaveBeenCalled()
  })

  it('calls onInstalled after a successful catalog install', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string, _params?: unknown) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        if (method === 'agentCatalog.preview') {
          return {
            replaces: false,
            sha256: 'hash-explorer',
            plugin: {
              ...plugin,
              author: 'Cairn',
              homepage: 'https://example.com',
            },
          }
        }
        if (method === 'agentCatalog.install') {
          return { installed: true, replaces: false, plugin }
        }
        if (method === 'agent.list') return { agents: [] }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton installedAgents={[]} onInstalled={onInstalled} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Explorer')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Explorer' }))
    await waitFor(() => expect(screen.getByText('Cairn')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(onInstalled).toHaveBeenCalled())
    expect(api.request).toHaveBeenCalledWith('agentCatalog.install', {
      id: 'agent-explorer',
      sha256: 'hash-explorer',
    })
  })

  it('shows reinstall when an installed plugin is up to date', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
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
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                description: {},
                source: 'official',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('已安装')).toBeDefined())
    expect(screen.getByRole('button', { name: '安装 Explorer' }).textContent).toContain('重新安装')
  })

  it('renders catalog row icons in the market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                source: 'official',
                icon: 'https://example.com/icon.png',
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
          <AgentMarketButton installedAgents={[]} onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() =>
      expect(document.querySelector('img[src="https://example.com/icon.png"]')).toBeTruthy(),
    )
  })

  it('filters catalog by description and id and ignores imported installs for badges', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                description: 'unique-explorer-desc',
                source: 'official',
              },
              {
                id: 'agent-other',
                name: { 'en-US': 'Other' },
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
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                description: {},
                source: 'imported',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Explorer')).toBeDefined())
    expect(screen.queryByText('已安装')).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索名称或描述'), {
      target: { value: 'unique-explorer-desc' },
    })
    expect(screen.getByText('Explorer')).toBeDefined()
    expect(screen.queryByText('Other')).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索名称或描述'), {
      target: { value: 'agent-other' },
    })
    expect(screen.getByText('Other')).toBeDefined()
  })

  it('shows third-party catalog hints and update actions', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                author: 'Cairn',
                homepage: 'https://example.com',
                description: 'Explorer desc',
                source: 'official',
                version: '2.0.0',
              },
              {
                id: 'agent-other',
                name: { 'en-US': 'Other' },
                source: 'third-party',
                version: '1.0.0',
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
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                description: {},
                source: 'official',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('第三方插件')).toBeDefined())
    expect(screen.getByText(/由各自作者维护/)).toBeDefined()
    expect(screen.getByText('Cairn')).toBeDefined()
    expect(screen.getByText('可更新')).toBeDefined()
  })

  it('surfaces catalog preview failures inside the open market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
                source: 'official',
              },
            ],
          }
        }
        if (method === 'agentCatalog.preview') throw { code: 'agents.catalog.not_found' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton installedAgents={[]} onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Explorer')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '安装 Explorer' }))
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0))
  })

  it('loads catalog in market dialog', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer' },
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
          <AgentMarketButton installedAgents={[]} onInstalled={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Explorer')).toBeDefined())
    fireEvent.change(screen.getByLabelText('搜索名称或描述'), {
      target: { value: 'missing-name' },
    })
    expect(screen.getByText('目录中还没有 Agent 插件。')).toBeDefined()
  })

  it('uninstalls an installed catalog plugin from the market row', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'agent-explorer',
                name: { 'en-US': 'Explorer', 'zh-CN': '代码探索员' },
                source: 'official',
                version: '1.0.0',
              },
            ],
          }
        }
        if (method === 'agentPlugin.remove') return {}
        if (method === 'agent.list') return { agents: [] }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'agent-explorer',
                name: { 'en-US': 'Explorer', 'zh-CN': '代码探索员' },
                description: {},
                source: 'official',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={onInstalled}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('已安装')).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: '卸载 代码探索员' }))
    fireEvent.click(await screen.findByRole('button', { name: '卸载插件' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('agentPlugin.remove', { id: 'agent-explorer' }),
    )
    expect(onInstalled).toHaveBeenCalled()
  })

  it('does not show uninstall for user or imported agents in the market', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [
              {
                id: 'user.custom',
                name: { 'en-US': 'Custom' },
                source: 'third-party',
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
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'user.custom',
                name: { 'en-US': 'Custom' },
                description: {},
                source: 'user',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={() => undefined}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('Custom')).toBeDefined())
    expect(screen.queryByRole('button', { name: /卸载/ })).toBeNull()
  })

  it('lists file-installed plugins outside the catalog with uninstall', async () => {
    const onInstalled = vi.fn()
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentCatalog.list') {
          return {
            source: 'https://github.com/960602906/cairn-provider-plugins',
            origin: 'github',
            pinned: false,
            plugins: [],
          }
        }
        if (method === 'agentPlugin.remove') return {}
        if (method === 'agent.list') return { agents: [] }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentMarketButton
            installedAgents={[
              {
                agentId: 'agent-local-only',
                name: { 'zh-CN': '仅本地 Agent' },
                description: {},
                source: 'local',
                archived: false,
                status: 'published',
                version: 1,
                hasDraft: false,
                modelMode: 'inherit',
                updatedAt: 1,
              },
            ]}
            onInstalled={onInstalled}
          />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '插件市场' }))
    await waitFor(() => expect(screen.getByText('仅本地 Agent')).toBeDefined())
    expect(screen.getByText('本地安装')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '卸载 仅本地 Agent' }))
    fireEvent.click(await screen.findByRole('button', { name: '卸载插件' }))
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith('agentPlugin.remove', { id: 'agent-local-only' }),
    )
    expect(onInstalled).toHaveBeenCalled()
  })
})
