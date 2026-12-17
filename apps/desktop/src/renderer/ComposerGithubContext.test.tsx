// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  extractGithubUrls,
  formatGithubContextsForPrompt,
  GithubContextButton,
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

  it('renders chips and fetches Issue/PR refs via GithubContextButton', async () => {
    const i18n = createI18n('zh-CN')
    const onRemove = vi.fn()
    const onAttach = vi
      .fn()
      .mockResolvedValueOnce('无法拉取该 Issue / PR：#999')
      .mockResolvedValueOnce(undefined)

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
        <GithubContextButton onAttach={onAttach} />
      </I18nextProvider>,
    )

    expect(screen.getByText('Issue #482')).toBeTruthy()
    expect(screen.getByText('Worktree 提交图空白')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '移除 Worktree 提交图空白' }))
    expect(onRemove).toHaveBeenCalledWith('issue', 482)

    await userEvent.click(screen.getByRole('button', { name: '拉取 Issue / PR' }))
    const input = screen.getByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')
    await userEvent.type(input, '#999{Enter}')
    expect(await screen.findByText('无法拉取该 Issue / PR：#999')).toBeTruthy()

    await userEvent.clear(input)
    await userEvent.type(input, '#482{Enter}')
    expect(onAttach).toHaveBeenLastCalledWith('#482')

    // Re-open and close with Escape
    await userEvent.click(screen.getByRole('button', { name: '拉取 Issue / PR' }))
    const input2 = screen.getByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')
    await userEvent.type(input2, '{Escape}')
    expect(screen.queryByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')).toBeNull()
  })

  it('useComposerGithubContext fetches on paste/attach, deduplicates, and ignores non-GitHub repos', async () => {
    const i18n = createI18n('zh-CN')
    const fetchGithubItem = vi.fn(async (_sid: string, ref: string) => ({
      kind: 'issue' as const,
      number: 12,
      title: `Issue ${ref}`,
      state: 'OPEN',
      author: 'alice',
      url: 'https://github.com/acme/cairn/issues/12',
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
          <button type="button" onClick={() => void ctx.attachGithubRef('#12')}>
            attach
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
    expect(await screen.findByText('Issue https://github.com/acme/cairn/issues/12')).toBeTruthy()
    expect(fetchGithubItem).toHaveBeenCalledTimes(1)

    // Deduplicate same issue, add a second distinct item, and remove one
    fireEvent.click(screen.getByRole('button', { name: 'attach' }))
    await waitFor(() => expect(fetchGithubItem).toHaveBeenCalledTimes(2))
    expect(screen.getAllByText(/^Issue https:/)).toHaveLength(1)

    fetchGithubItem.mockResolvedValueOnce({
      kind: 'pr' as const,
      number: 13,
      title: 'Second PR title',
      state: 'OPEN',
      author: 'bob',
      url: 'https://github.com/acme/cairn/pull/13',
      body: '',
      labels: [],
      comments: [],
    } as never)
    fireEvent.click(screen.getByRole('button', { name: 'attach' }))
    expect(await screen.findByText('Second PR title')).toBeTruthy()

    // Remove first chip while keeping second
    const removeButtons = screen.getAllByRole('button', { name: /移除/ })
    fireEvent.click(removeButtons[0]!)
    expect(screen.queryByText(/^Issue https:/)).toBeNull()
    expect(screen.getByText('Second PR title')).toBeTruthy()
  })

  it('handles disabled repos, empty input, and pending loading state', async () => {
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
          <button type="button" onClick={() => void ctx.attachGithubRef('#1')}>
            try-attach
          </button>
          <button
            type="button"
            onClick={() => ctx.pasteGithubUrls('https://github.com/acme/cairn/issues/1')}
          >
            try-paste
          </button>
        </div>
      )
    }

    cleanup()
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
    await userEvent.click(screen.getByRole('button', { name: 'try-attach' }))
    await userEvent.click(screen.getByRole('button', { name: 'try-paste' }))
    expect(fetchNone).not.toHaveBeenCalled()

    // Empty submit in GithubContextButton is ignored & disabled button cannot open
    cleanup()
    const onAttachUnused = vi.fn(async () => undefined)
    render(
      <I18nextProvider i18n={i18n}>
        <GithubContextButton disabled onAttach={onAttachUnused} />
      </I18nextProvider>,
    )
    expect(
      (screen.getByRole('button', { name: '拉取 Issue / PR' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    cleanup()

    render(
      <I18nextProvider i18n={i18n}>
        <GithubContextButton onAttach={onAttachUnused} />
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: '拉取 Issue / PR' }))
    const emptyInput = screen.getByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')
    await userEvent.type(emptyInput, '   {Enter}')
    expect(onAttachUnused).not.toHaveBeenCalled()
    // Toggle closed by clicking button again
    await userEvent.click(screen.getAllByRole('button', { name: '拉取 Issue / PR' })[0]!)
    expect(screen.queryByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')).toBeNull()

    // Non-Enter/Escape key and pending loading state in GithubContextButton
    cleanup()
    let resolvePending!: (v: string | undefined) => void
    const pendingAttach = vi.fn(
      () =>
        new Promise<string | undefined>((r) => {
          resolvePending = r
        }),
    )
    render(
      <I18nextProvider i18n={i18n}>
        <GithubContextButton onAttach={pendingAttach} />
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: '拉取 Issue / PR' }))
    const pendingInput = screen.getByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')
    await userEvent.type(pendingInput, '#77')
    await userEvent.click(screen.getAllByRole('button', { name: '拉取 Issue / PR' })[1]!)
    expect(screen.getByText('拉取中…')).toBeTruthy()
    await userEvent.type(pendingInput, '{Enter}')
    expect(pendingAttach).toHaveBeenCalledTimes(1)
    resolvePending(undefined)
    await waitFor(() =>
      expect(screen.queryByLabelText('输入 #编号 或粘贴 GitHub Issue/PR 链接')).toBeNull(),
    )

    // Enabled repo where fetchGithubItem returns undefined returns error message & skips paste chip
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
          <button
            type="button"
            onClick={() => {
              void ctx.attachGithubRef('#404')
              ctx.pasteGithubUrls('https://github.com/acme/cairn/issues/404')
            }}
          >
            run-empty
          </button>
        </div>
      )
    }

    cleanup()
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={storeEmpty}>
          <EnabledEmptyHarness />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('en').textContent).toBe('true'))
    await userEvent.click(screen.getByRole('button', { name: 'run-empty' }))
    await waitFor(() => expect(fetchUndefined).toHaveBeenCalledTimes(2))
  })
})
