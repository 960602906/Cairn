// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { AppInfo } from '@cairn/protocol'
import { AboutSettings } from './AboutSettings.js'
import { SessionStoreContext } from '../store-context.js'
import { createSessionStore } from '../session-store.js'
import type { MainApi } from '../api.js'

afterEach(cleanup)

const info: AppInfo = {
  schemaVersion: 1,
  version: '0.1.0',
  channel: 'beta',
  commit: 'abcdef1234567890',
  buildTime: '2026-11-10T08:30:00.000Z',
  electronVersion: '45.2.1',
  nodeVersion: '24.11.0',
  name: 'Cairn',
  appId: 'com.cairn.desktop',
  copyright: 'Copyright © 2026 Cairn contributors',
  packaged: false,
  databaseSchemaVersion: 17,
  git: { source: 'system', version: '2.56.0.windows.4' },
}

function setup(value: AppInfo | (() => Promise<AppInfo>)) {
  const request = vi.fn(async (method: string) => {
    if (method === 'app.info') return typeof value === 'function' ? value() : value
    if (method === 'app.licenses') {
      return { available: true, text: 'MIT — demo', truncated: false }
    }
    return undefined
  })
  const store = createSessionStore({
    request,
    on: () => () => {},
    ready: async () => {},
  } as unknown as MainApi)
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreContext.Provider value={store}>
        <AboutSettings />
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
  return { store, request }
}

describe('AboutSettings', () => {
  it('shows the app version with product highlights and copyright', async () => {
    const { request } = setup(info)
    expect(screen.getByText('正在读取版本…')).toBeDefined()
    await waitFor(() => expect(screen.getByText('版本 0.1.0')).toBeDefined())
    expect(request).toHaveBeenCalledWith('app.info', {})
    expect(screen.getByText(/本地优先的编程桌面 Agent/)).toBeDefined()
    expect(screen.getByText(/PR 自动修复/)).toBeDefined()
    expect(screen.getByText(/Copyright/)).toBeDefined()
    expect(screen.queryByText('构建信息')).toBeNull()
    expect(screen.queryByText('Beta 测试版')).toBeNull()
  })

  it('keeps the version placeholder when the request fails', async () => {
    const { store } = setup(async () => {
      throw new Error('offline')
    })
    await waitFor(() => expect(store.getState().error).toBeDefined())
    expect(screen.getByText('正在读取版本…')).toBeDefined()
    expect(screen.queryByText(/Copyright/)).toBeNull()
  })

  it('opens the third-party notices', async () => {
    setup(info)
    await waitFor(() => expect(screen.getByText('版本 0.1.0')).toBeDefined())
    await userEvent.click(screen.getByRole('button', { name: '查看许可' }))
    expect(await screen.findByText('MIT — demo')).toBeDefined()
  })

  it('skips loading app info when appInfo is already in the store', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'app.licenses') {
        return { available: true, text: 'MIT — demo', truncated: false }
      }
      return undefined
    })
    const store = createSessionStore({
      request,
      on: () => () => {},
      ready: async () => {},
    } as unknown as MainApi)
    store.setState({ appInfo: info })
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreContext.Provider value={store}>
          <AboutSettings />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(screen.getByText('版本 0.1.0')).toBeDefined())
    expect(request).not.toHaveBeenCalledWith('app.info', {})
  })

  it('opens legal dialogs', async () => {
    setup(info)
    await waitFor(() => expect(screen.getByText('版本 0.1.0')).toBeDefined())

    await userEvent.click(screen.getByRole('button', { name: '重新查看' }))
    let dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '欢迎使用 Cairn' })).toBeDefined()
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: '查看隐私说明' }))
    dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '隐私说明' })).toBeDefined()
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: '获取方式' }))
    dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'GPL 源码获取方式' })).toBeDefined()
    expect(within(dialog).getByRole('link', { name: '打开源码页面' }).getAttribute('href')).toBe(
      'https://github.com/git-for-windows/git/releases/tag/v2.56.0.windows.4',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
