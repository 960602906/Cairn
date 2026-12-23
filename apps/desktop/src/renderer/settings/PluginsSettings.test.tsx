// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { PluginBundleSummary, PluginCatalogEntry } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { PluginsSettings } from './PluginsSettings.js'

function renderPlugins(api: MainApi) {
  const store = createSessionStore({
    ready: async () => undefined,
    request: api.request,
    on: () => () => undefined,
  })
  return render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <PluginsSettings api={api} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const HASH = 'a'.repeat(64)

const catalogEntry: PluginCatalogEntry = {
  id: 'cairn.starter',
  name: 'Cairn Starter',
  version: '1.0.0',
  description: 'Starter kit',
  repoUrl: 'https://github.com/960602906/cairn-plugins.git',
  ref: 'main',
  subpath: 'plugins/cairn-starter',
}

describe('PluginsSettings (ADR-0072, M16-01)', () => {
  it('renders marketplace and installed sections only; refreshes catalog and manages bundles', async () => {
    let plugins: PluginBundleSummary[] = [
      {
        id: 'acme.kit',
        version: '1.0.0',
        name: 'Acme Kit',
        description: 'Kit desc',
        sourceType: 'git',
        sourceRef: JSON.stringify({
          repoUrl: 'https://github.com/acme/kit.git',
          ref: 'v1',
        }),
        installPath: '/kit',
        contentSha256: HASH,
        trustState: 'untrusted',
        enabledGlobal: true,
        capabilities: {
          skills: [],
          rules: [],
          commands: [],
          agents: [],
          hookCommands: ['pnpm lint'],
          mcpServers: ['docs'],
          hasExecutable: true,
        },
        installedAt: 1,
        updatedAt: 1,
      },
    ]

    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [catalogEntry] } }
      }
      if (method === 'plugins.list') return { safeMode: false, plugins }
      if (method === 'plugins.trust') {
        plugins = plugins.map((p) => ({ ...p, trustState: 'trusted' }))
        return { ok: true, trustState: 'trusted' }
      }
      if (method === 'plugins.revokeTrust') {
        plugins = plugins.map((p) => ({ ...p, trustState: 'untrusted' }))
        return { ok: true, trustState: 'untrusted' }
      }
      if (method === 'plugins.setEnabled') {
        plugins = plugins.map((p) => ({ ...p, enabledGlobal: Boolean(params['enabled']) }))
        return { ok: true }
      }
      if (method === 'plugins.remove') {
        plugins = []
        return { ok: true }
      }
      if (method === 'plugins.installCatalogEntry') return { plugin: plugins[0] }
      return {}
    })

    renderPlugins({ request } as unknown as MainApi)

    await waitFor(() => {
      expect(screen.getByText('插件市场')).toBeTruthy()
      expect(screen.getByText('已安装插件')).toBeTruthy()
      expect(screen.queryByText('插件仓库源')).toBeNull()
      expect(screen.getByText('Cairn Starter')).toBeTruthy()
      expect(screen.getByTestId('plugin-row-acme.kit')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => {
      expect(
        request.mock.calls.filter(([m]) => m === 'plugins.fetchCatalog').length,
      ).toBeGreaterThan(1)
    })

    fireEvent.click(screen.getByRole('button', { name: '展开贡献列表' }))
    await waitFor(() => {
      expect(screen.getByText(/lint/i)).toBeTruthy()
      expect(screen.getByText(/^钩子：/)).toBeTruthy()
      expect(screen.getByText(/^MCP 服务：/)).toBeTruthy()
    })

    fireEvent.change(screen.getByLabelText('搜索目录'), { target: { value: 'starter' } })
    fireEvent.click(screen.getByRole('button', { name: '纯文本' }))
    fireEvent.click(screen.getByRole('button', { name: '全部' }))
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('plugins.installCatalogEntry', {
        entry: catalogEntry,
      })
    })

    fireEvent.click(screen.getByRole('button', { name: '审查并信任' }))
    await waitFor(() => {
      expect(screen.getByText('已信任')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '撤销信任' }))
    await waitFor(() => {
      expect(screen.getByText('含可执行能力 · 待审查')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('switch', { name: '停用' }))
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: '启用' })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '展开贡献列表' }))
    fireEvent.click(screen.getByRole('button', { name: '展开贡献列表' }))
    fireEvent.click(screen.getByRole('button', { name: '卸载' }))
    await waitFor(() => {
      expect(screen.getByText('暂未安装任何插件包。')).toBeTruthy()
    })
  })

  it('shows safeMode banner, handles load/catalog errors, and renders text_only plugins', async () => {
    let failLoad = true
    const request = vi.fn(async (method: string) => {
      if (failLoad) throw new Error('load fail')
      if (method === 'plugins.fetchCatalog') {
        throw new Error('catalog fail')
      }
      if (method === 'plugins.list') {
        return {
          safeMode: true,
          plugins: [
            {
              id: 'acme.text',
              version: '1.0.0',
              name: 'Text Only',
              description: '',
              sourceType: 'git',
              sourceRef: '{}',
              installPath: '/t',
              contentSha256: HASH,
              trustState: 'text_only',
              enabledGlobal: true,
              capabilities: {
                skills: [],
                rules: [],
                commands: [],
                agents: [],
                hookCommands: [],
                mcpServers: [],
                hasExecutable: false,
              },
              installedAt: 1,
              updatedAt: 1,
            },
          ],
        }
      }
      return {}
    })

    const view = renderPlugins({ request } as unknown as MainApi)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })

    failLoad = false
    view.rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider
          store={createSessionStore({
            ready: async () => undefined,
            request: request as MainApi['request'],
            on: () => () => undefined,
          })}
        >
          <PluginsSettings api={{ request } as unknown as MainApi} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('plugin-row-acme.text')).toBeTruthy()
      expect(screen.getByText('当前处于安全模式，所有插件包已全局暂停。')).toBeTruthy()
      expect(screen.queryByText('插件仓库源')).toBeNull()
    })

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })

  it('resolves the active project from the selected session and hides empty capability pills', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [] } }
      }
      if (method === 'plugins.list') {
        return {
          safeMode: false,
          plugins: [
            {
              id: 'acme.min',
              version: '1.0.0',
              name: 'Minimal',
              description: '',
              sourceType: 'git',
              sourceRef: '{}',
              installPath: '/m',
              contentSha256: HASH,
              trustState: 'text_only',
              enabledGlobal: true,
              capabilities: {
                skills: [],
                rules: [],
                commands: [],
                agents: [],
                hookCommands: [],
                mcpServers: [],
                hasExecutable: false,
              },
              installedAt: 1,
              updatedAt: 1,
            },
          ],
        }
      }
      return {}
    })
    const store = createSessionStore({
      ready: async () => undefined,
      request: request as MainApi['request'],
      on: () => () => undefined,
    })
    store.setState({
      activeSessionId: 's-active',
      projects: [{ projectId: 'p-match', name: 'Match', path: '/work/demo', createdAt: 1 }],
      sessions: [
        {
          sessionId: 's-active',
          projectPath: '/work/demo',
          title: 'Active',
          status: 'idle',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <PluginsSettings api={{ request } as unknown as MainApi} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('plugin-row-acme.min')).toBeTruthy()
    })
    expect(screen.queryByText('技能 0')).toBeNull()
  })

  it('renders localized contribution details and project-scoped toggle', async () => {
    const request = vi.fn(async (method: string, _params: Record<string, unknown>) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [] } }
      }
      if (method === 'plugins.list') {
        return {
          safeMode: false,
          plugins: [
            {
              id: 'acme.full',
              version: '2.0.0',
              name: 'Full Kit',
              description: 'All caps',
              sourceType: 'git',
              sourceRef: 'https://github.com/acme/full.git#main',
              installPath: '/full',
              contentSha256: HASH,
              trustState: 'trusted',
              enabledGlobal: true,
              projectEnabled: true,
              capabilities: {
                skills: ['kit:hint'],
                rules: ['style.md'],
                commands: ['kit:plan'],
                agents: ['plugin:acme:lead'],
                hookCommands: [],
                mcpServers: [],
                hasExecutable: false,
              },
              installedAt: 1,
              updatedAt: 1,
            },
          ],
        }
      }
      if (method === 'plugins.setEnabled') return { ok: true }
      return {}
    })
    const store = createSessionStore({
      ready: async () => undefined,
      request: request as MainApi['request'],
      on: () => () => undefined,
    })
    store.setState({
      projects: [{ projectId: 'p-demo', name: 'Demo', path: '/demo', createdAt: 1 }],
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <PluginsSettings api={{ request } as unknown as MainApi} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('plugin-row-acme.full')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '展开贡献列表' }))
    await waitFor(() => {
      expect(screen.getByText(/^技能：kit:hint/)).toBeTruthy()
      expect(screen.getByText(/^规则：/)).toBeTruthy()
      expect(screen.getByText(/^命令：kit:plan/)).toBeTruthy()
      expect(screen.getByText(/^代理：/)).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('switch', { name: '在当前项目启用' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'plugins.setEnabled',
        expect.objectContaining({ enabled: false, projectId: 'p-demo' }),
      )
    })
  })

  it('filters the marketplace by tag text in the search box', async () => {
    const tagged: PluginCatalogEntry = {
      ...catalogEntry,
      id: 'acme.observe',
      name: 'Observe Kit',
      tags: ['observability'],
    }
    const request = vi.fn(async (method: string) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [catalogEntry, tagged] } }
      }
      if (method === 'plugins.list') return { safeMode: false, plugins: [] }
      return {}
    })
    renderPlugins({ request } as unknown as MainApi)
    await waitFor(() => {
      expect(screen.getByText('Cairn Starter')).toBeTruthy()
      expect(screen.getByText('Observe Kit')).toBeTruthy()
    })
    fireEvent.change(screen.getByLabelText('搜索目录'), { target: { value: 'observability' } })
    await waitFor(() => {
      expect(screen.queryByText('Cairn Starter')).toBeNull()
      expect(screen.getByText('Observe Kit')).toBeTruthy()
    })
  })

  it('marks catalog entries as installed when the bundle id matches', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [catalogEntry] } }
      }
      if (method === 'plugins.list') {
        return {
          safeMode: false,
          plugins: [
            {
              id: catalogEntry.id,
              version: '1.0.0',
              name: 'Installed',
              description: '',
              sourceType: 'catalog',
              sourceRef: catalogEntry.id,
              installPath: '/x',
              contentSha256: HASH,
              trustState: 'text_only',
              enabledGlobal: true,
              capabilities: {
                skills: [],
                rules: [],
                commands: [],
                agents: [],
                hookCommands: [],
                mcpServers: [],
                hasExecutable: false,
              },
              installedAt: 1,
              updatedAt: 1,
            },
          ],
        }
      }
      return {}
    })
    renderPlugins({ request } as unknown as MainApi)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '已安装' })).toBeTruthy()
    })
  })

  it('shows marketplace empty state when the search matches nothing', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [catalogEntry] } }
      }
      if (method === 'plugins.list') return { safeMode: false, plugins: [] }
      return {}
    })
    renderPlugins({ request } as unknown as MainApi)
    await waitFor(() => {
      expect(screen.getByText('Cairn Starter')).toBeTruthy()
    })
    fireEvent.change(screen.getByLabelText('搜索目录'), { target: { value: 'no-such-plugin' } })
    await waitFor(() => {
      expect(screen.getByText('没有匹配的目录条目。')).toBeTruthy()
    })
  })

  it('filters executable catalog entries and surfaces install failures', async () => {
    const executableEntry: PluginCatalogEntry = {
      ...catalogEntry,
      id: 'acme.exec',
      name: 'Exec Kit',
      capabilities: {
        skills: [],
        rules: [],
        commands: [],
        agents: [],
        hookCommands: ['lint'],
        mcpServers: [],
        hasExecutable: true,
      },
    }
    const request = vi.fn(async (method: string) => {
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [catalogEntry, executableEntry] } }
      }
      if (method === 'plugins.list') return { safeMode: false, plugins: [] }
      if (method === 'plugins.installCatalogEntry') throw new Error('install fail')
      return {}
    })
    renderPlugins({ request } as unknown as MainApi)
    await waitFor(() => {
      expect(screen.getByText('Exec Kit')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '纯文本' }))
    await waitFor(() => {
      expect(screen.queryByText('Exec Kit')).toBeNull()
      expect(screen.getByText('Cairn Starter')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '含可执行能力' }))
    await waitFor(() => {
      expect(screen.queryByText('Cairn Starter')).toBeNull()
      expect(screen.getByText('Exec Kit')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })

  it('renders without a preload bridge client', async () => {
    Reflect.deleteProperty(window, 'cairn')
    const store = createSessionStore({
      ready: async () => undefined,
      request: vi.fn(),
      on: () => () => undefined,
    })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <PluginsSettings />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('插件市场')).toBeTruthy()
    expect(screen.getByText('暂未安装任何插件包。')).toBeTruthy()
  })

  it('handles a disappearing client and renders subpath git sources', async () => {
    const basePlugin = {
      version: '1.0.0',
      description: '',
      sourceType: 'git' as const,
      installPath: '/p',
      contentSha256: HASH,
      enabledGlobal: true,
      installedAt: 1,
      updatedAt: 1,
      capabilities: {
        skills: [],
        rules: [],
        commands: [],
        agents: [],
        hookCommands: ['lint'],
        mcpServers: [],
        hasExecutable: true,
      },
    }
    const plugins: PluginBundleSummary[] = [
      {
        ...basePlugin,
        id: 'acme.untrusted',
        name: 'Untrusted',
        trustState: 'untrusted',
        sourceRef: JSON.stringify({
          repoUrl: 'https://github.com/acme/mono.git',
          ref: 'v1',
          subpath: 'plugins/kit',
        }),
      },
      {
        ...basePlugin,
        id: 'acme.trusted',
        name: 'Trusted',
        trustState: 'trusted',
        trustedSha256: HASH,
        sourceRef: JSON.stringify({ repoUrl: 'https://github.com/acme/trusted.git', ref: 'main' }),
      },
    ]
    const request = vi.fn(async (method: string, _params: unknown) => {
      if (method === 'plugins.list') return { safeMode: false, plugins }
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [catalogEntry] } }
      }
      return {}
    })
    Object.defineProperty(window, 'cairn', {
      configurable: true,
      writable: true,
      value: {
        ready: async () => ({ ok: true, result: undefined }),
        request: async (method: string, params: unknown) => ({
          ok: true,
          result: await request(method, params),
        }),
        on: () => () => undefined,
      },
    })
    try {
      const store = createSessionStore({
        ready: async () => undefined,
        request: request as unknown as MainApi['request'],
        on: () => () => undefined,
      })
      store.setState({
        activeSessionId: 's-other',
        projects: [{ projectId: 'p-demo', name: 'Demo', path: '/demo', createdAt: 1 }],
        sessions: [
          {
            sessionId: 's-other',
            projectPath: '/somewhere-else',
            title: 'Other',
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
      render(
        <I18nextProvider i18n={createI18n('zh-CN')}>
          <SessionStoreProvider store={store}>
            <PluginsSettings />
          </SessionStoreProvider>
        </I18nextProvider>,
      )
      await waitFor(() => {
        expect(screen.getByTestId('plugin-row-acme.untrusted')).toBeTruthy()
      })
      await waitFor(() => {
        expect(screen.getByText(/plugins\/kit/)).toBeTruthy()
      })
      expect(request).toHaveBeenCalledWith('plugins.list', { projectId: 'p-demo' })

      Reflect.deleteProperty(window, 'cairn')
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      fireEvent.click(screen.getAllByRole('button', { name: '安装' })[0]!)
      fireEvent.click(screen.getAllByRole('switch', { name: '停用' })[0]!)
      fireEvent.click(screen.getByRole('button', { name: '审查并信任' }))
      fireEvent.click(screen.getByRole('button', { name: '撤销信任' }))
      fireEvent.click(screen.getAllByRole('button', { name: '展开贡献列表' })[0]!)
      fireEvent.click(screen.getByRole('switch', { name: '在当前项目启用' }))
      fireEvent.click(screen.getAllByRole('button', { name: '卸载' })[0]!)
      expect(screen.getByTestId('plugin-row-acme.untrusted')).toBeTruthy()
    } finally {
      Reflect.deleteProperty(window, 'cairn')
    }
  })
})
