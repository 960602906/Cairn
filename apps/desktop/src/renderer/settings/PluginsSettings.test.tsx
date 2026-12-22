// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { PluginBundleSummary } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { PluginsSettings } from './PluginsSettings.js'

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
        sourceType: 'local',
        sourceRef: '/kit',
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

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <PluginsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('plugin-row-acme.kit')).toBeTruthy()
      expect(screen.getByText('待审查可执行能力')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '信任并启用可执行能力' }))
    await waitFor(() => {
      expect(screen.getByText('已信任可执行能力')).toBeTruthy()
    })

    // Revoke trust
    fireEvent.click(screen.getByRole('button', { name: '撤销信任' }))
    await waitFor(() => {
      expect(screen.getByText('待审查可执行能力')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '停用' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '启用' })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '卸载插件' }))
    await waitFor(() => {
      expect(screen.getByText('暂未安装任何插件包。')).toBeTruthy()
    })

    fireEvent.change(screen.getByLabelText('本地插件目录路径'), { target: { value: '/new-kit' } })
    fireEvent.submit(screen.getByRole('button', { name: '安装' }).closest('form')!)
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('plugins.install', {
        sourceType: 'local',
        sourceRef: '/new-kit',
      })
    })
  })

  it('shows safeMode banner, handles load/install errors, and renders text_only plugins', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('load fail'))
      .mockResolvedValueOnce({
        safeMode: true,
        plugins: [
          {
            id: 'acme.text',
            version: '1.0.0',
            name: 'Text Only',
            sourceType: 'local',
            sourceRef: '/t',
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
      })
      .mockRejectedValueOnce(new Error('install fail'))

    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <PluginsSettings api={{ request } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })

    // Re-render with new api instance to trigger load() -> safeMode + text_only
    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <PluginsSettings api={{ request: vi.fn((...a) => request(...a)) } as unknown as MainApi} />
      </I18nextProvider>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('plugin-row-acme.text')).toBeTruthy()
    })

    fireEvent.change(screen.getByLabelText('本地插件目录路径'), { target: { value: '/bad' } })
    fireEvent.submit(screen.getByRole('button', { name: '安装' }).closest('form')!)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })
})
