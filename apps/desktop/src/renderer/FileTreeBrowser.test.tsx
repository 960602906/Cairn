// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { toFolderVirtualPath, type ProjectSummary } from '@cairn/protocol'
import { FileTreeBrowser } from './FileTreeBrowser.js'

const i18n = createI18n('zh-CN')

const project: ProjectSummary = {
  projectId: 'p1',
  name: 'demo',
  path: 'C:\\work\\demo',
  createdAt: 1,
}

type Entry = { path: string; name: string; kind: 'file' | 'dir'; hidden: boolean }

const ENTRIES: Entry[] = [
  { path: 'src', name: 'src', kind: 'dir', hidden: false },
  { path: 'index.ts', name: 'index.ts', kind: 'file', hidden: false },
  { path: 'package.json', name: 'package.json', kind: 'file', hidden: false },
]

function setup(
  initial: Entry[],
  options: {
    project?: ProjectSummary | undefined
    active?: boolean
    variant?: 'dialog' | 'panel'
    onOpenFile?: (path: string) => void
    onFileRenamed?: (from: string, to: string) => void
    onFileDeleted?: (path: string) => void
  } = {},
) {
  let entries = [...initial]
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'fs.list') {
      const path = String(params['path'] ?? '')
      return {
        entries: entries.filter((entry) => {
          const parent = entry.path.includes('/')
            ? entry.path.slice(0, entry.path.lastIndexOf('/'))
            : ''
          return parent === path && (params['showHidden'] === true || !entry.hidden)
        }),
        truncated: false,
      }
    }
    if (method === 'fs.create') {
      const target = String(params['path'])
      entries = [
        ...entries,
        {
          path: target,
          name: target.split('/').at(-1)!,
          kind: params['kind'] as 'file' | 'dir',
          hidden: false,
        },
      ]
      return { path: target }
    }
    if (method === 'fs.rename') {
      const from = String(params['from'])
      const to = String(params['to'])
      entries = entries.map((entry) =>
        entry.path === from ? { ...entry, path: to, name: to.split('/').at(-1)! } : entry,
      )
      return { path: to }
    }
    if (method === 'fs.delete') {
      const target = String(params['path'])
      entries = entries.filter((entry) => entry.path !== target)
      return {}
    }
    return {}
  })
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: async (method: string, params: Record<string, unknown>) => ({
      ok: true,
      result: await request(method, params),
    }),
    on: () => () => undefined,
  }
  const selectedProject = 'project' in options ? options.project : project
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <FileTreeBrowser
        project={selectedProject}
        active={options.active ?? true}
        {...(options.variant ? { variant: options.variant } : {})}
        onOpenFile={options.onOpenFile}
        onFileRenamed={options.onFileRenamed}
        onFileDeleted={options.onFileDeleted}
      />
    </I18nextProvider>,
  )
  return { container: rendered.container, request }
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => undefined) },
  })
})

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('FileTreeBrowser', () => {
  it('opens files on click, not folders, and renders type icons', async () => {
    const onOpenFile = vi.fn()
    const { container } = setup(ENTRIES, { variant: 'panel', onOpenFile })
    await screen.findByText('index.ts')

    const icons = [...container.querySelectorAll('img')]
    expect(icons).toHaveLength(3)
    // 图标映射在首次渲染之后异步加载。
    await waitFor(() =>
      expect(icons.map((icon) => icon.getAttribute('src'))).toEqual([
        './folder-src.svg',
        './typescript.svg',
        './nodejs.svg',
      ]),
    )

    await userEvent.click(screen.getByText('index.ts'))
    expect(onOpenFile).toHaveBeenCalledWith('index.ts')

    await userEvent.click(screen.getByText('src'))
    expect(onOpenFile).toHaveBeenCalledOnce()

    const srcRow = screen.getByText('src').parentElement!
    await userEvent.click(within(srcRow).getByRole('button', { name: '展开目录' }))
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe('./folder-src-open.svg'),
    )
  })

  it('syncs renamed and deleted files with open tabs', async () => {
    const onOpenFile = vi.fn()
    const onFileRenamed = vi.fn()
    const onFileDeleted = vi.fn()
    setup(ENTRIES, { variant: 'panel', onOpenFile, onFileRenamed, onFileDeleted })
    const row = (await screen.findByText('index.ts')).parentElement!

    await userEvent.click(within(row).getByRole('button', { name: '文件操作' }))
    expect(onOpenFile).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    expect(onOpenFile).not.toHaveBeenCalled()
    const renameInput = screen.getByLabelText('名称')
    await userEvent.clear(renameInput)
    await userEvent.type(renameInput, 'main.ts')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(onFileRenamed).toHaveBeenCalledWith('index.ts', 'main.ts')
    const renamed = (await screen.findByText('main.ts')).parentElement!

    await userEvent.click(within(renamed).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    expect(onOpenFile).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(onFileDeleted).toHaveBeenCalledWith('main.ts')
  })

  it('loads, filters, creates, renames and deletes entries', async () => {
    const { request } = setup([
      { path: 'notes.txt', name: 'notes.txt', kind: 'file', hidden: false },
      { path: 'src', name: 'src', kind: 'dir', hidden: false },
      { path: 'src/app.ts', name: 'app.ts', kind: 'file', hidden: false },
    ])
    expect(await screen.findByText('notes.txt')).toBeTruthy()
    const srcRow = screen.getByText('src').parentElement!
    await userEvent.click(within(srcRow).getByRole('button', { name: '展开目录' }))
    expect(await screen.findByText('app.ts')).toBeTruthy()

    await userEvent.type(screen.getByLabelText('搜索文件'), 'notes')
    expect(screen.getByText('notes.txt')).toBeTruthy()
    expect(screen.queryByText('app.ts')).toBeNull()
    await userEvent.clear(screen.getByLabelText('搜索文件'))

    await userEvent.click(screen.getByRole('button', { name: /^新建文件$/ }))
    await userEvent.type(screen.getByLabelText('名称'), 'created.txt')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(await screen.findByText('created.txt')).toBeTruthy()

    const createdRow = screen.getByText('created.txt').parentElement!
    await userEvent.click(within(createdRow).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const rename = screen.getByLabelText('名称')
    await userEvent.clear(rename)
    await userEvent.type(rename, 'renamed.txt')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(await screen.findByText('renamed.txt')).toBeTruthy()

    const renamedRow = screen.getByText('renamed.txt').parentElement!
    await userEvent.click(within(renamedRow).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    const confirm = screen.getByRole('dialog', { name: /删除/ })
    await userEvent.click(within(confirm).getByRole('button', { name: '删除' }))
    await expect(screen.queryByText('renamed.txt')).toBeNull()
    expect(request).toHaveBeenCalledWith('fs.create', expect.anything())
  })

  it('shows an error when listing fails', async () => {
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async () => ({ ok: false, error: { code: 'fs.failed', message: 'boom' } }),
      on: () => () => undefined,
    }
    render(
      <I18nextProvider i18n={i18n}>
        <FileTreeBrowser project={project} />
      </I18nextProvider>,
    )
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('handles hidden files, menu actions, folders, refresh and keyboard submit', async () => {
    const { request } = setup([
      { path: '.env', name: '.env', kind: 'file', hidden: true },
      { path: 'src', name: 'src', kind: 'dir', hidden: false },
      { path: 'src/app.ts', name: 'app.ts', kind: 'file', hidden: false },
      { path: 'empty', name: 'empty', kind: 'dir', hidden: false },
    ])
    expect(await screen.findByText('src')).toBeTruthy()
    expect(screen.queryByText('.env')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '显示隐藏文件' }))
    expect(await screen.findByText('.env')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '隐藏隐藏文件' }))
    // 负向断言用短超时：全局 asyncUtilTimeout 是 5 秒，和用例超时一样长会直接拖超时。
    await waitFor(() => expect(screen.queryByText('.env')).toBeNull(), { timeout: 1_000 })

    const srcRow = screen.getByText('src').parentElement!
    await userEvent.dblClick(srcRow)
    expect(await screen.findByText('app.ts')).toBeTruthy()

    await userEvent.click(within(srcRow).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '复制路径' }))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('C:\\work\\demo/src')

    await userEvent.click(within(srcRow).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '在资源管理器显示' }))
    expect(request).toHaveBeenCalledWith('fs.reveal', { projectId: 'p1', path: 'src' })

    await userEvent.click(screen.getByText('src'))
    await userEvent.click(screen.getByRole('button', { name: '新建文件夹' }))
    await userEvent.type(screen.getByLabelText('名称'), 'nested')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('nested')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('fs.create', {
      projectId: 'p1',
      path: 'src/nested',
      kind: 'dir',
    })

    await userEvent.click(screen.getByRole('button', { name: '刷新文件树' }))
    const refreshedSrcRow = screen.getByText('src').parentElement!
    await userEvent.click(within(refreshedSrcRow).getByRole('button', { name: '折叠目录' }))
    expect(screen.queryByText('app.ts')).toBeNull()
    await userEvent.click(within(refreshedSrcRow).getByRole('button', { name: '展开目录' }))
    expect(await screen.findByText('app.ts')).toBeTruthy()

    await userEvent.click(
      within(screen.getByText('empty').parentElement!).getByRole('button', { name: '展开目录' }),
    )
    expect(screen.queryByText('这个目录是空的。')).toBeNull()
  })

  it('stays idle while hidden, renders a missing project and reports non-Error action failures', async () => {
    const hidden = setup([{ path: 'a.txt', name: 'a.txt', kind: 'file', hidden: false }], {
      active: false,
      variant: 'panel',
    })
    expect(hidden.request).not.toHaveBeenCalled()
    cleanup()

    setup([], { project: undefined })
    expect((await screen.findAllByText('没有关联的工作空间。')).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: '刷新文件树' }))
    cleanup()

    let calls = 0
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => {
        if (method === 'fs.list') return { ok: true, result: { entries: [], truncated: false } }
        calls += 1
        throw 'create failed'
      },
      on: () => () => undefined,
    }
    render(
      <I18nextProvider i18n={i18n}>
        <FileTreeBrowser project={project} />
      </I18nextProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: /^新建文件$/ }))
    await userEvent.type(screen.getByLabelText('名称'), 'broken.txt')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(await screen.findByText('create failed')).toBeTruthy()
    expect(calls).toBe(1)
  })

  it('renders without a bridge and reports string listing failures', async () => {
    delete (window as { cairn?: unknown }).cairn
    render(
      <I18nextProvider i18n={i18n}>
        <FileTreeBrowser project={project} />
      </I18nextProvider>,
    )
    expect(await screen.findByText('这个目录是空的。')).toBeTruthy()
    cleanup()

    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async () => {
        throw 'list failed'
      },
      on: () => () => undefined,
    }
    render(
      <I18nextProvider i18n={i18n}>
        <FileTreeBrowser project={project} />
      </I18nextProvider>,
    )
    expect(await screen.findByText('list failed')).toBeTruthy()
  })

  it('offers the same actions from the compact panel toolbar', async () => {
    const { request } = setup(
      [
        { path: '.env', name: '.env', kind: 'file', hidden: true },
        { path: 'notes.txt', name: 'notes.txt', kind: 'file', hidden: false },
      ],
      { variant: 'panel' },
    )
    expect(await screen.findByText('notes.txt')).toBeTruthy()
    // 面板里不再重复显示项目路径的底部状态栏。
    expect(screen.queryByText(project.path)).toBeNull()
    await userEvent.type(screen.getByLabelText('搜索文件'), 'zzz')
    expect(screen.queryByText('notes.txt')).toBeNull()
    // 搜索无结果时说“没有匹配”，而不是把目录误报成空的。
    expect(screen.getByText('没有匹配的文件。')).toBeTruthy()
    await userEvent.clear(screen.getByLabelText('搜索文件'))

    await userEvent.click(screen.getByRole('button', { name: '显示隐藏文件' }))
    expect(await screen.findByText('.env')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '隐藏隐藏文件' }))

    await userEvent.click(screen.getByRole('button', { name: /^新建文件$/ }))
    await userEvent.type(screen.getByLabelText('名称'), 'a.txt')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('a.txt')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '新建文件夹' }))
    await userEvent.type(screen.getByLabelText('名称'), 'docs')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('docs')).toBeTruthy()

    const lists = request.mock.calls.filter(([method]) => method === 'fs.list').length
    await userEvent.click(screen.getByRole('button', { name: '刷新文件树' }))
    expect(request.mock.calls.filter(([method]) => method === 'fs.list').length).toBeGreaterThan(
      lists,
    )
  })

  it('does not submit a new file name on Enter while the input method is composing', async () => {
    const { request } = setup([])
    await userEvent.click(screen.getByRole('button', { name: /^新建文件$/ }))
    const input = screen.getByLabelText('名称')
    await userEvent.type(input, 'a.txt')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(request).not.toHaveBeenCalledWith('fs.create', expect.anything())
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('validates empty names, reports Error action failures and cancels dialogs', async () => {
    const { request } = setup([
      { path: 'notes.txt', name: 'notes.txt', kind: 'file', hidden: false },
    ])
    const row = (await screen.findByText('notes.txt')).parentElement!

    await userEvent.click(screen.getByRole('button', { name: /^新建文件$/ }))
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(request).not.toHaveBeenCalledWith('fs.create', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    request.mockRejectedValueOnce(new Error('create failed'))
    await userEvent.click(screen.getByRole('button', { name: /^新建文件$/ }))
    await userEvent.type(screen.getByLabelText('名称'), 'broken.txt')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('create failed')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(within(row).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(request).not.toHaveBeenCalledWith('fs.rename', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(within(row).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.type(screen.getByLabelText('名称'), 'renamed.txt')
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('renamed.txt')).toBeTruthy()

    const renamedRow = screen.getByText('renamed.txt').parentElement!
    await userEvent.click(within(renamedRow).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    const confirm = screen.getByRole('dialog', { name: /删除/ })
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: /删除/ })).toBeNull()
  })

  it('decorates uncommitted files with Git status letters and ancestor folders with modified dots', async () => {
    const rawRequest = vi.fn(async (method: string) => {
      if (method === 'fs.list') {
        return {
          entries: [
            { path: 'src', name: 'src', kind: 'dir', hidden: false },
            { path: 'index.ts', name: 'index.ts', kind: 'file', hidden: false },
            { path: 'new.ts', name: 'new.ts', kind: 'file', hidden: false },
          ],
          truncated: false,
        }
      }
      if (method === 'project.gitWorkingStatus') {
        return {
          isRepo: true,
          currentBranch: 'main',
          working: { staged: 0, unstaged: 1, untracked: 2, total: 3 },
          files: [
            {
              path: 'src/deep/util.ts',
              kind: 'modify',
              code: 'M',
              staged: false,
              unstaged: true,
              untracked: false,
              added: 2,
              removed: 1,
            },
            {
              path: 'index.ts',
              kind: 'modify',
              code: 'M',
              staged: false,
              unstaged: true,
              untracked: false,
              added: 1,
              removed: 0,
            },
            {
              path: 'new.ts',
              kind: 'create',
              code: '?',
              staged: false,
              unstaged: false,
              untracked: true,
              added: 3,
              removed: 0,
            },
          ],
        }
      }
      return {}
    })
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => ({ ok: true, result: await rawRequest(method) }),
      on: () => () => undefined,
    }

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <FileTreeBrowser project={project} variant="panel" />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(container.querySelector('[data-git-dirty-dir]')).toBeTruthy()
      expect(container.querySelector('[data-git-status="M"]')?.textContent).toBe('M')
      expect(container.querySelector('[data-git-status="?"]')?.textContent).toBe('U')
    })
  })
  it('shows secondary folders as separate roots, filters them, and copies their absolute paths', async () => {
    const folder = '/work/extra'
    const virtualRoot = toFolderVirtualPath(folder)
    const virtualFile = toFolderVirtualPath(folder, 'note.txt')
    const { request } = setup(
      [...ENTRIES, { path: virtualFile, name: 'note.txt', kind: 'file', hidden: false }],
      { project: { ...project, folders: [folder] } },
    )
    await screen.findByText('extra')
    expect(screen.getByText('副目录')).toBeTruthy()
    await screen.findByText('note.txt')
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'fs.list',
        expect.objectContaining({ projectId: 'p1', path: virtualRoot, showHidden: false }),
      ),
    )
    const search = screen.getByLabelText('搜索文件')
    await userEvent.type(search, 'note')
    expect(screen.getByText('note.txt')).toBeTruthy()
    const row = screen.getByText('note.txt').closest('div')!
    await userEvent.click(within(row).getByRole('button', { name: '文件操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '复制路径' }))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('/work/extra/note.txt')
  })
  it('falls back to the folder path when the folder name is empty', async () => {
    setup([], { project: { ...project, folders: ['/'] } })
    await screen.findByText('/')
    expect(screen.getByText('副目录')).toBeTruthy()
  })
})
