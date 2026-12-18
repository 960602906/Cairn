// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { RpcError } from '@cairn/protocol'
import { GitPrPanel } from './GitPrPanel.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreContext } from './store-context.js'

afterEach(cleanup)

function renderWithStore(overrides: Partial<ReturnType<SessionStore['getState']>>) {
  const i18n = createI18n('zh-CN')
  const state = {
    ...overrides,
  } as ReturnType<SessionStore['getState']>
  const store = {
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as SessionStore

  return render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreContext.Provider value={store}>
        <GitPrPanel sessionId="s1" active />
      </SessionStoreContext.Provider>
    </I18nextProvider>,
  )
}

describe('GitPrPanel', () => {
  it('shows guidance when gh CLI is not authenticated', async () => {
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: false,
        reason: 'not_authenticated' as const,
      })),
    })
    expect(await screen.findByText(/gh auth login/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  })

  it('shows platform-specific message for Gitee and private Git repos, and surfaces private GitHub errors', async () => {
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: false,
        authenticated: false,
        remoteKind: 'gitee' as const,
        host: 'gitee.com',
        reason: 'not_github_repo' as const,
      })),
    })
    expect(await screen.findByText(/Gitee（gitee\.com）/)).toBeTruthy()
    cleanup()

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: false,
        authenticated: false,
        remoteKind: 'git' as const,
        host: 'git.company.com',
        reason: 'not_github_repo' as const,
      })),
    })
    expect(await screen.findByText(/私有或自建 Git 仓库（git\.company\.com）/)).toBeTruthy()
    cleanup()

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
        repo: 'acme/private',
      })),
      getCurrentGithubPr: vi.fn(async () => {
        throw new Error('HTTP 403 SAML SSO')
      }),
    })
    expect(await screen.findByText(/HTTP 403 SAML SSO/)).toBeTruthy()
  })

  it('renders open PR checks and comments and brings context to chat', async () => {
    const insertListener = vi.fn()
    window.addEventListener(COMPOSER_INSERT_EVENT, insertListener)
    try {
      renderWithStore({
        getGithubStatus: vi.fn(async () => ({
          available: true,
          authenticated: true,
          host: 'github.com',
          repo: 'acme/cairn',
          branch: 'feat/lsp',
          defaultBranch: 'main',
        })),
        getCurrentGithubPr: vi.fn(async () => ({
          commitsAhead: 2,
          pr: {
            number: 533,
            title: 'feat(lsp): add LSP',
            state: 'OPEN' as const,
            isDraft: false,
            url: 'https://github.com/acme/cairn/pull/533',
            baseRef: 'main',
            headRef: 'feat/lsp',
            body: 'Details',
            checks: [
              { name: 'typecheck', status: 'pass' as const },
              { name: 'e2e-win', status: 'fail' as const, conclusion: 'FAILURE' },
            ],
            comments: [{ author: 'alice', body: 'Fix win path', createdAt: '2026-12-16' }],
            commentsCount: 1,
          },
        })),
      })

      expect(await screen.findByText(/#533 feat\(lsp\): add LSP/)).toBeTruthy()
      expect(screen.getByText('typecheck')).toBeTruthy()
      expect(screen.getByText('e2e-win')).toBeTruthy()
      expect(screen.getByText('@alice')).toBeTruthy()

      await userEvent.click(screen.getByRole('button', { name: '带入对话处理' }))
      expect(insertListener).toHaveBeenCalledTimes(1)
      const detail = (insertListener.mock.calls[0]![0] as CustomEvent<{ text: string }>).detail
      expect(detail.text).toContain('e2e-win')
      expect(detail.text).toContain('Fix win path')

      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
      await userEvent.click(screen.getByRole('button', { name: '在 GitHub 打开' }))
      expect(openSpy).toHaveBeenCalledWith('https://github.com/acme/cairn/pull/533', '_blank')
      openSpy.mockRestore()
    } finally {
      window.removeEventListener(COMPOSER_INSERT_EVENT, insertListener)
    }
  })

  it('shows gh_not_installed state', async () => {
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: false,
        authenticated: false,
        reason: 'gh_not_installed' as const,
      })),
    })
    expect(await screen.findByText(/未检测到 gh CLI/)).toBeTruthy()
  })

  it('explains detached HEAD worktrees and translates RpcError failures', async () => {
    const getCurrentGithubPr = vi.fn(async () => ({ commitsAhead: 0 }))
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
        repo: 'acme/cairn',
        defaultBranch: 'main',
        reason: 'detached_head' as const,
      })),
      getCurrentGithubPr,
    })
    expect(await screen.findByText(/隔离 worktree（游离 HEAD）/)).toBeTruthy()
    expect(getCurrentGithubPr).not.toHaveBeenCalled()
    cleanup()

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
        repo: 'acme/cairn',
      })),
      getCurrentGithubPr: vi.fn(async () => {
        throw new RpcError('github.command_failed', { message: 'not on any branch' })
      }),
    })
    expect(await screen.findByText(/GitHub 操作失败：not on any branch/)).toBeTruthy()
    cleanup()

    const draftGithubPr = vi
      .fn()
      .mockRejectedValueOnce(new RpcError('github.command_failed', { message: 'draft boom' }))
      .mockRejectedValueOnce('plain failure')
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
      })),
      getCurrentGithubPr: vi.fn(async () => ({ commitsAhead: 0 })),
      draftGithubPr,
    })
    await userEvent.click(await screen.findByRole('button', { name: 'AI 重新生成' }))
    expect(await screen.findByText(/GitHub 操作失败：draft boom/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'AI 重新生成' }))
    expect(await screen.findByText(/plain failure/)).toBeTruthy()
  })

  it('handles createGithubPr error and checkboxes when no commits ahead', async () => {
    const createGithubPr = vi.fn(async () => {
      throw new Error('branch protected')
    })
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
        repo: 'acme/cairn',
        branch: 'feat/x',
        defaultBranch: 'main',
      })),
      getCurrentGithubPr: vi.fn(async () => ({ commitsAhead: 0 })),
      createGithubPr,
    })

    expect(await screen.findByText(/暂无相对/)).toBeTruthy()
    const titleInput = screen.getByLabelText('PR 标题')
    const bodyInput = screen.getByLabelText('PR 说明')
    fireEvent.change(titleInput, { target: { value: 'feat: test error' } })
    fireEvent.change(bodyInput, { target: { value: 'updated body' } })
    const checkboxes = screen.getAllByRole('checkbox')
    fireEvent.click(checkboxes[0]!)
    fireEvent.click(checkboxes[1]!)
    fireEvent.click(screen.getByRole('button', { name: '确认推送并创建 PR' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  })

  it('renders empty checks/comments on CLOSED PR and handles undefined create result', async () => {
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
        host: 'github.com',
        repo: 'acme/cairn',
        branch: 'feat/x',
        defaultBranch: 'main',
      })),
      getCurrentGithubPr: vi.fn(async () => ({
        commitsAhead: 0,
        pr: {
          number: 9,
          title: 'Merged PR',
          state: 'MERGED' as const,
          isDraft: false,
          url: 'https://github.com/acme/cairn/pull/9',
          baseRef: 'main',
          headRef: 'feat/x',
          body: '',
          checks: [],
          comments: [],
          commentsCount: 0,
        },
      })),
    })
    expect(await screen.findByText('暂无 CI 检查项。')).toBeTruthy()
    expect(screen.getByText('暂无评论。')).toBeTruthy()
    expect(screen.getByText('MERGED')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    cleanup()

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
      })),
      getCurrentGithubPr: vi.fn(async () => ({ commitsAhead: 0 })),
      createGithubPr: vi.fn(async () => undefined),
    })
    fireEvent.change(await screen.findByLabelText('PR 标题'), { target: { value: 'T' } })
    fireEvent.click(screen.getByRole('button', { name: '确认推送并创建 PR' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    cleanup()

    // Generic not_github_repo without host/remoteKind, and inactive panel does not fetch
    const inactiveFetch = vi.fn(async () => ({ available: false, authenticated: false }))
    const i18n = createI18n('zh-CN')
    const store = {
      getState: () =>
        ({ getGithubStatus: inactiveFetch }) as unknown as ReturnType<SessionStore['getState']>,
      subscribe: () => () => {},
    } as unknown as SessionStore
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <GitPrPanel sessionId="s1" active={false} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )
    expect(inactiveFetch).not.toHaveBeenCalled()
    cleanup()

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: false,
        authenticated: false,
        reason: 'not_github_repo' as const,
      })),
    })
    expect(await screen.findByText('当前工作区未关联 GitHub 远程仓库。')).toBeTruthy()
    cleanup()

    // Tests formatPrForChat with empty checks/comments, undefined conclusion, and loadError refresh
    const getGithubStatus = vi.fn(async () => ({
      available: true,
      authenticated: true,
      remoteKind: 'github' as const,
    }))
    const getCurrentGithubPr = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        commitsAhead: 0,
        pr: {
          number: 1,
          title: 'Simple PR',
          state: 'OPEN' as const,
          isDraft: false,
          url: 'https://github.com/a/b/pull/1',
          baseRef: 'main',
          headRef: 'feat/s',
          body: '',
          checks: [{ name: 'lint', status: 'fail' as const }],
          comments: [],
          commentsCount: 0,
        },
      })
    renderWithStore({ getGithubStatus, getCurrentGithubPr })
    expect(await screen.findByText(/network/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(await screen.findByText(/#1 Simple PR/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '带入对话处理' }))
    cleanup()

    // Tests handleRegenerate returning undefined
    const draftGithubPr = vi.fn().mockResolvedValue(undefined)
    renderWithStore({
      getGithubStatus,
      getCurrentGithubPr: vi.fn(async () => ({ commitsAhead: 0 })),
      draftGithubPr,
    })
    fireEvent.change(await screen.findByLabelText('PR 标题'), { target: { value: 'Keep' } })
    fireEvent.click(screen.getByRole('button', { name: 'AI 重新生成' }))
    await waitFor(() => expect(draftGithubPr).toHaveBeenCalled())
    expect((screen.getByLabelText('PR 标题') as HTMLInputElement).value).toBe('Keep')
    cleanup()

    // Tests CLOSED + Draft PR state and Gitee without host
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: false,
        authenticated: false,
        remoteKind: 'gitee' as const,
        reason: 'not_github_repo' as const,
      })),
    })
    expect(await screen.findByText(/Gitee（gitee\.com）/)).toBeTruthy()
    cleanup()

    renderWithStore({
      getGithubStatus,
      getCurrentGithubPr: vi.fn(async () => ({
        commitsAhead: 0,
        pr: {
          number: 10,
          title: 'Closed Draft',
          state: 'CLOSED' as const,
          isDraft: true,
          url: 'https://github.com/a/b/pull/10',
          baseRef: 'main',
          headRef: 'feat/c',
          body: '',
          checks: [],
          comments: [],
          commentsCount: 0,
        },
      })),
    })
    expect(await screen.findByText('Draft')).toBeTruthy()
    cleanup()

    // Renders safely when getGithubStatus is omitted from store, and handles omitted draft/create handlers
    renderWithStore({})
    fireEvent.change(screen.getByLabelText('PR 标题'), { target: { value: 'Noop' } })
    fireEvent.click(screen.getByRole('button', { name: 'AI 重新生成' }))
    fireEvent.click(screen.getByRole('button', { name: '确认推送并创建 PR' }))
    expect(screen.getByRole('button', { name: '确认推送并创建 PR' })).toBeTruthy()
    cleanup()

    // Handles undefined status, undefined current PR, and undefined initial draft when commitsAhead > 0
    renderWithStore({ getGithubStatus: vi.fn(async () => undefined) })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '确认推送并创建 PR' })).toBeTruthy(),
    )
    cleanup()

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
      })),
      getCurrentGithubPr: vi.fn(async () => undefined),
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '确认推送并创建 PR' })).toBeTruthy(),
    )
    cleanup()

    const draftUndef = vi.fn(async () => undefined)
    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        remoteKind: 'github' as const,
      })),
      getCurrentGithubPr: vi.fn(async () => ({ commitsAhead: 2 })),
      draftGithubPr: draftUndef,
    })
    await waitFor(() => expect(draftUndef).toHaveBeenCalled())
  })

  it('auto-generates AI PR draft, regenerates, and creates PR on confirmation', async () => {
    const draftGithubPr = vi
      .fn()
      .mockResolvedValueOnce({
        title: 'AI Title 1',
        body: 'AI Body 1',
        baseRef: 'main',
        generatedBy: 'ai' as const,
      })
      .mockResolvedValueOnce({
        title: 'AI Title 2',
        body: 'AI Body 2',
        baseRef: 'main',
        generatedBy: 'ai' as const,
      })
    const createGithubPr = vi.fn(async () => ({
      number: 536,
      url: 'https://github.com/acme/cairn/pull/536',
    }))
    const getCurrentGithubPr = vi
      .fn()
      .mockResolvedValueOnce({ commitsAhead: 3 })
      .mockResolvedValueOnce({
        commitsAhead: 0,
        pr: {
          number: 536,
          title: 'AI Title 2',
          state: 'OPEN' as const,
          isDraft: false,
          url: 'https://github.com/acme/cairn/pull/536',
          baseRef: 'main',
          headRef: 'feat/pr',
          body: 'AI Body 2',
          checks: [],
          comments: [],
          commentsCount: 0,
        },
      })

    renderWithStore({
      getGithubStatus: vi.fn(async () => ({
        available: true,
        authenticated: true,
        host: 'github.com',
        repo: 'acme/cairn',
        branch: 'feat/pr',
        defaultBranch: 'main',
      })),
      getCurrentGithubPr,
      draftGithubPr,
      createGithubPr,
    })

    expect(await screen.findByDisplayValue('AI Title 1')).toBeTruthy()
    expect(screen.getByText('AI 已自动生成')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'AI 重新生成' }))
    expect(await screen.findByDisplayValue('AI Title 2')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '确认推送并创建 PR' }))
    await waitFor(() =>
      expect(createGithubPr).toHaveBeenCalledWith({
        sessionId: 's1',
        title: 'AI Title 2',
        body: 'AI Body 2',
        baseRef: 'main',
        pushBranch: true,
      }),
    )
    expect(await screen.findByText(/#536 AI Title 2/)).toBeTruthy()
  })
})
