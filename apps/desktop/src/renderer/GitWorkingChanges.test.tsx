// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { GitWorkingFile, GitWorkingStatusResult } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { GitPanel } from './GitPanel.js'
import { GitWorkingChanges } from './GitWorkingChanges.js'
import {
  buildCompactWorkingTree,
  filterWorkingFiles,
  gitStatusDisplayLetter,
  gitStatusToneClass,
  partitionWorkingFiles,
} from './git-working-model.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { SessionStoreProvider } from './store-context.js'
import { refreshGitWorkingStatus } from './use-git-working-status.js'

const i18n = createI18n('zh-CN')

const sampleFiles: GitWorkingFile[] = [
  {
    path: 'apps/desktop/src/renderer/App.tsx',
    kind: 'modify',
    code: 'M',
    staged: true,
    unstaged: true,
    untracked: false,
    added: 8,
    removed: 2,
  },
  {
    path: 'apps/desktop/src/main/index.ts',
    oldPath: 'apps/desktop/src/main/entry.ts',
    kind: 'modify',
    code: 'R',
    staged: true,
    unstaged: false,
    untracked: false,
    added: 3,
    removed: 1,
  },
  {
    path: 'README.md',
    kind: 'delete',
    code: 'D',
    staged: false,
    unstaged: true,
    untracked: false,
    added: 0,
    removed: 10,
  },
  {
    path: 'notes/todo list.md',
    kind: 'create',
    code: '?',
    staged: false,
    unstaged: false,
    untracked: true,
    added: 4,
    removed: 0,
  },
]

const dirtyStatus: GitWorkingStatusResult = {
  isRepo: true,
  currentBranch: 'main',
  working: { staged: 2, unstaged: 2, untracked: 1, total: 4 },
  files: sampleFiles,
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('git-working-model', () => {
  it('maps status letters, tones, sections, filtering, and compact folder trees', () => {
    expect(gitStatusDisplayLetter('?')).toBe('U')
    expect(gitStatusDisplayLetter('U')).toBe('!')
    expect(gitStatusDisplayLetter('M')).toBe('M')
    expect(gitStatusToneClass('A')).toBe('text-ok')
    expect(gitStatusToneClass('C')).toBe('text-ok')
    expect(gitStatusToneClass('?')).toBe('text-ok')
    expect(gitStatusToneClass('D')).toBe('text-danger')
    expect(gitStatusToneClass('U')).toBe('text-danger')
    expect(gitStatusToneClass('R')).toBe('text-accent')
    expect(gitStatusToneClass('M')).toBe('text-warn')

    expect(filterWorkingFiles(sampleFiles, 'entry.ts').map((f) => f.path)).toEqual([
      'apps/desktop/src/main/index.ts',
    ])

    const sections = partitionWorkingFiles(sampleFiles)
    expect(sections.staged.map((f) => f.path)).toEqual([
      'apps/desktop/src/main/index.ts',
      'apps/desktop/src/renderer/App.tsx',
    ])
    expect(sections.changes.map((f) => f.path)).toEqual([
      'apps/desktop/src/renderer/App.tsx',
      'notes/todo list.md',
      'README.md',
    ])

    const tree = buildCompactWorkingTree(sampleFiles)
    expect(tree[0]).toMatchObject({
      kind: 'dir',
      label: 'apps/desktop/src',
      path: 'apps/desktop/src',
    })
  })
})

describe('GitWorkingChanges & GitPanel', () => {
  it('renders empty, loading, non-repo, list/tree toggle, filtering, @insert, and file opening', async () => {
    const onOpenFile = vi.fn()
    const onRefresh = vi.fn()
    const onToggleExpand = vi.fn()
    const request = vi.fn(async (_method: string, _params: unknown) => ({}))
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string, params: unknown) => ({
        ok: true,
        result: await request(method, params),
      }),
      on: () => () => undefined,
    }

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <GitWorkingChanges
          projectId={undefined}
          status={undefined}
          loading={false}
          onRefresh={onRefresh}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('当前会话未关联工作空间。')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <GitWorkingChanges projectId="p1" status={undefined} loading onRefresh={onRefresh} />
      </I18nextProvider>,
    )
    expect(screen.getByText('正在检查工作区改动…')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <GitWorkingChanges
          projectId="p1"
          status={{
            isRepo: false,
            working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
            files: [],
          }}
          loading={false}
          onRefresh={onRefresh}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('当前工作空间不是 Git 仓库。')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <GitWorkingChanges
          projectId="p1"
          status={{
            isRepo: true,
            currentBranch: 'main',
            working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
            files: [],
          }}
          loading={false}
          onRefresh={onRefresh}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('工作区干净，没有未提交的改动。')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <GitWorkingChanges
          projectId="p1"
          status={dirtyStatus}
          loading={false}
          onRefresh={onRefresh}
          onOpenFile={onOpenFile}
          onToggleExpand={onToggleExpand}
        />
      </I18nextProvider>,
    )

    expect(screen.getByText('已暂存的更改')).toBeTruthy()
    expect(screen.getByText('更改')).toBeTruthy()

    // 折叠再展开分组标题
    await userEvent.click(screen.getByRole('button', { name: /已暂存的更改/ }))
    await userEvent.click(screen.getByRole('button', { name: /已暂存的更改/ }))

    // 单击文件名打开 FileViewer Diff 标签
    await userEvent.click(screen.getByText('index.ts'))
    expect(onOpenFile).toHaveBeenCalledWith('apps/desktop/src/main/index.ts')

    // 悬停引用到对话（带空格路径自动加引号、普通路径不加引号）与在系统文件管理器显示
    const inserted: string[] = []
    const onInsert = (event: Event) => inserted.push((event as CustomEvent<string>).detail)
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)
    const insertButtons = screen.getAllByRole('button', { name: '引用文件到对话' })
    await userEvent.click(insertButtons[0]!)
    await userEvent.click(insertButtons[insertButtons.length - 2]!)
    window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
    expect(inserted).toEqual(['@apps/desktop/src/main/index.ts ', '@"notes/todo list.md" '])

    const revealButtons = screen.getAllByRole('button', { name: '在资源管理器显示' })
    await userEvent.click(revealButtons[0]!)
    expect(request).toHaveBeenCalledWith('fs.reveal', {
      projectId: 'p1',
      path: 'apps/desktop/src/main/index.ts',
    })

    // 切换到紧凑目录树并展开/折叠目录，再切回列表
    await userEvent.click(screen.getByRole('button', { name: '按目录树查看' }))
    expect(screen.getAllByText('apps/desktop/src').length).toBeGreaterThan(0)
    await userEvent.click(screen.getAllByText('apps/desktop/src')[0]!)
    await userEvent.click(screen.getAllByText('apps/desktop/src')[0]!)
    await userEvent.click(screen.getByRole('button', { name: '按列表查看' }))

    // 搜索无结果提示
    await userEvent.type(screen.getByPlaceholderText('过滤变更文件…'), 'nonexistent-xyz')
    expect(screen.getByText('没有匹配的变更文件。')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '刷新工作区状态' }))
    expect(onRefresh).toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '拉宽面板' }))
    expect(onToggleExpand).toHaveBeenCalled()

    rerender(
      <I18nextProvider i18n={i18n}>
        <GitWorkingChanges
          projectId="p1"
          status={dirtyStatus}
          loading={false}
          onRefresh={onRefresh}
          panelExpanded
          onToggleExpand={onToggleExpand}
        />
      </I18nextProvider>,
    )
    expect(screen.getByRole('button', { name: '还原宽度' })).toBeTruthy()
  })

  it('defaults GitPanel to Changes when dirty, switches to Commits, and refreshes on window focus', async () => {
    let calls = 0
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => {
        if (method === 'project.gitWorkingStatus') {
          calls += 1
          return { ok: true, result: dirtyStatus }
        }
        if (method === 'project.gitLog') {
          return {
            ok: true,
            result: {
              isRepo: true,
              currentBranch: 'main',
              branches: ['main'],
              working: dirtyStatus.working,
              commits: [],
              hasMore: false,
            },
          }
        }
        return { ok: true, result: {} }
      },
      on: () => () => undefined,
    }

    const store = createStore<Record<string, unknown>>(() => ({
      changes: {},
      settings: {},
    }))
    const view = {
      ...createSessionView('s1'),
      info: {
        projectId: 'p1',
        projectPath: '/work/demo',
        workspacePath: '/work/demo',
        title: 'Demo',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitPanel
            sessionId="s1"
            view={view}
            status="running"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    expect(await screen.findByText('已暂存的更改')).toBeTruthy()
    expect(screen.getByRole('radio', { name: '改动 · 4' })).toBeTruthy()

    // 点击面板内刷新按钮 + 并发去重
    await userEvent.click(screen.getByRole('button', { name: '刷新工作区状态' }))
    void Promise.all([refreshGitWorkingStatus('p1'), refreshGitWorkingStatus('p1')])
    await expect(refreshGitWorkingStatus(undefined)).resolves.toBeUndefined()

    // 轮次状态从 running 变为 idle 时触发自动刷新
    const beforeIdleCalls = calls
    rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitPanel
            sessionId="s1"
            view={view}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(calls).toBeGreaterThan(beforeIdleCalls))

    // 切到提交图，点击顶部「工作区未提交改动」跳回改动视图
    await userEvent.click(screen.getByRole('radio', { name: '提交图' }))
    expect(await screen.findByText('工作区未提交改动')).toBeTruthy()
    await userEvent.click(screen.getByText('工作区未提交改动'))
    expect(await screen.findByText('已暂存的更改')).toBeTruthy()

    // 窗口重新获焦时静默刷新工作区状态
    const beforeFocusCalls = calls
    fireEvent.focus(window)
    await waitFor(() => expect(calls).toBeGreaterThan(beforeFocusCalls))
  })

  it('defaults GitPanel to Commits when working tree is clean and tolerates rejected status RPC', async () => {
    let failFirst = true
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => {
        if (method === 'project.gitWorkingStatus') {
          if (failFirst) {
            failFirst = false
            return { ok: false, error: { code: 'git_log.failed' } }
          }
          return {
            ok: true,
            result: {
              isRepo: true,
              currentBranch: 'main',
              working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
              files: [],
            },
          }
        }
        if (method === 'project.gitLog') {
          return {
            ok: true,
            result: {
              isRepo: true,
              currentBranch: 'main',
              branches: ['main'],
              working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
              commits: [],
              hasMore: false,
            },
          }
        }
        return { ok: true, result: {} }
      },
      on: () => () => undefined,
    }
    const store = createStore<Record<string, unknown>>(() => ({ changes: {}, settings: {} }))
    const view = {
      ...createSessionView('s1'),
      info: {
        projectId: 'p1',
        projectPath: '/work/demo',
        workspacePath: '/work/demo',
        title: 'Clean',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitPanel
            sessionId="s1"
            view={view}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('没有匹配的提交记录。')).toBeTruthy()
    fireEvent.focus(window)
    await waitFor(() => expect(failFirst).toBe(false))
  })

  it('shows PR tab for GitHub repos and hides it for non-GitHub repos', async () => {
    const i18n = createI18n('zh-CN')
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => {
        if (method === 'project.gitWorkingStatus') {
          return {
            ok: true,
            result: {
              isRepo: true,
              currentBranch: 'feat/x',
              working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
              files: [],
            },
          }
        }
        if (method === 'project.gitLog') {
          return {
            ok: true,
            result: {
              isRepo: true,
              currentBranch: 'feat/x',
              branches: ['feat/x'],
              working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
              commits: [],
              hasMore: false,
            },
          }
        }
        return { ok: true, result: {} }
      },
      on: () => () => undefined,
    }
    let isGithub = true
    const getGithubStatus = vi.fn(async () =>
      isGithub
        ? { available: true, authenticated: true, remoteKind: 'github' }
        : {
            available: false,
            authenticated: false,
            remoteKind: 'gitee',
            reason: 'not_github_repo',
          },
    )
    const store = createStore<Record<string, unknown>>(() => ({
      changes: {},
      settings: {},
      getGithubStatus,
      getCurrentGithubPr: async () => ({ commitsAhead: 0 }),
    }))
    const view = {
      ...createSessionView('s1'),
      info: {
        projectId: 'p1',
        projectPath: '/work/demo',
        workspacePath: '/work/demo',
        title: 'Clean',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitPanel
            sessionId="s1"
            view={view}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    const prTab = await screen.findByRole('radio', { name: 'PR' })
    fireEvent.click(prTab)
    expect(await screen.findByText(/暂无相对/)).toBeTruthy()

    // Switching to a non-GitHub project hides PR tab and resets mode
    isGithub = false
    rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitPanel
            sessionId="s1"
            view={{ ...view, info: { ...view.info, projectId: 'p2' } }}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'PR' })).toBeNull())
  })

  it('hides PR tab when workingStatus.isRepo is false', async () => {
    const i18n = createI18n('zh-CN')
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => {
        if (method === 'project.gitWorkingStatus') {
          return {
            ok: true,
            result: {
              isRepo: false,
              working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
              files: [],
            },
          }
        }
        return { ok: true, result: { isRepo: false, commits: [], hasMore: false } }
      },
      on: () => () => undefined,
    }
    const store = createStore<Record<string, unknown>>(() => ({ changes: {}, settings: {} }))
    const view = {
      ...createSessionView('s1'),
      info: {
        projectId: 'p1',
        projectPath: '/work/demo',
        workspacePath: '/work/demo',
        title: 'NonRepo',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitPanel
            sessionId="s1"
            view={view}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={() => undefined}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'PR' })).toBeNull())
  })
})
