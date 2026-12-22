// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { RpcError, type FileContent, type ProjectSummary } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import type { FileDiffMode } from './file-changes.js'
import { FileViewer } from './FileViewer.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')
const REVEAL = i18n.t('session:fileTree.reveal')

/** 文件视图由上层持有：测试里用一个小的受控包装模拟 ChatPanel 的 `fileModes`。 */
function ControlledViewer(props: {
  readonly sessionId: string
  readonly path?: string
  readonly view?: SessionView
  readonly fromChanges?: boolean
}) {
  const [mode, setMode] = useState<FileDiffMode>()
  return (
    <FileViewer
      path={props.path ?? 'src/index.ts'}
      view={props.view ?? view}
      sessionId={props.sessionId}
      {...(props.fromChanges === true ? { fromChanges: true } : {})}
      {...(mode === undefined ? {} : { mode })}
      onModeChange={(_path, next) => setMode(next)}
    />
  )
}

function renderControlled(
  state: Record<string, unknown>,
  props: {
    readonly sessionId: string
    readonly path?: string
    readonly view?: SessionView
    readonly fromChanges?: boolean
  },
) {
  const store = createStore<Record<string, unknown>>(() => ({ ...baseState(), ...state }))
  return render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store as never}>
        <ControlledViewer {...props} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
}

const sessionChange = (path: string, over: Record<string, unknown> = {}) => ({
  changeId: `c-${path}`,
  path,
  kind: 'modify',
  status: 'pending',
  turnId: 't1',
  hunks: [],
  added: 1,
  removed: 1,
  createdAt: 1,
  ...over,
})

/** 当前分支（或主目录）已经没有任何未提交改动。 */
const cleanWorkingStatus = {
  isRepo: true,
  currentBranch: 'feature/other',
  working: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
  files: [],
}

/** FileViewer 会读改动、改动集与撤销状态；测试替身给一份空的全量投影。 */
const baseState = () => ({
  projects: [project],
  views: {},
  awaitingTurn: {},
  changes: {},
  changeSets: {},
  changeSetDetails: {},
  changeSetErrors: {},
  ensureChangeSetLoaded: vi.fn(async () => undefined),
})

const project: ProjectSummary = {
  projectId: 'p1',
  name: 'demo',
  path: 'C:\\work\\demo',
  createdAt: 1,
}

const view: SessionView = {
  ...createSessionView('s1'),
  info: {
    projectId: 'p1',
    projectPath: 'C:\\work\\demo',
    workspacePath: 'C:\\work\\demo',
    title: '预览',
    model: undefined,
    thinkingLevel: undefined,
    team: undefined,
    createdAt: 1,
  },
}

function installBridge(request: (method: string, params: unknown) => unknown) {
  const handler = vi.fn(async (method: string, params: unknown) => {
    try {
      return { ok: true, result: await request(method, params) }
    } catch (cause) {
      return {
        ok: false,
        error: cause instanceof RpcError ? cause.toInfo() : { code: 'rpc.internal' },
      }
    }
  })
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: handler,
    on: () => () => undefined,
  }
  return handler
}

function setup(content: FileContent | Error, path = 'src/index.ts') {
  const store = createStore<Record<string, unknown>>(() => baseState())
  const handler = installBridge((method) => {
    if (method === 'fs.read') {
      if (content instanceof Error) throw content
      return { content }
    }
    return {}
  })
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store as never}>
        <FileViewer path={path} view={view} />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { ...rendered, handler }
}

function renderWithLine(line: number) {
  installBridge(() => ({
    content: { kind: 'text' as const, text: 'const a = 1\nconst b = 2\n' },
  }))
  const store = createStore<Record<string, unknown>>(() => baseState())
  return (
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store as never}>
        <FileViewer path="src/index.ts" view={view} line={line} />
      </SessionStoreProvider>
    </I18nextProvider>
  )
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('FileViewer', () => {
  it('renders text content with line numbers', async () => {
    setup({ kind: 'text', text: 'const a = 1\nconst b = 2\n' })
    const region = await screen.findByRole('region', { name: '文件预览：src/index.ts' })
    await waitFor(() => expect(region.textContent).toContain('const a = 1'))
    expect(region.textContent).toContain('const b = 2')
    expect(region.textContent).toContain('1')
    expect(region.textContent).toContain('2')
  })

  it('scrolls only the preview container to the requested line and tolerates a line past the end', async () => {
    // 定位必须只滚预览自身，不触发 scrollIntoView 把可滚动祖先一起带上去。
    const scrollIntoView = vi.fn()
    const scrollTo = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(Element.prototype, 'scrollTo', {
      value: scrollTo,
      configurable: true,
      writable: true,
    })
    try {
      const { rerender } = render(renderWithLine(2))
      const region = await screen.findByRole('region', { name: '文件预览：src/index.ts' })
      await waitFor(() => expect(region.textContent).toContain('const b = 2'))
      const line = region.querySelector<HTMLElement>('[data-line="2"]')
      expect(line?.className).toContain('bg-accent-soft')
      const scroller = line?.closest<HTMLElement>('.overflow-auto')
      expect(scroller).toBeTruthy()
      await waitFor(() => expect(scrollTo).toHaveBeenCalled())
      expect(scrollTo.mock.contexts[0]).toBe(scroller)
      expect(scrollTo).toHaveBeenCalledWith({ top: expect.any(Number) })
      expect(scrollIntoView).not.toHaveBeenCalled()

      scrollTo.mockClear()
      rerender(renderWithLine(99))
      await waitFor(() => expect(region.textContent).toContain('const b = 2'))
      expect(scrollTo).not.toHaveBeenCalled()
      expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      Reflect.deleteProperty(Element.prototype, 'scrollTo')
    }
  })

  it('shows empty, binary and oversized states', async () => {
    setup({ kind: 'text', text: '' })
    expect(await screen.findByText('空文件。')).toBeTruthy()
    cleanup()

    setup({ kind: 'binary', size: 2048 })
    expect(await screen.findByText('二进制文件，无法预览。')).toBeTruthy()
    expect(screen.getByText('2 KB')).toBeTruthy()
    cleanup()

    setup({ kind: 'too_large', size: 10 * 1024 * 1024 })
    expect(await screen.findByText('文件过大，无法预览。')).toBeTruthy()
    expect(screen.getByText('10 MB')).toBeTruthy()
  })

  it('shows images instead of the binary placeholder', async () => {
    const url = 'data:image/png;base64,iVBORw0KGgo='
    setup({ kind: 'binary', size: 8, url }, 'assets/logo.png')
    const image = await screen.findByRole('img', { name: 'logo.png' })
    expect(image.getAttribute('src')).toBe(url)
    expect(screen.queryByText('二进制文件，无法预览。')).toBeNull()
  })

  it('shows an error and retries the request', async () => {
    const user = userEvent.setup()
    let fail = true
    const store = createStore<Record<string, unknown>>(() => baseState())
    const handler = installBridge((method) => {
      if (method !== 'fs.read') return {}
      if (fail) throw new RpcError('fs.not_found')
      return { content: { kind: 'text', text: 'recovered\n' } }
    })
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="src/index.ts" view={view} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('无法读取文件')).toBeTruthy()
    expect(screen.getByText('找不到这个文件或目录')).toBeTruthy()
    fail = false
    await user.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect(screen.getByRole('region', { name: '文件预览：src/index.ts' }).textContent).toContain(
        'recovered',
      ),
    )
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('reloads the file from the refresh button', async () => {
    const user = userEvent.setup()
    let text = 'first\n'
    const store = createStore<Record<string, unknown>>(() => baseState())
    installBridge((method) => (method === 'fs.read' ? { content: { kind: 'text', text } } : {}))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="src/index.ts" view={view} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const region = await screen.findByRole('region', { name: '文件预览：src/index.ts' })
    await waitFor(() => expect(region.textContent).toContain('first'))
    text = 'second\n'
    await user.click(screen.getByRole('button', { name: '重新读取文件' }))
    await waitFor(() => expect(region.textContent).toContain('second'))
  })

  it('caps very long files and toggles line wrapping', async () => {
    const user = userEvent.setup()
    const lines = Array.from({ length: 5001 }, (_, index) => `line ${index + 1}`)
    setup({ kind: 'text', text: `${lines.join('\n')}\n` }, 'src/notes.zzz')
    const region = await screen.findByRole('region', { name: '文件预览：src/notes.zzz' })
    expect(await screen.findByText('仅显示前 5000 行，共 5001 行。')).toBeTruthy()
    expect(region.textContent).toContain('line 5000')
    expect(region.textContent).not.toContain('line 5001')

    const wrap = screen.getByRole('button', { name: '换行' })
    expect(wrap.getAttribute('aria-pressed')).toBe('false')
    await user.click(wrap)
    expect(wrap.getAttribute('aria-pressed')).toBe('true')
  })

  it('reveals the file in the file manager', async () => {
    const user = userEvent.setup()
    const { handler } = setup({ kind: 'text', text: 'x\n' })
    await screen.findByRole('region', { name: '文件预览：src/index.ts' })
    await user.click(screen.getByRole('button', { name: REVEAL }))
    await waitFor(() =>
      expect(handler.mock.calls.find(([method]) => method === 'fs.reveal')?.[1]).toEqual({
        projectId: 'p1',
        path: 'src/index.ts',
      }),
    )
  })

  it('explains when the session has no workspace and does nothing on reveal', async () => {
    const user = userEvent.setup()
    const handler = installBridge(() => ({}))
    const store = createStore<Record<string, unknown>>(() => ({ ...baseState(), projects: [] }))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="a.ts" view={undefined} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('没有关联的工作空间。')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: REVEAL }))
    expect(handler).not.toHaveBeenCalled()
  })

  it('shows an error without the main process bridge', async () => {
    const store = createStore<Record<string, unknown>>(() => baseState())
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="a.ts" view={view} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findAllByText('无法读取文件')).toHaveLength(2)
  })

  it('treats a non-RPC failure as an internal error', async () => {
    setup(new Error('boom'))
    expect(await screen.findByText('无法读取文件')).toBeTruthy()
  })

  it('has no view switch for a file without changes', async () => {
    setup({ kind: 'text', text: 'x\n' })
    await screen.findByRole('region', { name: '文件预览：src/index.ts' })
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('shows session changes by default and switches back to preview without refetching', async () => {
    const user = userEvent.setup()
    const store = createStore<Record<string, unknown>>(() => ({
      ...baseState(),
      views: { s1: view },
      changes: {
        s1: [
          {
            changeId: 'ch1',
            path: 'src/index.ts',
            kind: 'modify',
            status: 'pending',
            turnId: 't1',
            hunks: [],
            added: 1,
            removed: 1,
            createdAt: 1,
          },
        ],
      },
      changeContent: async () => ({
        before: { kind: 'text', text: 'old\n' },
        after: { kind: 'text', text: 'new\n' },
      }),
    }))
    const handler = installBridge((method) =>
      method === 'fs.read' ? { content: { kind: 'text', text: 'new\n' } } : {},
    )
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <ControlledViewer sessionId="s1" />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const region = await screen.findByRole('region', { name: '文件改动：src/index.ts' })
    await waitFor(() => expect(region.textContent).toContain('new'))
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(0)

    await user.click(screen.getByRole('radio', { name: '预览' }))
    const preview = await screen.findByRole('region', { name: '文件预览：src/index.ts' })
    await waitFor(() => expect(preview.textContent).toContain('new'))
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(1)

    await user.click(screen.getByRole('radio', { name: '改动' }))
    await screen.findByRole('region', { name: '文件改动：src/index.ts' })
    await user.click(screen.getByRole('radio', { name: '预览' }))
    await screen.findByRole('region', { name: '文件预览：src/index.ts' })
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(1)
  })

  it('shows a pending change set file by default and opens its review', async () => {
    const user = userEvent.setup()
    const onOpenChangeSet = vi.fn()
    const store = createStore<Record<string, unknown>>(() => ({
      ...baseState(),
      changeSets: {
        s1: [
          {
            changeSetId: 'cs1',
            runId: 'c1',
            status: 'pending',
            createdAt: 1,
            files: 1,
            conflicts: 0,
            added: 2,
            removed: 1,
          },
        ],
      },
      changeSetDetails: { cs1: changeSetInfo('cs1') },
    }))
    installBridge(() => ({}))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer
            path="src/index.ts"
            view={view}
            sessionId="s1"
            onOpenChangeSet={onOpenChangeSet}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const region = await screen.findByRole('region', { name: '文件改动：src/index.ts' })
    expect(region.textContent).toContain('待审阅改动集')
    await waitFor(() => expect(region.textContent).toContain('added line'))
    await user.click(screen.getByRole('button', { name: '在改动集审阅中查看' }))
    expect(onOpenChangeSet).toHaveBeenCalledWith('cs1')
  })

  it('mentions other pending change sets that contain the same file', async () => {
    const store = createStore<Record<string, unknown>>(() => ({
      ...baseState(),
      changeSets: {
        s1: [summary('cs1'), summary('cs2')],
      },
      changeSetDetails: { cs1: changeSetInfo('cs1'), cs2: changeSetInfo('cs2') },
    }))
    installBridge(() => ({}))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="src/index.ts" view={view} sessionId="s1" />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    const region = await screen.findByRole('region', { name: '文件改动：src/index.ts' })
    expect(region.textContent).toContain('另有 1 个待审阅改动集包含该文件。')
  })

  it('loads pending change set details once and keeps the preview hidden meanwhile', async () => {
    const ensureChangeSetLoaded = vi.fn(async () => undefined)
    const store = createStore<Record<string, unknown>>(() => ({
      ...baseState(),
      changeSets: { s1: [summary('cs1')] },
      ensureChangeSetLoaded,
    }))
    const handler = installBridge(() => ({}))
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="src/index.ts" view={view} sessionId="s1" />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('正在读取文件…')).toBeTruthy()
    expect(ensureChangeSetLoaded).toHaveBeenCalledWith('s1', 'cs1')
    expect(handler).not.toHaveBeenCalled()
  })

  it('renders working-tree Git diff for uncommitted files not tracked in session changes and falls back to preview once clean', async () => {
    const store = createStore<Record<string, unknown>>(() => ({
      ...baseState(),
      changes: {
        s1: [
          {
            changeId: 'c-committed',
            path: 'src/already-committed.ts',
            kind: 'modify',
            status: 'pending',
            turnId: 't1',
            hunks: [],
            added: 1,
            removed: 0,
            createdAt: 1,
          },
        ],
      },
    }))

    const handler = installBridge((method, params) => {
      if (method === 'project.gitWorkingStatus') {
        return {
          isRepo: true,
          currentBranch: 'main',
          working: { staged: 1, unstaged: 0, untracked: 0, total: 1 },
          files: [
            {
              path: 'src/renamed.ts',
              oldPath: 'src/old.ts',
              kind: 'modify',
              code: 'R',
              staged: true,
              unstaged: false,
              untracked: false,
              added: 1,
              removed: 1,
            },
          ],
        }
      }
      if (method === 'project.gitFileDiff') {
        const req = params as { path: string; oldPath?: string }
        expect(req.oldPath).toBe('src/old.ts')
        return { state: 'ready', before: 'const oldVal = 1\n', after: 'const newVal = 2\n' }
      }
      if (method === 'fs.read') {
        return { content: { kind: 'text', text: 'export const clean = true\n' } }
      }
      return {}
    })

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="src/renamed.ts" view={view} sessionId="s1" />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    expect(await screen.findByText('工作区未提交改动')).toBeTruthy()
    expect(screen.getByText(/重命名自 src\/old\.ts/)).toBeTruthy()
    expect(await screen.findByText(/newVal/)).toBeTruthy()

    // 点击刷新按钮会重新请求工作区状态与文件 Diff
    await userEvent.click(screen.getByRole('button', { name: '重新读取文件' }))
    expect(handler).toHaveBeenCalledWith(
      'project.gitFileDiff',
      expect.objectContaining({ sha: 'WORKING', path: 'src/renamed.ts', oldPath: 'src/old.ts' }),
      undefined,
    )

    cleanup()

    // 已在 Git 中提交干净的旧会话改动不再显示过期 Diff，直接进入源码预览
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <FileViewer path="src/already-committed.ts" view={view} sessionId="s1" />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(await screen.findByText('clean')).toBeTruthy()
  })

  it('从改动列表打开时，当前分支没有该文件也显示记录下来的 diff，不读磁盘', async () => {
    const handler = installBridge((method) => {
      if (method === 'project.gitWorkingStatus') return cleanWorkingStatus
      if (method === 'fs.read') throw new RpcError('fs.not_found')
      return {}
    })
    renderControlled(
      {
        changes: { s1: [sessionChange('src/removed-on-branch.ts')] },
        changeContent: async () => ({
          before: { kind: 'text', text: 'old line\n' },
          after: { kind: 'text', text: 'new line\n' },
        }),
      },
      { sessionId: 's1', path: 'src/removed-on-branch.ts', fromChanges: true },
    )
    const region = await screen.findByRole('region', {
      name: '文件改动：src/removed-on-branch.ts',
    })
    await waitFor(() => expect(region.textContent).toContain('new line'))
    expect(region.textContent).toContain('old line')
    await waitFor(() =>
      expect(handler).toHaveBeenCalledWith(
        'project.gitWorkingStatus',
        expect.anything(),
        undefined,
      ),
    )
    // 工作区状态确认文件不在当前分支后，仍然停留在记录下来的改动上。
    expect(screen.getByRole('region', { name: '文件改动：src/removed-on-branch.ts' })).toBeTruthy()
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(0)
  })

  it('从改动列表打开会话新建的文件：分支没有它时仍显示新增内容', async () => {
    const handler = installBridge((method) => {
      if (method === 'project.gitWorkingStatus') return cleanWorkingStatus
      if (method === 'fs.read') throw new RpcError('fs.not_found')
      return {}
    })
    renderControlled(
      {
        changes: {
          s1: [sessionChange('src/brand-new.ts', { kind: 'create', added: 2, removed: 0 })],
        },
        changeContent: async () => ({
          after: { kind: 'text', text: 'brand new\nsecond line\n' },
        }),
      },
      { sessionId: 's1', path: 'src/brand-new.ts', fromChanges: true },
    )
    const region = await screen.findByRole('region', { name: '文件改动：src/brand-new.ts' })
    await waitFor(() => expect(region.textContent).toContain('brand new'))
    expect(region.textContent).toContain('second line')
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(0)
  })

  it('独立 worktree 会话里只存在于 worktree 的新文件，从改动列表打开仍显示 diff', async () => {
    const worktreeView: SessionView = {
      ...view,
      info: {
        projectId: 'p1',
        projectPath: 'C:\\work\\demo',
        workspacePath: 'C:\\work\\demo\\.worktrees\\s1',
        title: '预览',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    const handler = installBridge((method) => {
      if (method === 'project.gitWorkingStatus') return cleanWorkingStatus
      if (method === 'fs.read') throw new RpcError('fs.not_found')
      return {}
    })
    renderControlled(
      {
        changes: {
          s1: [sessionChange('src/worktree-only.ts', { kind: 'create', added: 1, removed: 0 })],
        },
        changeContent: async () => ({ after: { kind: 'text', text: 'only in worktree\n' } }),
      },
      {
        sessionId: 's1',
        path: 'src/worktree-only.ts',
        view: worktreeView,
        fromChanges: true,
      },
    )
    const region = await screen.findByRole('region', { name: '文件改动：src/worktree-only.ts' })
    await waitFor(() => expect(region.textContent).toContain('only in worktree'))
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(0)
  })

  it('当前分支仍有未提交改动时，从改动列表打开仍显示原来的 diff', async () => {
    const handler = installBridge((method) => {
      if (method === 'project.gitWorkingStatus') {
        return {
          isRepo: true,
          currentBranch: 'feature/other',
          working: { staged: 0, unstaged: 1, untracked: 0, total: 1 },
          files: [
            {
              path: 'src/still-dirty.ts',
              kind: 'modify',
              code: 'M',
              staged: false,
              unstaged: true,
              untracked: false,
              added: 1,
              removed: 1,
            },
          ],
        }
      }
      if (method === 'fs.read') return { content: { kind: 'text', text: 'disk\n' } }
      return {}
    })
    renderControlled(
      {
        changes: { s1: [sessionChange('src/still-dirty.ts')] },
        changeContent: async () => ({
          before: { kind: 'text', text: 'old line\n' },
          after: { kind: 'text', text: 'new line\n' },
        }),
      },
      { sessionId: 's1', path: 'src/still-dirty.ts', fromChanges: true },
    )
    const region = await screen.findByRole('region', { name: '文件改动：src/still-dirty.ts' })
    await waitFor(() => expect(region.textContent).toContain('new line'))
    expect(region.textContent).toContain('old line')
    expect(handler.mock.calls.filter(([method]) => method === 'fs.read')).toHaveLength(0)
  })

  it('手动切到预览而当前分支没有这个文件时提示当前分支没有，并可回到改动', async () => {
    const user = userEvent.setup()
    installBridge((method) => {
      if (method === 'project.gitWorkingStatus') return cleanWorkingStatus
      if (method === 'fs.read') throw new RpcError('fs.not_found')
      return {}
    })
    renderControlled(
      {
        changes: { s1: [sessionChange('src/removed-on-branch.ts')] },
        changeContent: async () => ({
          before: { kind: 'text', text: 'old line\n' },
          after: { kind: 'text', text: 'new line\n' },
        }),
      },
      { sessionId: 's1', path: 'src/removed-on-branch.ts', fromChanges: true },
    )
    await screen.findByRole('region', { name: '文件改动：src/removed-on-branch.ts' })
    await user.click(screen.getByRole('radio', { name: '预览' }))
    expect(await screen.findByText('当前分支没有这个文件')).toBeTruthy()
    expect(screen.getByText('可以回到「改动」，查看本会话记录下来的差异。')).toBeTruthy()
    expect(screen.queryByText('找不到这个文件或目录')).toBeNull()
    await user.click(screen.getByRole('button', { name: '查看改动' }))
    const back = await screen.findByRole('region', {
      name: '文件改动：src/removed-on-branch.ts',
    })
    await waitFor(() => expect(back.textContent).toContain('new line'))
  })

  it('从文件树打开已干净提交的文件仍显示当前源码（#502），从改动列表打开同一文件则显示记录下来的 diff', async () => {
    const state = {
      changes: { s1: [sessionChange('src/already-committed.ts')] },
      changeContent: async () => ({
        before: { kind: 'text', text: 'recorded old\n' },
        after: { kind: 'text', text: 'recorded new\n' },
      }),
    }
    installBridge((method) => {
      if (method === 'project.gitWorkingStatus') return cleanWorkingStatus
      if (method === 'fs.read') return { content: { kind: 'text', text: 'current source\n' } }
      return {}
    })
    renderControlled(state, { sessionId: 's1', path: 'src/already-committed.ts' })
    expect(await screen.findByText('current source')).toBeTruthy()
    cleanup()
    renderControlled(state, {
      sessionId: 's1',
      path: 'src/already-committed.ts',
      fromChanges: true,
    })
    const region = await screen.findByRole('region', {
      name: '文件改动：src/already-committed.ts',
    })
    await waitFor(() => expect(region.textContent).toContain('recorded new'))
  })
})

function summary(changeSetId: string) {
  return {
    changeSetId,
    runId: 'c1',
    status: 'pending',
    createdAt: 1,
    files: 1,
    conflicts: 0,
    added: 1,
    removed: 1,
  }
}

function changeSetInfo(changeSetId: string) {
  return {
    changeSetId,
    sessionId: 's1',
    runId: 'c1',
    baseCommit: 'abc12345',
    status: 'pending',
    createdAt: 1,
    conflicts: 0,
    files: [
      {
        path: 'src/index.ts',
        status: 'pending',
        kind: 'modified',
        added: 2,
        removed: 1,
        patch: '@@ -1,1 +1,2 @@\n-old\n+new\n+added line\n',
        binary: false,
        large: false,
      },
    ],
  }
}
