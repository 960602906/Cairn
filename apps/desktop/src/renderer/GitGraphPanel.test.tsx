// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { createSessionView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import {
  RpcError,
  type GitCommitItem,
  type GitLogResult,
  type ProjectSummary,
} from '@cairn/protocol'
import { GitGraphPanel, gitGraphEdgePath } from './GitGraphPanel.js'
import { COMPOSER_INSERT_EVENT } from './layout/shortcuts.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const project: ProjectSummary = {
  projectId: 'p1',
  name: 'Cairn',
  path: '/work/cairn',
  createdAt: 1,
}

const sessionView: SessionView = {
  ...createSessionView('s1'),
  info: {
    projectId: 'p1',
    projectPath: '/work/cairn',
    workspacePath: '/work/cairn',
    title: 'Current session',
    model: undefined,
    thinkingLevel: undefined,
    team: undefined,
    createdAt: 1,
  },
}

const sampleLog: GitLogResult = {
  isRepo: true,
  currentBranch: 'main',
  branches: ['main', 'feat/themes'],
  remoteCommitUrlPrefix: 'https://github.com/960602906/Cairn/commit/',
  working: { staged: 1, unstaged: 2, untracked: 0, total: 3 },
  hasMore: false,
  commits: [
    {
      sha: 'a'.repeat(40),
      shortSha: 'aaaaaaa',
      parents: ['b'.repeat(40)],
      subject: 'feat(themes): add theme marketplace',
      authorName: 'Qin Yang',
      authorEmail: 'qinyang@example.com',
      avatarHash: '0123456789abcdef0123456789abcdef',
      authoredAt: Date.now() - 60_000,
      refs: [
        { name: 'main', kind: 'branch', current: true },
        { name: 'v0.1.11', kind: 'tag' },
      ],
      graph: {
        lane: 0,
        color: 0,
        rails: [{ col: 0, color: 0, top: false, bottom: true }],
        edges: [],
      },
      session: { sessionId: 's-linked', title: 'Theme session' },
    },
  ],
}

const DAY = 86_400_000

function makeCommit(
  input: Partial<GitCommitItem> & { readonly sha: string; readonly subject: string },
): GitCommitItem {
  return {
    shortSha: input.sha.slice(0, 7),
    parents: [],
    authorName: 'Qin Yang',
    authorEmail: 'qinyang@example.com',
    avatarHash: '0123456789abcdef0123456789abcdef',
    authoredAt: Date.now() - 60_000,
    refs: [],
    graph: { lane: 0, color: 0, rails: [], edges: [] },
    ...input,
  }
}

const richLog: GitLogResult = {
  isRepo: true,
  currentBranch: 'main',
  branches: ['main', 'feat/themes'],
  remoteCommitUrlPrefix: 'https://github.com/960602906/Cairn/commit/',
  working: { staged: 1, unstaged: 1, untracked: 0, total: 2 },
  hasMore: true,
  commits: [
    makeCommit({
      sha: 'a'.repeat(40),
      subject: 'Merge branch feat/themes',
      parents: ['b'.repeat(40), 'c'.repeat(40)],
      authoredAt: Date.now() - 2 * 3_600_000,
      refs: [
        { name: 'main', kind: 'branch', current: true },
        { name: 'v0.2.0', kind: 'tag' },
        { name: 'origin/main', kind: 'remote' },
      ],
      graph: {
        lane: 0,
        color: 0,
        rails: [
          { col: 1, color: 1, top: true, bottom: true },
          { col: 2, color: 2, top: true, bottom: false },
        ],
        edges: [
          { fromCol: 0, toCol: 1, direction: 'out', color: 1 },
          { fromCol: 3, toCol: 4, direction: 'out', color: 3 },
        ],
      },
      session: { sessionId: 's-linked', title: 'Theme session' },
    }),
    makeCommit({
      sha: 'b'.repeat(40),
      subject: 'Second commit',
      parents: ['c'.repeat(40)],
      authorName: 'Alice',
      authoredAt: Date.now() - 3 * DAY,
      refs: [{ name: 'feat/themes', kind: 'branch' }],
      session: { sessionId: 's-untitled', title: '' },
    }),
    makeCommit({
      sha: 'c'.repeat(40),
      subject: 'Month old commit',
      authorName: 'Bob',
      authoredAt: Date.now() - 100 * DAY,
    }),
    makeCommit({
      sha: 'd'.repeat(40),
      subject: 'Year old commit',
      authorName: '',
      authorEmail: '',
      avatarHash: 'ff'.repeat(16),
      authoredAt: Date.now() - 400 * DAY,
    }),
    makeCommit({
      sha: 'f'.repeat(40),
      subject: 'Zero timestamp commit',
      authorName: 'Zero',
      avatarHash: 'zz',
      authoredAt: 0,
    }),
    makeCommit({
      sha: 'g'.repeat(40),
      subject: 'Seconds ago commit',
      authoredAt: Date.now() - 5_000,
    }),
  ],
}

const olderCommit = makeCommit({
  sha: 'e'.repeat(40),
  subject: 'Older commit page 2',
  authoredAt: Date.now() - 500 * DAY,
})

const richDetail = (sha: string) => ({
  sha,
  message: 'Merge branch feat/themes\n\nDetailed body',
  authorName: 'Qin Yang',
  authorEmail: 'qinyang@example.com',
  authoredAt: Date.now() - 2 * 3_600_000,
  files: [
    { path: 'src/theme.ts', kind: 'modify', added: 3, removed: 1 },
    { path: 'assets/logo.png', kind: 'create', added: 0, removed: 0, binary: true },
    { path: 'src/bad.ts', kind: 'modify', added: 1, removed: 0 },
    { path: 'src/new.ts', kind: 'modify', added: 1, removed: 1, oldPath: 'src/old.ts' },
  ],
})

function installBridge(handler: (method: string, params: unknown) => unknown) {
  const request = vi.fn(async (method: string, params: unknown) => ({
    ok: true,
    result: await handler(method, params),
  }))
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request,
    on: () => () => undefined,
  }
  return request
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('gitGraphEdgePath', () => {
  it('connects nodes horizontally with 90° rounded arcs instead of S-curves', () => {
    const midY = 15
    // 汇入：从上方垂直下行 → 6px 圆弧 → 水平进入节点中心
    expect(gitGraphEdgePath({ fromCol: 0, toCol: 1, direction: 'in', color: 0 }, midY)).toBe(
      'M 10 0 V 9 A 6 6 0 0 0 16 15 H 24',
    )
    // 分叉：从节点中心水平引出 → 6px 圆弧 → 垂直向下到底
    expect(gitGraphEdgePath({ fromCol: 0, toCol: 1, direction: 'out', color: 0 }, midY)).toBe(
      'M 10 15 H 18 A 6 6 0 0 1 24 21 V 30',
    )
    // 向左的分叉/汇入方向相反，但仍是 90° 圆弧
    expect(gitGraphEdgePath({ fromCol: 1, toCol: 0, direction: 'in', color: 0 }, midY)).toBe(
      'M 24 0 V 9 A 6 6 0 0 1 18 15 H 10',
    )
    expect(gitGraphEdgePath({ fromCol: 1, toCol: 0, direction: 'out', color: 0 }, midY)).toBe(
      'M 24 15 H 16 A 6 6 0 0 0 10 21 V 30',
    )
    // 同列直连没有水平段
    expect(gitGraphEdgePath({ fromCol: 1, toCol: 1, direction: 'in', color: 0 }, midY)).toBe(
      'M 24 0 V 15',
    )
    expect(gitGraphEdgePath({ fromCol: 1, toCol: 1, direction: 'out', color: 0 }, midY)).toBe(
      'M 24 15 V 30',
    )
    for (const direction of ['in', 'out'] as const) {
      const d = gitGraphEdgePath({ fromCol: 0, toCol: 2, direction, color: 0 }, midY)
      expect(d).toContain('A 6 6')
      expect(d).not.toMatch(/[CS][\d\s]/)
    }
  })
})

describe('GitGraphPanel', () => {
  it('adapts to narrow vs wide width, respects local-first avatars, jumps to linked session, inserts commit to chat, and expands file diff', async () => {
    const selectSession = vi.fn(async () => undefined)
    const onToggleExpand = vi.fn()
    const inserted: string[] = []
    const onInsert = (ev: Event) => {
      inserted.push((ev as CustomEvent<{ text: string }>).detail.text)
    }
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)

    const request = installBridge((method) => {
      if (method === 'project.gitLog') return sampleLog
      if (method === 'project.gitCommitDetail') {
        return {
          sha: 'a'.repeat(40),
          message: 'feat(themes): add theme marketplace\n\nDetailed body',
          authorName: 'Qin Yang',
          authorEmail: 'qinyang@example.com',
          authoredAt: Date.now() - 60_000,
          files: [{ path: 'src/theme.ts', kind: 'modify', added: 3, removed: 1 }],
        }
      }
      if (method === 'project.gitFileDiff') {
        return {
          state: 'ready',
          before: 'export const theme = "light"\n',
          after: 'export const theme = "dark"\n',
        }
      }
      return {}
    })

    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [] },
      selectSession,
    }))

    const { rerender, container } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            panelWidth={380}
            panelExpanded={false}
            onToggleExpand={onToggleExpand}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    expect(await screen.findByText('feat(themes): add theme marketplace')).toBeTruthy()
    expect(screen.getByText('工作区未提交改动')).toBeTruthy()
    expect(screen.getByText('v0.1.11')).toBeTruthy()
    // Narrow width (< 480px) hides author column
    expect(screen.queryByText('Qin Yang')).toBeNull()

    // Wide width (>= 480px) shows author column with local initials (no network <img>!)
    rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            panelWidth={560}
            panelExpanded
            onToggleExpand={onToggleExpand}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('Qin Yang')).toBeTruthy()
    expect(screen.getByText('QY')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()

    // Click Cairn session badge -> jumps to linked session
    await userEvent.click(screen.getByRole('button', { name: 'Cairn' }))
    expect(selectSession).toHaveBeenCalledWith('s-linked')

    // Action menu -> Reference commit in chat
    const commitRow = screen.getByText('feat(themes): add theme marketplace').closest('li')!
    await userEvent.click(within(commitRow).getByRole('button', { name: '提交操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '引用提交到对话' }))
    expect(inserted).toEqual(['`aaaaaaa` (feat(themes): add theme marketplace)'])

    // Click commit row -> opens detail view -> click file -> expands DiffCard
    await userEvent.click(screen.getByText('feat(themes): add theme marketplace'))
    expect(await screen.findByText(/Detailed body/)).toBeTruthy()
    await userEvent.click(screen.getByText('src/theme.ts'))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'project.gitFileDiff',
        { projectId: 'p1', sessionId: 's1', sha: 'a'.repeat(40), path: 'src/theme.ts' },
        undefined,
      )
    })

    // Expand toggle button
    await userEvent.click(screen.getByRole('button', { name: '还原宽度' }))
    expect(onToggleExpand).toHaveBeenCalledOnce()

    window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
  })

  it('loads network avatars through the main process only when gitGravatars is enabled', async () => {
    const request = installBridge((method) => {
      if (method === 'project.gitLog') return sampleLog
      if (method === 'gitAvatar.resolve') return { dataUrl: 'data:image/png;base64,AAAA' }
      return {}
    })
    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [], gitGravatars: true },
      selectSession: vi.fn(async () => undefined),
    }))

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            panelWidth={560}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    expect(await screen.findByText('feat(themes): add theme marketplace')).toBeTruthy()
    // 主进程返回 data: 地址（CSP 只允许本地图片），界面不直接请求 gravatar.com
    await waitFor(() => {
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    })
    expect(request).toHaveBeenCalledWith(
      'gitAvatar.resolve',
      { hash: sampleLog.commits[0]!.avatarHash },
      undefined,
    )
  })

  function renderRich(
    options: {
      readonly onToggleExpand?: () => void
      readonly selectSession?: (sessionId: string) => Promise<void>
      readonly active?: boolean
    } = {},
  ) {
    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [] },
      selectSession: options.selectSession ?? vi.fn(async () => undefined),
    }))
    return render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active={options.active ?? true}
            panelWidth={560}
            panelExpanded={false}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
            {...(options.onToggleExpand ? { onToggleExpand: options.onToggleExpand } : {})}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
  }

  it('renders merge rails, relative times, filters, pagination and detail actions', async () => {
    const inserted: string[] = []
    const onInsert = (ev: Event) => {
      inserted.push((ev as CustomEvent<{ text: string }>).detail.text)
    }
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)
    const selectSession = vi.fn(async () => undefined)
    const onToggleExpand = vi.fn()
    const writeText = vi.fn(async () => undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    const request = installBridge((method, params) => {
      if (method === 'project.gitLog') {
        const query = params as { skip?: number; search?: string }
        if ((query.skip ?? 0) > 0) return { ...richLog, commits: [olderCommit], hasMore: false }
        if (query.search === 'nomatch') return { ...richLog, commits: [], hasMore: false }
        return richLog
      }
      if (method === 'project.gitCommitDetail') {
        return richDetail((params as { sha: string }).sha)
      }
      if (method === 'project.gitFileDiff') {
        if ((params as { path: string }).path === 'src/bad.ts') throw new Error('diff failed')
        return {
          state: 'ready',
          before: 'export const theme = "light"\n',
          after: 'export const theme = "dark"\n',
        }
      }
      return {}
    })

    const { container } = renderRich({ onToggleExpand, selectSession })

    expect(await screen.findByText('Merge branch feat/themes')).toBeTruthy()
    // 合并且带轨道的行渲染 SVG 弧线；多于两个引用折叠为 +N。
    expect(container.querySelectorAll('svg path').length).toBeGreaterThan(0)
    expect(screen.getByText('+1')).toBeTruthy()
    // 宽版补充作者与相对时间（小时 / 天 / 个月 / 年），空名字退回 ?。
    expect(screen.getByText('Alice')).toBeTruthy()
    expect(screen.getByText('A')).toBeTruthy()
    expect(screen.getAllByText(/小时/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/天/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/个月/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/年/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/秒/).length).toBeGreaterThan(0)
    expect(screen.getByText('?')).toBeTruthy()

    // 未展开时提供「拉宽面板」
    await userEvent.click(screen.getByRole('button', { name: '拉宽面板' }))
    expect(onToggleExpand).toHaveBeenCalledOnce()

    // 提交行菜单：复制 SHA、远端打开、跳转关联会话
    const mergeRow = screen.getByText('Merge branch feat/themes').closest('li')!
    await userEvent.click(within(mergeRow).getByRole('button', { name: '提交操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '复制提交 SHA' }))
    expect(writeText).toHaveBeenCalledWith('a'.repeat(40))
    await userEvent.click(within(mergeRow).getByRole('button', { name: '提交操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '在远端打开提交' }))
    expect(openSpy).toHaveBeenCalledWith(
      `https://github.com/960602906/Cairn/commit/${'a'.repeat(40)}`,
      '_blank',
      'noopener,noreferrer',
    )
    await userEvent.click(within(mergeRow).getByRole('button', { name: '提交操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '打开关联会话：Theme session' }))
    expect(selectSession).toHaveBeenCalledWith('s-linked')

    // 分支筛选后再切回全部分支
    await userEvent.selectOptions(screen.getByLabelText('全部分支'), 'feat/themes')
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'project.gitLog',
        expect.objectContaining({ branch: 'feat/themes' }),
        undefined,
      )
    })
    await userEvent.selectOptions(screen.getByLabelText('全部分支'), '')

    // 搜索：200ms 防抖后带 search 参数请求；没有匹配时显示空状态
    await userEvent.type(screen.getByLabelText('搜索提交说明…'), 'nomatch')
    expect(await screen.findByText('没有匹配的提交记录。')).toBeTruthy()
    expect(request).toHaveBeenCalledWith(
      'project.gitLog',
      expect.objectContaining({ search: 'nomatch' }),
      undefined,
    )
    await userEvent.clear(screen.getByLabelText('搜索提交说明…'))
    expect(await screen.findByText('Merge branch feat/themes')).toBeTruthy()

    // 刷新
    const callsBeforeRefresh = request.mock.calls.length
    await userEvent.click(screen.getByRole('button', { name: '刷新提交记录' }))
    await waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(callsBeforeRefresh))

    // 加载更多追加第二页并隐藏按钮
    await userEvent.click(screen.getByRole('button', { name: '加载更多提交' }))
    expect(await screen.findByText('Older commit page 2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加载更多提交' })).toBeNull()
    expect(request).toHaveBeenCalledWith(
      'project.gitLog',
      expect.objectContaining({ skip: 6 }),
      undefined,
    )

    // 工作区行 → 详情：二进制文件直接展开、可再次收起
    await userEvent.click(screen.getByText('工作区未提交改动'))
    expect(await screen.findByRole('button', { name: '返回提交图' })).toBeTruthy()
    await userEvent.click(screen.getAllByText('assets/logo.png')[0]!)
    expect(await screen.findByText('二进制文件，不显示内容差异')).toBeTruthy()
    await userEvent.click(screen.getAllByText('assets/logo.png')[0]!)
    expect(screen.queryByText('二进制文件，不显示内容差异')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '返回提交图' }))

    // 回到提交详情：复制/引用/远端按钮 + 文件 diff 展开、收起与失败
    await userEvent.click(screen.getByRole('button', { name: '刷新提交记录' }))
    expect(await screen.findByText('Merge branch feat/themes')).toBeTruthy()
    await userEvent.click(screen.getByText('Merge branch feat/themes'))
    expect(await screen.findByText(/Detailed body/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '复制提交 SHA' }))
    expect(writeText).toHaveBeenCalledWith('a'.repeat(40))
    await userEvent.click(screen.getByRole('button', { name: '引用提交到对话' }))
    expect(inserted.at(-1)).toBe('`aaaaaaa` (Merge branch feat/themes)')
    await userEvent.click(screen.getByRole('button', { name: '在远端打开提交' }))
    expect(openSpy).toHaveBeenCalledTimes(2)

    await userEvent.click(screen.getAllByText('src/theme.ts')[0]!)
    await waitFor(() => {
      expect(screen.getByRole('figure', { name: /theme\.ts/ })).toBeTruthy()
    })
    await userEvent.click(screen.getAllByText('src/theme.ts')[0]!)
    await waitFor(() => {
      expect(screen.queryByRole('figure', { name: /theme\.ts/ })).toBeNull()
    })
    await userEvent.click(screen.getAllByText('src/bad.ts')[0]!)
    expect(await screen.findByText('无法读取改动内容')).toBeTruthy()
    // 带 oldPath 的重命名文件把旧路径一起传给主进程
    await userEvent.click(screen.getAllByText('src/new.ts')[0]!)
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'project.gitFileDiff',
        expect.objectContaining({ path: 'src/new.ts', oldPath: 'src/old.ts' }),
        undefined,
      )
    })
    await userEvent.click(screen.getByRole('button', { name: '返回提交图' }))
    expect(screen.queryByRole('button', { name: '返回提交图' })).toBeNull()

    window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
    openSpy.mockRestore()
  })

  it('shows a translated error when loading the graph fails', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') throw new RpcError('git_log.failed', { sha: 'deadbeef' })
      return {}
    })
    renderRich()
    expect((await screen.findByRole('alert')).textContent).toContain('无法读取提交记录')
  })

  it('falls back to plain error messages and renders the no-project state', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') throw new Error('boom')
      return {}
    })
    renderRich()
    expect((await screen.findByRole('alert')).textContent).toBe('boom')

    cleanup()
    installBridge(() => ({}))
    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [] },
      selectSession: vi.fn(async () => undefined),
    }))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={undefined}
            status="idle"
            active
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.getByText('当前会话未关联工作空间。')).toBeTruthy()
  })

  it('keeps the graph usable when commit detail loading fails', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') return richLog
      if (method === 'project.gitCommitDetail') throw new Error('detail boom')
      return {}
    })
    renderRich()
    await userEvent.click(await screen.findByText('Merge branch feat/themes'))
    expect(await screen.findByText('detail boom')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '返回提交图' }))
    expect(screen.getByText('Merge branch feat/themes')).toBeTruthy()
  })

  it('stringifies non-Error failures', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') throw { toString: () => 'plain failure' }
      return {}
    })
    renderRich()
    expect((await screen.findByRole('alert')).textContent).toBe('plain failure')
  })

  it('does not request anything without the main bridge', async () => {
    renderRich()
    await waitFor(() => expect(screen.queryByText('Merge branch feat/themes')).toBeNull())
  })

  it('shows the not-a-repo and working-only states', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') {
        return { ...richLog, isRepo: false, commits: [], branches: [], hasMore: false }
      }
      return {}
    })
    renderRich()
    expect(await screen.findByText('当前工作空间不是 Git 仓库。')).toBeTruthy()

    cleanup()
    installBridge((method) => {
      if (method === 'project.gitLog') {
        return {
          isRepo: true,
          currentBranch: 'main',
          branches: [],
          working: { staged: 0, unstaged: 1, untracked: 0, total: 1 },
          commits: [],
          hasMore: false,
        }
      }
      if (method === 'project.gitCommitDetail') return richDetail('WORKING')
      return {}
    })
    renderRich()
    expect(await screen.findByText('工作区未提交改动')).toBeTruthy()
    // 没有提交时虚线节点不画向下连接；工作区详情仍可打开。
    await userEvent.click(screen.getByText('工作区未提交改动'))
    expect(await screen.findByRole('button', { name: '返回提交图' })).toBeTruthy()
  })

  it('drops stale log and detail responses', async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    installBridge(async (method, params) => {
      if (method === 'project.gitLog') {
        await sleep(120)
        return richLog
      }
      if (method === 'project.gitCommitDetail') {
        await sleep(120)
        const sha = (params as { sha: string }).sha
        // 「Second commit」用于验证空文件列表的详情
        return sha.startsWith('b') ? { ...richDetail(sha), files: [] } : richDetail(sha)
      }
      return {}
    })
    renderRich()
    expect(await screen.findByText('Merge branch feat/themes')).toBeTruthy()

    // 连续刷新：第一次响应在第二次请求之后返回，应被丢弃
    const refresh = screen.getByRole('button', { name: '刷新提交记录' })
    await userEvent.click(refresh)
    await userEvent.click(refresh)
    expect(await screen.findByText('Merge branch feat/themes')).toBeTruthy()

    // 打开提交后立即返回并打开另一个：第一个详情响应被作废
    await userEvent.click(screen.getByText('Merge branch feat/themes'))
    await userEvent.click(screen.getByRole('button', { name: '返回提交图' }))
    await userEvent.click(screen.getByText('Second commit'))
    expect(await screen.findByText(/Detailed body/)).toBeTruthy()
    expect(screen.getByText('没有文件变更。')).toBeTruthy()
  })

  it('recognizes error codes without params', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') throw new RpcError('git_log.unavailable')
      return {}
    })
    renderRich()
    expect((await screen.findByRole('alert')).textContent).toContain('Git 提交记录服务不可用')
  })

  it('hides the remote action when the repository has no remote', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') {
        return {
          ...richLog,
          remoteCommitUrlPrefix: undefined,
          hasMore: false,
          commits: [makeCommit({ sha: 'h'.repeat(40), subject: 'Local commit' })],
        }
      }
      return {}
    })
    renderRich()
    const row = (await screen.findByText('Local commit')).closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: '提交操作' }))
    expect(screen.queryByRole('menuitem', { name: '在远端打开提交' })).toBeNull()
  })

  it('falls back to initials when a Gravatar lookup fails or the image cannot load', async () => {
    const avatarLog: GitLogResult = {
      ...sampleLog,
      commits: [
        {
          ...sampleLog.commits[0]!,
          sha: '1'.repeat(40),
          shortSha: '1111111',
          subject: 'Failing avatar lookup',
          authorName: 'Alice Adams',
          avatarHash: '11'.repeat(16),
        },
        {
          ...sampleLog.commits[0]!,
          sha: '2'.repeat(40),
          shortSha: '2222222',
          subject: 'Broken avatar image',
          authorName: 'Bob Brown',
          avatarHash: '22'.repeat(16),
        },
      ],
    }
    const request = installBridge((method, params) => {
      if (method === 'project.gitLog') return avatarLog
      if (method === 'gitAvatar.resolve') {
        if ((params as { hash: string }).hash.startsWith('11')) throw new Error('lookup failed')
        return { dataUrl: 'data:image/png;base64,BBBB' }
      }
      return {}
    })
    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [], gitGravatars: true },
      selectSession: vi.fn(async () => undefined),
    }))

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            panelWidth={560}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    expect(await screen.findByText('Failing avatar lookup')).toBeTruthy()
    // 主进程拒绝时保持本地首字母头像，不发第二轮请求。
    await waitFor(() => expect(screen.getByText('AA')).toBeTruthy())
    await waitFor(() => {
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,BBBB')
    })
    expect(request).toHaveBeenCalledWith('gitAvatar.resolve', { hash: '22'.repeat(16) }, undefined)
    // 返回的 data: 图片加载失败时同样退回首字母。
    fireEvent.error(container.querySelector('img')!)
    await waitFor(() => expect(screen.getByText('BB')).toBeTruthy())
  })

  it('falls back to the selected sha and empty subject when the commit leaves the log', async () => {
    const inserted: string[] = []
    const onInsert = (ev: Event) => {
      inserted.push((ev as CustomEvent<{ text: string }>).detail.text)
    }
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)
    try {
      let logCalls = 0
      const request = installBridge((method, params) => {
        if (method === 'project.gitLog') {
          logCalls += 1
          // 第一次加载包含目标提交；刷新后该提交从日志中消失，但详情仍打开。
          return logCalls === 1
            ? richLog
            : {
                ...richLog,
                commits: [makeCommit({ sha: 'f'.repeat(40), subject: 'Other commit' })],
              }
        }
        if (method === 'project.gitCommitDetail') {
          // 详情没有 message，覆盖 subject / message / 空字符串两级回退。
          return { sha: (params as { sha: string }).sha, files: [] }
        }
        return {}
      })
      const store = createStore(() => ({
        projects: [project],
        settings: { locale: 'zh-CN', providers: [] },
        selectSession: vi.fn(async () => undefined),
      }))
      const tree = (active: boolean) => (
        <I18nextProvider i18n={i18n}>
          <SessionStoreProvider store={store as never}>
            <GitGraphPanel
              sessionId="s1"
              view={sessionView}
              status="idle"
              active={active}
              panelWidth={560}
              selectedPlanId={undefined}
              selectedChangeSetId={undefined}
              selectedRunId={undefined}
              onOpenPanel={vi.fn()}
            />
          </SessionStoreProvider>
        </I18nextProvider>
      )

      const { rerender } = render(tree(true))
      await userEvent.click(await screen.findByText('Merge branch feat/themes'))
      expect(await screen.findByRole('button', { name: '返回提交图' })).toBeTruthy()

      // 详情视图里没有刷新按钮，切换 active 触发日志重新加载。
      rerender(tree(false))
      rerender(tree(true))
      await waitFor(() => expect(logCalls).toBeGreaterThanOrEqual(2))
      // 等待第二次日志响应被应用（详情视图不显示提交列表，按请求次数判断）。
      await waitFor(() =>
        expect(request.mock.calls.filter(([method]) => method === 'project.gitLog').length).toBe(
          logCalls,
        ),
      )

      await userEvent.click(screen.getByRole('button', { name: '引用提交到对话' }))
      expect(inserted.at(-1)).toBe('`aaaaaaaa` ()')
    } finally {
      window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
    }
  })

  it('keeps local initials when the preload bridge disappears before the avatar lookup', async () => {
    installBridge((method) => {
      if (method === 'project.gitLog') {
        // 日志到达后 preload 被卸载：头像请求拿不到 bridge，只能保留本地首字母。
        delete (window as { cairn?: unknown }).cairn
        return richLog
      }
      return {}
    })
    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [], gitGravatars: true },
      selectSession: vi.fn(async () => undefined),
    }))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            panelWidth={560}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('Merge branch feat/themes')).toBeTruthy()
    expect(screen.getAllByText('QY').length).toBeGreaterThan(0)
  })

  it('does not apply an avatar resolved after unmount', async () => {
    let resolveAvatar: ((value: { dataUrl: string }) => void) | undefined
    installBridge((method) => {
      if (method === 'project.gitLog') return sampleLog
      if (method === 'gitAvatar.resolve') {
        return new Promise((resolve) => {
          resolveAvatar = resolve
        })
      }
      return {}
    })
    const store = createStore(() => ({
      projects: [project],
      settings: { locale: 'zh-CN', providers: [], gitGravatars: true },
      selectSession: vi.fn(async () => undefined),
    }))
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <GitGraphPanel
            sessionId="s1"
            view={sessionView}
            status="idle"
            active
            panelWidth={560}
            selectedPlanId={undefined}
            selectedChangeSetId={undefined}
            selectedRunId={undefined}
            onOpenPanel={vi.fn()}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await screen.findByText('feat(themes): add theme marketplace')
    await waitFor(() => expect(resolveAvatar).toBeDefined())
    unmount()
    resolveAvatar!({ dataUrl: 'data:image/png;base64,CCCC' })
  })

  it('falls back to a localized date when relative time formatting is unavailable', async () => {
    const relativeTimeSpy = vi.spyOn(Intl, 'RelativeTimeFormat').mockImplementation(function () {
      throw new TypeError('unsupported locale')
    })
    try {
      installBridge((method) => {
        if (method === 'project.gitLog') return sampleLog
        return {}
      })
      const store = createStore(() => ({
        projects: [project],
        settings: { locale: 'zh-CN', providers: [] },
        selectSession: vi.fn(async () => undefined),
      }))
      render(
        <I18nextProvider i18n={i18n}>
          <SessionStoreProvider store={store as never}>
            <GitGraphPanel
              sessionId="s1"
              view={sessionView}
              status="idle"
              active
              panelWidth={560}
              selectedPlanId={undefined}
              selectedChangeSetId={undefined}
              selectedRunId={undefined}
              onOpenPanel={vi.fn()}
            />
          </SessionStoreProvider>
        </I18nextProvider>,
      )
      const expected = new Date(sampleLog.commits[0]!.authoredAt).toLocaleDateString('zh-CN')
      expect(await screen.findByText(expected)).toBeTruthy()
    } finally {
      relativeTimeSpy.mockRestore()
    }
  })
})
