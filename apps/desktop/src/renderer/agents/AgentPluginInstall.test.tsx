// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { RpcError, type AgentPluginInfo } from '@cairn/protocol'
import { SessionStoreContext } from '../store-context.js'
import { createSessionStore } from '../session-store.js'
import type { MainApi } from '../api.js'
import { AgentInstallFromFile, AgentOriginBadge } from './AgentPluginInstall.js'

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

function storeWith(api: MainApi) {
  return createSessionStore(api)
}

function renderInstall(api: MainApi, onInstalled = () => undefined) {
  const store = storeWith(api)
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreContext.Provider value={store}>
        <AgentInstallFromFile onInstalled={onInstalled} />
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
  return store
}

describe('AgentPluginInstall', () => {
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

  it('previews a picked file and confirms the install', async () => {
    const api = {
      request: vi.fn(async (method: string, params?: unknown) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') {
          if ((params as { confirm?: boolean } | undefined)?.confirm) {
            return { installed: true, replaces: false, plugin }
          }
          return { installed: false, replaces: false, plugin }
        }
        return {}
      }),
      on: () => () => {},
    } as unknown as MainApi
    const onInstalled = vi.fn()
    renderInstall(api, onInstalled)

    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('代码探索员')
    expect(screen.getByText(/来自本地插件文件/)).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '安装' }))
    await waitFor(() => expect(onInstalled).toHaveBeenCalled())
  })

  it('shows a replace warning in the preview', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') {
          return { installed: false, replaces: true, plugin }
        }
        return {}
      }),
      on: () => () => {},
    } as unknown as MainApi
    renderInstall(api)
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    expect(await screen.findByText(i18n.t('agents:plugin.previewReplaces'))).toBeDefined()
  })

  it('surfaces file install failures', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'agentPlugin.pick') return { path: '/tmp/agent-explorer.json' }
        if (method === 'agentPlugin.install') throw new RpcError('agents.plugin.invalid')
        return {}
      }),
      on: () => () => {},
    } as unknown as MainApi
    renderInstall(api)
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('无法安装 Agent 插件')
  })

  it('does nothing when the file dialog is cancelled', async () => {
    const api = {
      request: vi.fn(async (method: string) => (method === 'agentPlugin.pick' ? {} : {})),
      on: () => () => {},
    } as unknown as MainApi
    renderInstall(api)
    fireEvent.click(screen.getByRole('button', { name: '从文件安装…' }))
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
