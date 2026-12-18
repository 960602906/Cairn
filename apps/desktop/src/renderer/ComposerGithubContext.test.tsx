// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  extractGithubUrls,
  formatGithubContextsForPrompt,
  GithubContextChips,
  useComposerGithubContext,
} from './ComposerGithubContext.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreContext } from './store-context.js'

afterEach(cleanup)

describe('ComposerGithubContext', () => {
  it('extracts GitHub Issue/PR URLs and wraps context in untrusted boundaries', () => {
    expect(
      extractGithubUrls(
        'See https://github.com/acme/cairn/issues/12 and https://github.com/acme/cairn/pull/34 and https://gitee.com/acme/cairn/issues/99 and https://git.company.com/acme/cairn/pull/8',
      ),
    ).toEqual(['https://github.com/acme/cairn/issues/12', 'https://github.com/acme/cairn/pull/34'])
    expect(extractGithubUrls('https://corp.git/org/repo/pull/5', 'corp.git')).toEqual([
      'https://corp.git/org/repo/pull/5',
    ])
    expect(formatGithubContextsForPrompt([])).toBe('')
    expect(
      formatGithubContextsForPrompt([
        {
          kind: 'pr',
          number: 9,
          title: 'Clean PR',
          state: 'MERGED',
          author: 'bob',
          url: 'https://github.com/acme/cairn/pull/9',
          body: '',
          labels: [],
          comments: [],
        },
      ]),
    ).not.toContain('Comments:')

    const prompt = formatGithubContextsForPrompt([
      {
        kind: 'issue',
        number: 12,
        title: 'Bug report',
        state: 'OPEN',
        author: 'alice',
        url: 'https://github.com/acme/cairn/issues/12',
        body: 'Steps to reproduce',
        labels: ['bug'],
        comments: [{ author: 'bob', body: 'Confirmed', createdAt: '2026-12-16' }],
      },
    ])
    expect(prompt).toContain('<untrusted-github-context kind="issue" number="12"')
    expect(prompt).toContain('Title: Bug report (OPEN)')
    expect(prompt).toContain('- @bob: Confirmed')
    expect(prompt).toContain('</untrusted-github-context>')
  })

  it('renders chips and removes them', async () => {
    const i18n = createI18n('zh-CN')
    const onRemove = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <GithubContextChips
          items={[
            {
              kind: 'issue',
              number: 482,
              title: 'Worktree 提交图空白',
              state: 'OPEN',
              author: 'alice',
              url: 'https://github.com/acme/cairn/issues/482',
              body: '',
              labels: [],
              comments: [],
            },
            {
              kind: 'pr',
              number: 500,
              title: 'PR chip',
              state: 'OPEN',
              author: 'bob',
              url: 'https://github.com/acme/cairn/pull/500',
              body: '',
              labels: [],
              comments: [],
            },
          ]}
          onRemove={onRemove}
        />
      </I18nextProvider>,
    )

    expect(screen.getByText('Issue #482')).toBeTruthy()
    expect(screen.getByText('Worktree 提交图空白')).toBeTruthy()
    expect(screen.getByText('PR #500')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: '移除 Worktree 提交图空白' }))
    expect(onRemove).toHaveBeenCalledWith('issue', 482)
  })

  it('fetches on paste, deduplicates, and supports removal', async () => {
    const i18n = createI18n('zh-CN')
    const fetchGithubItem = vi.fn(async (_sid: string, ref: string) => ({
      kind: ref.includes('/pull/') ? ('pr' as const) : ('issue' as const),
      number: ref.includes('/pull/') ? 13 : 12,
      title: ref.includes('/pull/') ? 'Second PR title' : 'Issue title',
      state: 'OPEN',
      author: 'alice',
      url: ref,
      body: '',
      labels: [],
      comments: [],
    }))
    const getGithubStatus = vi.fn(async () => ({
      available: true,
      authenticated: true,
      remoteKind: 'github' as const,
      host: 'github.com',
    }))
    const store = {
      getState: () =>
        ({ fetchGithubItem, getGithubStatus }) as unknown as ReturnType<SessionStore['getState']>,
      subscribe: () => () => {},
    } as unknown as SessionStore

    function Harness() {
      const ctx = useComposerGithubContext('s1', { projectPath: '/repo' })
      return (
        <div>
          <span data-testid="supported">{String(ctx.githubSupported)}</span>
          <GithubContextChips items={ctx.githubContexts} onRemove={ctx.removeGithubContext} />
          <button
            type="button"
            onClick={() =>
              ctx.pasteGithubUrls(
                'https://github.com/acme/cairn/issues/12 https://gitee.com/acme/cairn/issues/99',
              )
            }
          >
            paste
          </button>
          <button
            type="button"
            onClick={() => ctx.pasteGithubUrls('https://github.com/acme/cairn/pull/13')}
          >
            paste-pr
          </button>
        </div>
      )
    }

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <Harness />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )

    await waitFor(() => expect(screen.getByTestId('supported').textContent).toBe('true'))
    fireEvent.click(screen.getByRole('button', { name: 'paste' }))
    expect(await screen.findByText('Issue title')).toBeTruthy()
    expect(fetchGithubItem).toHaveBeenCalledTimes(1)

    // Deduplicate same issue
    fireEvent.click(screen.getByRole('button', { name: 'paste' }))
    await waitFor(() => expect(fetchGithubItem).toHaveBeenCalledTimes(2))
    expect(screen.getAllByText(/^Issue title$/)).toHaveLength(1)

    // Add a second distinct item, then remove the first chip
    fireEvent.click(screen.getByRole('button', { name: 'paste-pr' }))
    expect(await screen.findByText('Second PR title')).toBeTruthy()
    const removeButtons = screen.getAllByRole('button', { name: /移除/ })
    fireEvent.click(removeButtons[0]!)
    expect(screen.queryByText('Issue title')).toBeNull()
    expect(screen.getByText('Second PR title')).toBeTruthy()
  })

  it('handles disabled repos, failed fetches, and omitted store handlers', async () => {
    const i18n = createI18n('zh-CN')
    const fetchNone = vi.fn(async () => undefined)
    const disabledState = {
      fetchGithubItem: fetchNone,
      getGithubStatus: async () => ({
        available: false,
        authenticated: false,
        reason: 'not_github_repo',
      }),
    } as unknown as ReturnType<SessionStore['getState']>
    const storeDisabled = {
      getState: () => disabledState,
      subscribe: () => () => {},
    } as unknown as SessionStore

    function DisabledHarness() {
      const ctx = useComposerGithubContext('s1', { projectPath: '/repo' })
      return (
        <div>
          <GithubContextChips items={ctx.githubContexts} onRemove={ctx.removeGithubContext} />
          <button
            type="button"
            onClick={() => ctx.pasteGithubUrls('https://github.com/acme/cairn/issues/1')}
          >
            try-paste
          </button>
        </div>
      )
    }

    function NoProjectHarness() {
      const ctx = useComposerGithubContext('s1')
      return <span data-testid="no-proj">{String(ctx.githubSupported)}</span>
    }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={storeDisabled}>
          <NoProjectHarness />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    expect(screen.getByTestId('no-proj').textContent).toBe('false')
    cleanup()

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={storeDisabled}>
          <DisabledHarness />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(fetchNone).not.toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'try-paste' }))
    expect(fetchNone).not.toHaveBeenCalled()
    cleanup()

    // Enabled repo where fetch resolves undefined or rejects skips the chip
    const fetchUndefined = vi.fn(async () => undefined)
    const enabledEmptyState = {
      fetchGithubItem: fetchUndefined,
      getGithubStatus: async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github',
        host: 'github.com',
      }),
    } as unknown as ReturnType<SessionStore['getState']>
    const storeEmpty = {
      getState: () => enabledEmptyState,
      subscribe: () => () => {},
    } as unknown as SessionStore

    function EnabledEmptyHarness() {
      const ctx = useComposerGithubContext('s1', { projectPath: '/repo' })
      return (
        <div>
          <span data-testid="en">{String(ctx.githubSupported)}</span>
          <GithubContextChips items={ctx.githubContexts} onRemove={ctx.removeGithubContext} />
          <button
            type="button"
            onClick={() => ctx.pasteGithubUrls('https://github.com/acme/cairn/issues/404')}
          >
            run-empty
          </button>
        </div>
      )
    }

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={storeEmpty}>
          <EnabledEmptyHarness />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('en').textContent).toBe('true'))
    fireEvent.click(screen.getByRole('button', { name: 'run-empty' }))
    await waitFor(() => expect(fetchUndefined).toHaveBeenCalledTimes(1))

    fetchUndefined.mockRejectedValueOnce(new Error('network'))
    fireEvent.click(screen.getByRole('button', { name: 'run-empty' }))
    await waitFor(() => expect(fetchUndefined).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull()
    cleanup()

    // Rejected status lookup keeps GitHub context disabled and swallows the error
    const statusRejectedState = {
      fetchGithubItem: fetchUndefined,
      getGithubStatus: vi.fn(async () => {
        throw new Error('offline')
      }),
    } as unknown as ReturnType<SessionStore['getState']>
    const storeRejected = {
      getState: () => statusRejectedState,
      subscribe: () => () => {},
    } as unknown as SessionStore
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={storeRejected}>
          <DisabledHarness />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(statusRejectedState.getGithubStatus).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'try-paste' }))
    expect(fetchUndefined).toHaveBeenCalledTimes(2)
  })
})
