// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { WEB_SEARCH_CREDENTIAL_REFS } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { WebSearchSettings } from './WebSearchSettings.js'

afterEach(cleanup)

type Handler = (params: Record<string, unknown>) => unknown

function setup(
  initial: Record<string, string> = {},
  overrides: Partial<Record<string, Handler>> = {},
) {
  const keys = new Map(Object.entries(initial))
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    const override = overrides[method]
    if (override) return override(params)
    switch (method) {
      case 'credentials.status': {
        const key = keys.get(params['ref'] as string)
        return {
          configured: key !== undefined,
          available: true,
          ...(key !== undefined && key.length >= 8 ? { last4: key.slice(-4) } : {}),
        }
      }
      case 'credentials.set':
        keys.set(params['ref'] as string, params['secret'] as string)
        return {}
      case 'credentials.delete':
        keys.delete(params['ref'] as string)
        return { deleted: true }
      default:
        return {}
    }
  })
  const store = createSessionStore({
    ready: async () => undefined,
    request: request as MainApi['request'],
    on: () => () => undefined,
  })
  const view = render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <WebSearchSettings />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { request, keys, ...view }
}

const braveInput = () => screen.getByLabelText('Brave Search API Key')
const tavilyInput = () => screen.getByLabelText('Tavily API Key')
const braveSave = () => screen.getByRole('button', { name: '保存 Brave Search API Key' })
const tavilySave = () => screen.getByRole('button', { name: '保存 Tavily API Key' })
const clearButtons = () => screen.queryAllByRole('button', { name: /^清除 / })

describe('WebSearchSettings（M13-01）', () => {
  it('shows both providers as unchecked, then saves a Brave key and refreshes status', async () => {
    const { request } = setup()
    expect(screen.getAllByText('正在检查…')).toHaveLength(2)
    await waitFor(() => expect(screen.getAllByText('未配置')).toHaveLength(2))
    expect(braveSave().hasAttribute('disabled')).toBe(true)
    expect(tavilySave().hasAttribute('disabled')).toBe(true)
    expect(clearButtons()).toHaveLength(0)

    fireEvent.change(braveInput(), { target: { value: '  brave-secret-abcd  ' } })
    expect(braveSave().hasAttribute('disabled')).toBe(false)
    fireEvent.click(braveSave())

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('credentials.set', {
        ref: WEB_SEARCH_CREDENTIAL_REFS.brave,
        secret: 'brave-secret-abcd',
      }),
    )
    expect(await screen.findByText('已保存')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('已配置（末 4 位 abcd）')).toBeTruthy())
    expect(clearButtons()).toHaveLength(1)
    expect((braveInput() as HTMLInputElement).value).toBe('')
    expect(screen.getByText('未配置')).toBeTruthy()
  })

  it('shows a configured key and clears it', async () => {
    const { request } = setup({ [WEB_SEARCH_CREDENTIAL_REFS.tavily]: 'tavily-key-9876' })
    await waitFor(() => expect(screen.getByText('已配置（末 4 位 9876）')).toBeTruthy())
    expect(screen.getByText('未配置')).toBeTruthy()

    fireEvent.click(clearButtons()[0]!)
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('credentials.delete', {
        ref: WEB_SEARCH_CREDENTIAL_REFS.tavily,
      }),
    )
    expect(await screen.findByText('已清除')).toBeTruthy()
    await waitFor(() => expect(screen.getAllByText('未配置')).toHaveLength(2))
  })

  it('marks a short configured key without showing last characters', async () => {
    setup({ [WEB_SEARCH_CREDENTIAL_REFS.brave]: 'short' })
    await waitFor(() => expect(screen.getByText('已配置')).toBeTruthy())
  })

  it('reports status, save and clear failures', async () => {
    const statusFailure = setup(
      {},
      {
        'credentials.status': () => {
          throw new Error('boom')
        },
      },
    )
    await waitFor(() => expect(screen.getAllByText('无法读取配置状态')).toHaveLength(2))
    statusFailure.unmount()

    const saveFailure = setup(
      {},
      {
        'credentials.set': () => {
          throw new Error('denied')
        },
      },
    )
    await waitFor(() => expect(screen.getAllByText('未配置')).toHaveLength(2))
    fireEvent.change(braveInput(), { target: { value: 'secret' } })
    fireEvent.click(braveSave())
    expect(await screen.findByText('保存失败')).toBeTruthy()
    expect(saveFailure.keys.size).toBe(0)
    saveFailure.unmount()

    setup(
      { [WEB_SEARCH_CREDENTIAL_REFS.brave]: 'brave-secret-abcd' },
      {
        'credentials.delete': () => {
          throw new Error('denied')
        },
      },
    )
    await waitFor(() => expect(screen.getByText('已配置（末 4 位 abcd）')).toBeTruthy())
    fireEvent.click(clearButtons()[0]!)
    expect(await screen.findByText('清除失败')).toBeTruthy()
  })

  it('saves the Tavily key to the shared credential ref', async () => {
    const { request } = setup()
    await waitFor(() => expect(screen.getAllByText('未配置')).toHaveLength(2))
    fireEvent.change(tavilyInput(), { target: { value: 'tavily-secret-1234' } })
    fireEvent.click(tavilySave())
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('credentials.set', {
        ref: WEB_SEARCH_CREDENTIAL_REFS.tavily,
        secret: 'tavily-secret-1234',
      }),
    )
    expect(await screen.findByText('已保存')).toBeTruthy()
  })

  it('shows a status failure when refreshing after saving fails', async () => {
    let calls = 0
    setup(
      {},
      {
        'credentials.status': () => {
          calls += 1
          if (calls > 2) throw new Error('boom')
          return { configured: false, available: true }
        },
      },
    )
    await waitFor(() => expect(screen.getAllByText('未配置')).toHaveLength(2))
    fireEvent.change(braveInput(), { target: { value: 'new-secret-1234' } })
    fireEvent.click(braveSave())
    expect(await screen.findByText('已保存')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('无法读取配置状态')).toBeTruthy())
    expect(screen.getByText('未配置')).toBeTruthy()
  })

  it('ignores a pending status result after unmount', async () => {
    let resolveStatus: ((value: unknown) => void) | undefined
    const view = setup(
      {},
      {
        'credentials.status': () =>
          new Promise((resolve) => {
            resolveStatus = resolve
          }),
      },
    )
    view.unmount()
    resolveStatus?.({ configured: false, available: true })
    await Promise.resolve()
  })
})
