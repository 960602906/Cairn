// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { PluginBundleSummary } from '@cairn/protocol'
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

describe('PluginsSettings (ADR-0072, M16-01)', () => {
  it('lists, installs, trusts, toggles, and removes plugin bundles', async () => {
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
      if (method === 'plugins.getCatalogUrl') {
        return {
          catalogUrl: 'https://raw.githubusercontent.com/960602906/cairn-plugins/main/index.json',
        }
      }
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [] } }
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
      if (method === 'plugins.install') return { plugin: plugins[0] }
      return {}
    })

    renderPlugins({ request } as unknown as MainApi)

    await waitFor(() => {
      expect(screen.getByTestId('plugin-row-acme.kit')).toBeTruthy()
      expect(screen.getByText('含可执行能力 · 待审查')).toBeTruthy()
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

    fireEvent.click(screen.getByRole('button', { name: '卸载' }))
    await waitFor(() => {
      expect(screen.getByText('暂未安装任何插件包。')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '从 Git 仓库安装' }))
    fireEvent.change(screen.getByLabelText('仓库 URL'), {
      target: { value: 'https://github.com/acme/kit.git' },
    })
    fireEvent.change(screen.getByLabelText('标签或 commit SHA'), { target: { value: 'main' } })
    fireEvent.click(screen.getByRole('button', { name: '从 Git 安装' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('plugins.install', {
        sourceType: 'git',
        sourceRef: JSON.stringify({ repoUrl: 'https://github.com/acme/kit.git', ref: 'main' }),
      })
    })
  })

  it('shows safeMode banner, handles load/install errors, and renders text_only plugins', async () => {
    let failLoad = true
    const request = vi.fn(async (method: string) => {
      if (failLoad) throw new Error('load fail')
      if (method === 'plugins.getCatalogUrl') {
        return {
          catalogUrl: 'https://raw.githubusercontent.com/960602906/cairn-plugins/main/index.json',
        }
      }
      if (method === 'plugins.fetchCatalog') {
        return { catalog: { schemaVersion: 1, plugins: [] } }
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
      if (method === 'plugins.install') throw new Error('install fail')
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
    })

    fireEvent.click(screen.getByRole('button', { name: '从 Git 仓库安装' }))
    fireEvent.change(screen.getByLabelText('仓库 URL'), {
      target: { value: 'https://github.com/acme/bad.git' },
    })
    fireEvent.change(screen.getByLabelText('标签或 commit SHA'), { target: { value: 'main' } })
    fireEvent.click(screen.getByRole('button', { name: '从 Git 安装' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })
})
