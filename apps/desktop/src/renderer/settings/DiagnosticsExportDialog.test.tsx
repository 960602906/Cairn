// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreContext } from '../store-context.js'
import { DiagnosticsExportDialog } from './DiagnosticsExportDialog.js'

afterEach(cleanup)

function setup(
  exportResult: { cancelled: boolean; path?: string; bytes?: number } | null = {
    cancelled: false,
    path: '/tmp/cairn-diagnostics-0.2.0-2026-12-10.zip',
    bytes: 1234,
  },
) {
  const requests: [string, unknown][] = []
  const request = vi.fn(async (method: string, params: unknown) => {
    requests.push([method, params])
    if (method !== 'app.exportDiagnostics') return {}
    return exportResult ?? undefined
  })
  const store = createSessionStore({
    ready: async () => {},
    request,
    on: () => () => {},
  } as unknown as MainApi)
  const onOpenChange = vi.fn()
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreContext.Provider value={store}>
        <DiagnosticsExportDialog open onOpenChange={onOpenChange} />
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
  return { requests, request, onOpenChange }
}

describe('DiagnosticsExportDialog', () => {
  it('lists the contents and exports with logs by default', async () => {
    const user = userEvent.setup()
    const { requests } = setup()
    expect(screen.getByText(/应用版本、构建提交/)).toBeDefined()
    expect(screen.getByText(/MCP 服务器的名称/)).toBeDefined()
    await user.click(screen.getByRole('button', { name: '导出…' }))
    expect(requests).toContainEqual(['app.exportDiagnostics', { includeLogs: true }])
    expect(await screen.findByText(/已保存/)).toBeDefined()
    expect(screen.getByText(/cairn-diagnostics-0.2.0/)).toBeDefined()
    expect(screen.getByRole('button', { name: '打开所在文件夹' })).toBeDefined()
    expect(screen.getByRole('link', { name: '去 GitHub 提交问题' })).toBeDefined()
  })

  it('can exclude logs', async () => {
    const user = userEvent.setup()
    const { requests } = setup()
    await user.click(screen.getByRole('checkbox', { name: /包含日志/ }))
    await user.click(screen.getByRole('button', { name: '导出…' }))
    expect(requests).toContainEqual(['app.exportDiagnostics', { includeLogs: false }])
  })

  it('shows a failure when the export throws or is unavailable', async () => {
    const user = userEvent.setup()
    setup(null)
    await user.click(screen.getByRole('button', { name: '导出…' }))
    expect(await screen.findByText('导出失败，请稍后再试。')).toBeDefined()
  })

  it('keeps the dialog open when the user cancels the save dialog', async () => {
    const user = userEvent.setup()
    setup({ cancelled: true })
    await user.click(screen.getByRole('button', { name: '导出…' }))
    expect(screen.queryByText(/已保存/)).toBeNull()
    expect(screen.getByRole('button', { name: '导出…' })).toBeDefined()
  })
})
