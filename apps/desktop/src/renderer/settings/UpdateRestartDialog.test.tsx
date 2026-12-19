// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from '../api.js'
import { SessionStoreContext } from '../store-context.js'
import { createSessionStore } from '../session-store.js'
import { UpdateRestartDialog } from './UpdateRestartDialog.js'

const i18n = createI18n('zh-CN')
afterEach(cleanup)

const idle = {
  phase: 'idle' as const,
  currentVersion: '0.1.0',
  channel: 'beta' as const,
  enabled: true,
  autoCheck: true,
  installable: true,
  signatureVerified: false,
  requiresRestart: false,
}

describe('UpdateRestartDialog', () => {
  it('renders with an empty version when status is undefined', () => {
    const store = createSessionStore({
      request: async () => ({}),
      on: () => () => {},
    } as unknown as MainApi)
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    expect(screen.getByText(/重启并安装/)).toBeDefined()
  })

  it('shows busy and unsigned hints when install is blocked', () => {
    const store = createSessionStore({
      request: async () => ({}),
      on: () => () => {},
    } as unknown as MainApi)
    store.setState({
      updateStatus: {
        ...idle,
        phase: 'downloaded',
        availableVersion: '0.2.0',
        signatureVerified: false,
        blockedReason: 'update.busy',
      },
      sessions: [{ sessionId: 's1', status: 'running' } as never],
    })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    expect(screen.getByRole('status')).toBeDefined()
    expect(screen.getByText(/unsigned beta/)).toBeDefined()
    expect(screen.getByRole('button', { name: '重启并安装' })).toHaveProperty('disabled', true)
  })

  it('surfaces install failures', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'update.install') {
          return {
            ...idle,
            phase: 'downloaded' as const,
            error: { code: 'update.failed' },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    store.setState({
      updateStatus: {
        ...idle,
        phase: 'downloaded',
        availableVersion: '0.2.0',
        signatureVerified: true,
      },
      sessions: [],
    })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重启并安装' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined())
  })

  it('ignores repeat confirm clicks while install is pending', async () => {
    let resolveInstall: (value: unknown) => void = () => undefined
    const installPromise = new Promise((resolve) => {
      resolveInstall = resolve
    })
    const api = {
      request: vi.fn(() => installPromise),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    store.setState({
      updateStatus: {
        ...idle,
        phase: 'downloaded',
        availableVersion: '0.2.0',
        signatureVerified: true,
      },
      sessions: [],
    })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={() => undefined} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    const button = screen.getByRole('button', { name: '重启并安装' })
    fireEvent.click(button)
    await waitFor(() => expect(screen.getByText('正在安装…')).toBeDefined())
    fireEvent.click(button)
    expect(api.request).toHaveBeenCalledTimes(1)
    resolveInstall({ ...idle, phase: 'installing' as const })
    await waitFor(() => expect(screen.queryByText('正在安装…')).toBeNull())
  })

  it('leaves the dialog open when install returns no result', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'update.install') throw { code: 'network.down' }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    store.setState({
      updateStatus: {
        ...idle,
        phase: 'downloaded',
        availableVersion: '0.2.0',
        signatureVerified: true,
      },
      sessions: [],
    })
    const onOpenChange = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={onOpenChange} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重启并安装' }))
    await waitFor(() => expect(screen.queryByText('正在安装…')).toBeNull())
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes without surfacing failure while the main process is installing', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'update.install') {
          return {
            ...idle,
            phase: 'installing' as const,
            availableVersion: '0.2.0',
            error: { code: 'update.pending' },
          }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    store.setState({
      updateStatus: {
        ...idle,
        phase: 'downloaded',
        availableVersion: '0.2.0',
        signatureVerified: true,
      },
      sessions: [],
    })
    const onOpenChange = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={onOpenChange} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重启并安装' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes after a successful install', async () => {
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'update.install') {
          return { ...idle, phase: 'installing' as const, availableVersion: '0.2.0' }
        }
        return {}
      }),
      on: () => () => {},
    }
    const store = createSessionStore(api as unknown as MainApi)
    store.setState({
      updateStatus: {
        ...idle,
        phase: 'downloaded',
        availableVersion: '0.2.0',
        signatureVerified: true,
      },
      sessions: [],
    })
    const onOpenChange = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <UpdateRestartDialog open onOpenChange={onOpenChange} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重启并安装' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })
})
