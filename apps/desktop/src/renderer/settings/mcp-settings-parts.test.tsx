// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { McpServerSummary } from '@cairn/protocol'
import { McpToolLoadingCard, ServerCard, ToolRow } from './mcp-settings-parts.js'

afterEach(cleanup)

const server: McpServerSummary = {
  serverId: 's1',
  name: 'files',
  kind: 'stdio',
  enabled: true,
  status: 'connected',
  toolCount: 2,
  updatedAt: 1,
}

const renderWithI18n = (node: React.ReactNode) =>
  render(<I18nextProvider i18n={createI18n('en-US')}>{node}</I18nextProvider>)

describe('mcp settings cards', () => {
  it('selects in selection mode and opens otherwise', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const onOpen = vi.fn()
    const onToggle = vi.fn()
    const { rerender } = renderWithI18n(
      <ServerCard
        server={server}
        selectionMode
        selected={false}
        onSelect={onSelect}
        onOpen={onOpen}
        onToggle={onToggle}
      />,
    )
    await user.click(screen.getByRole('checkbox', { name: /files/ }))
    expect(onSelect).toHaveBeenCalledWith(true)

    rerender(
      <I18nextProvider i18n={createI18n('en-US')}>
        <ServerCard server={server} onOpen={onOpen} onToggle={onToggle} />
      </I18nextProvider>,
    )
    await user.click(screen.getByText('files'))
    expect(onOpen).toHaveBeenCalledWith('s1')
    await user.click(screen.getByRole('switch', { name: /files/ }))
    expect(onToggle).toHaveBeenCalledWith(server, false)
  })

  it('renders tool rows and reports category/effect changes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    renderWithI18n(
      <ToolRow
        tool={{
          name: 'search',
          description: 'Search things',
          category: 'read',
          effect: 'ask',
        }}
        onChange={onChange}
      />,
    )
    const [category, effect] = screen.getAllByRole('combobox')
    await user.selectOptions(category!, 'write')
    expect(onChange).toHaveBeenCalledWith({ category: 'write' })
    await user.selectOptions(effect!, 'allow')
    expect(onChange).toHaveBeenCalledWith({ effect: 'allow' })
  })

  it('renders McpToolLoadingCard status and updates mode and threshold (M15-02)', async () => {
    const user = userEvent.setup()
    const onChangeMode = vi.fn()
    const onChangeThreshold = vi.fn()
    const { rerender } = renderWithI18n(
      <McpToolLoadingCard
        totalTools={22}
        mode="auto"
        threshold={15}
        onChangeMode={onChangeMode}
        onChangeThreshold={onChangeThreshold}
      />,
    )
    expect(screen.getByText(/Lazy loading active \(22 tools\)/)).toBeTruthy()
    const thresholdInput = screen.getByRole('spinbutton', {
      name: 'MCP tool lazy-loading threshold',
    })
    await user.clear(thresholdInput)
    await user.type(thresholdInput, '25')
    expect(onChangeThreshold).toHaveBeenCalled()

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'MCP tool loading mode' }),
      'eager',
    )
    expect(onChangeMode).toHaveBeenCalledWith('eager')

    rerender(
      <I18nextProvider i18n={createI18n('en-US')}>
        <McpToolLoadingCard
          totalTools={8}
          mode="eager"
          threshold={15}
          onChangeMode={onChangeMode}
          onChangeThreshold={onChangeThreshold}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText(/Eager loading \(8 tools\)/)).toBeTruthy()
    expect(screen.queryByRole('spinbutton')).toBeNull()
  })

  it('handles selection clicks when no select callback is provided', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ServerCard
        server={server}
        selectionMode
        selected={false}
        onOpen={vi.fn()}
        onToggle={vi.fn()}
      />,
    )
    await user.click(screen.getByText('files'))
    expect(screen.getByRole('checkbox', { name: /files/ })).toBeTruthy()
  })
})
