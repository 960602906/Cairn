// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { PluginCatalogMarket, type PluginCatalogMarketLabels } from './PluginCatalogMarket.js'

const labels: PluginCatalogMarketLabels = {
  loading: 'Loading',
  empty: 'Empty',
  failed: 'Failed: {{reason}}',
  failedBoth: 'Both sources down',
  fallbackGithub: 'GitHub fallback',
  fallbackGitee: 'Gitee fallback',
  retry: 'Retry',
  previewFailed: 'Preview failed',
  groupOfficial: 'Official',
  groupThirdParty: 'Third-party',
  thirdPartyHint: 'Hint',
  officialCatalog: 'Catalog',
  installFromFile: 'From file',
  searchPlaceholder: 'Search',
}

describe('PluginCatalogMarket', () => {
  it('shows both-failed banner and pins a catalog source from the footer', async () => {
    const user = userEvent.setup()
    const loadCatalog = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'x', params: { bothFailed: true } } })
      .mockResolvedValueOnce({
        ok: true,
        result: {
          source: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
          origin: 'gitee',
          pinned: true,
          plugins: [{ id: 'a', name: 'A', source: 'official' as const }],
        },
      })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={(item, { onAction }) => (
            <button type="button" onClick={onAction}>
              {item.id}
            </button>
          )}
        />
      </I18nextProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText('Both sources down')).toBeTruthy()

    await user.click(screen.getByRole('radio', { name: 'Gitee' }))
    expect(loadCatalog).toHaveBeenLastCalledWith('gitee')
    expect(await screen.findByText('a')).toBeTruthy()
  })

  it('shows a fallback note after a successful load from the secondary mirror', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
        origin: 'gitee',
        pinned: false,
        fallbackFrom: 'github',
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText('GitHub fallback')).toBeTruthy()
  })

  it('shows a single-source failure message', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'providers.catalog.unreachable', params: { status: 503 } },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={{ ...labels, failed: 'Failed: {{reason}}' }}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Both sources down')).toBeNull()
  })

  it('filters visible rows from the search query', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: [
          { id: 'alpha', name: 'Alpha', source: 'official' as const },
          { id: 'beta', name: 'Beta', source: 'third-party' as const },
        ],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          loadCatalog={loadCatalog}
          filterItems={(items, query) =>
            items.filter((item) => item.id.toLowerCase().includes(query.toLowerCase()))
          }
          onItemAction={async () => undefined}
          renderRow={(item) => <span>{item.id}</span>}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText('alpha')).toBeTruthy()
    expect(screen.getByText('beta')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'alp' },
    })
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.queryByText('beta')).toBeNull()
  })

  it('shows the Gitee fallback note when GitHub was unreachable', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        fallbackFrom: 'gitee',
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText('Gitee fallback')).toBeTruthy()
  })

  it('applies a custom dialog class name when provided', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          dialogClassName="custom-market-dialog"
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect((await screen.findByRole('dialog')).className).toContain('custom-market-dialog')
  })

  it('shows the default install-from-file placeholder when no footer actions are provided', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    const placeholder = await screen.findByRole('button', { name: 'From file' })
    expect(placeholder.hasAttribute('disabled')).toBe(true)
  })

  it('renders optional top alerts above the plugin list', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={labels}
          topAlert={<p>Catalog hint</p>}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText('Catalog hint')).toBeTruthy()
  })

  it('uses a custom open-repo label on the catalog footer link', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={{ ...labels, openRepo: 'Open repo' }}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByRole('link', { name: 'Open repo' })).toBeTruthy()
  })

  it('renders a custom footer and the empty list note', async () => {
    const loadCatalog = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        source: 'https://github.com/960602906/cairn-provider-plugins',
        origin: 'github',
        pinned: false,
        plugins: [],
      },
    })

    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <PluginCatalogMarket
          trigger={<button type="button">Open</button>}
          title="Market"
          description="Desc"
          labels={{
            loading: labels.loading,
            empty: labels.empty,
            failed: labels.failed,
            failedBoth: labels.failedBoth,
            fallbackGithub: labels.fallbackGithub,
            fallbackGitee: labels.fallbackGitee,
            retry: labels.retry,
            previewFailed: labels.previewFailed,
            groupOfficial: labels.groupOfficial,
            groupThirdParty: labels.groupThirdParty,
            thirdPartyHint: labels.thirdPartyHint,
            officialCatalog: labels.officialCatalog,
            installFromFile: labels.installFromFile,
          }}
          showSearch={false}
          footerStart={<button type="button">Custom footer</button>}
          loadCatalog={loadCatalog}
          filterItems={(items) => [...items]}
          onItemAction={async () => undefined}
          renderRow={() => null}
        />
      </I18nextProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('Empty')
    })
    expect(screen.getByRole('button', { name: 'Custom footer' })).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  }, 15_000)
})
