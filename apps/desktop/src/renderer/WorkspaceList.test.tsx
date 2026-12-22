// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { DEFAULT_PROJECT_ID, type ProjectSummary, type SessionSummary } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { WorkspaceList, sortWorkspaceProjects } from './WorkspaceList.js'

const i18n = createI18n('zh-CN')

const project = (patch: Partial<ProjectSummary> = {}): ProjectSummary => ({
  projectId: 'p1',
  name: 'demo',
  path: '/work/demo',
  createdAt: 1,
  sessionCount: 1,
  lastUsedAt: 10,
  ...patch,
})

const session = (sessionId: string, title: string, projectPath = '/work/demo'): SessionSummary => ({
  sessionId,
  title,
  projectPath,
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
})

function setup(
  projects: ProjectSummary[],
  options: {
    withRefresh?: boolean
    onNewConversation?: (project: ProjectSummary) => void
    onSelectWorkspace?: (project: ProjectSummary) => void
    selectedProjectPath?: string
    openedProject?: ProjectSummary | undefined
    sessions?: SessionSummary[]
    activeSessionId?: string
    onSelectSession?: () => void
    showArchivedSessions?: boolean
  } = {},
) {
  const updateProject = vi.fn(async (_projectId: string, patch: Partial<ProjectSummary> = {}) =>
    project(patch),
  )
  const removeProject = vi.fn(async () => true)
  const addProjectFolder = vi.fn<
    (projectId: string, path: string) => Promise<ProjectSummary | undefined>
  >(async (_projectId, path) => project({ folders: [path] }))
  const removeProjectFolder = vi.fn<
    (projectId: string, path: string) => Promise<ProjectSummary | undefined>
  >(async () => project({ folders: [] }))
  const refreshProjects = vi.fn(async () => undefined)
  const openProject = vi.fn(async () => options.openedProject)
  const selectSession = vi.fn(async () => undefined)
  const setShowArchivedSessions = vi.fn(async () => undefined)
  const store = createStore<Record<string, unknown>>(() => ({
    projects,
    sessions: options.sessions,
    activeSessionId: options.activeSessionId,
    showArchivedSessions: options.showArchivedSessions ?? false,
    setShowArchivedSessions,
    updateProject,
    removeProject,
    addProjectFolder,
    removeProjectFolder,
    openProject,
    selectSession,
    ...(options.withRefresh === false ? {} : { refreshProjects }),
  })) as unknown as SessionStore
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>
        <WorkspaceList
          onNewConversation={options.onNewConversation}
          onSelectSession={options.onSelectSession}
          onSelectWorkspace={options.onSelectWorkspace}
          selectedProjectPath={options.selectedProjectPath}
        />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return {
    container: rendered.container,
    setShowArchivedSessions,
    updateProject,
    removeProject,
    addProjectFolder,
    removeProjectFolder,
    refreshProjects,
    openProject,
    selectSession,
  }
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('WorkspaceList', () => {
  it('uses an 18px system-colored folder icon and swaps open/closed variants', async () => {
    const { container } = setup([project({ path: '/work/src' })])
    const section = screen.getByRole('region', { name: '工作空间' })
    const icon = section.querySelector('[data-skin="mac"]')
    expect(icon).toBeTruthy()
    expect(icon?.className).toContain('size-[18px]')
    expect(icon?.getAttribute('data-expanded')).toBe('true')
    expect(container.querySelector('img')).toBeNull()

    await userEvent.click(within(section).getByRole('button', { name: 'demo 的会话' }))
    expect(section.querySelector('[data-skin="mac"]')?.getAttribute('data-expanded')).toBe('false')
  })

  it('uses the windows folder skin on Windows', () => {
    ;(window as { cairn?: unknown }).cairn = { windowControls: { platform: 'win32' } }
    const { container } = setup([project({ path: '/work/src' })])
    expect(container.querySelector('[data-skin="windows"]')).toBeTruthy()
    expect(container.querySelector('[data-skin="mac"]')).toBeNull()
  })

  it('sorts pinned first, archived last, then by activity', () => {
    const ordered = sortWorkspaceProjects([
      project({ projectId: 'old', name: 'old', lastUsedAt: 1 }),
      project({ projectId: 'archived', name: 'archived', archivedAt: 5, lastUsedAt: 99 }),
      project({ projectId: 'pinned', name: 'pinned', isPinned: true, lastUsedAt: 2 }),
      project({ projectId: 'new', name: 'new', lastUsedAt: 50 }),
    ])
    expect(ordered.map((item) => item.projectId)).toEqual(['pinned', 'new', 'old', 'archived'])
  })

  it('breaks activity ties by name and treats missing activity as zero', () => {
    const ordered = sortWorkspaceProjects([
      project({ projectId: 'b', name: 'beta', lastUsedAt: undefined }),
      project({ projectId: 'a', name: 'Alpha', lastUsedAt: undefined }),
    ])
    expect(ordered.map((item) => item.projectId)).toEqual(['a', 'b'])
  })

  it('renders rows and wires pin, rename, archive and browse actions', async () => {
    const { updateProject } = setup([project()])
    const section = screen.getByRole('region', { name: '工作空间' })
    expect(within(section).getByText('demo')).toBeTruthy()
    expect(screen.getByRole('button', { name: '工作空间操作' })).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '置顶工作空间' }))
    expect(updateProject).toHaveBeenCalledWith('p1', { pinned: true })

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const rename = screen.getByRole('dialog')
    expect(within(rename).getByText('重命名工作空间')).toBeTruthy()
    const name = within(rename).getByLabelText('名称')
    await userEvent.clear(name)
    await userEvent.type(name, 'renamed')
    await userEvent.click(within(rename).getByRole('button', { name: '保存' }))
    expect(updateProject).toHaveBeenCalledWith('p1', { name: 'renamed' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '归档' }))
    expect(updateProject).toHaveBeenCalledWith('p1', { archived: true })

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    expect(screen.queryByRole('menuitem', { name: '在文件树浏览' })).toBeNull()
  })

  it('grants and revokes project trust from the workspace menu', async () => {
    const granted = setup([project({ trustState: 'unknown' })])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '信任此项目' }))
    expect(granted.updateProject).toHaveBeenCalledWith('p1', { trustState: 'trusted' })
    cleanup()

    const revoked = setup([project({ trustState: 'trusted' })])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '撤销项目信任' }))
    expect(revoked.updateProject).toHaveBeenCalledWith('p1', { trustState: 'untrusted' })
  })

  it('shows the localized default name and hides archive and remove actions', async () => {
    const { updateProject } = setup([
      project({
        projectId: DEFAULT_PROJECT_ID,
        name: 'Default Project',
        path: '/app/default-project',
        isDefault: true,
      }),
    ])
    expect(screen.getByText('默认项目')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    expect(screen.getByRole('menuitem', { name: '置顶工作空间' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '重命名' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '归档' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '移除工作空间' })).toBeNull()

    await userEvent.click(screen.getByRole('menuitem', { name: '置顶工作空间' }))
    expect(updateProject).toHaveBeenCalledWith(DEFAULT_PROJECT_ID, { pinned: true })
  })

  it('shows archived state and removes a workspace after confirmation', async () => {
    const { removeProject } = setup([project({ archivedAt: 3 })], { showArchivedSessions: true })
    expect(screen.getByText('已归档')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '移除工作空间' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/移除工作空间/)).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '移除' }))
    expect(removeProject).toHaveBeenCalledWith('p1')
  })

  it('unpins, unarchives and reveals an existing workspace', async () => {
    const request = vi.fn(async () => ({ ok: true, result: {} }))
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request,
      on: () => () => undefined,
    }
    const { updateProject } = setup([project({ isPinned: true, archivedAt: 3 })], {
      showArchivedSessions: true,
    })
    expect(screen.getByLabelText('取消置顶')).toBeTruthy()
    expect(screen.getByText('已归档')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '取消置顶' }))
    expect(updateProject).toHaveBeenCalledWith('p1', { pinned: false })

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '取消归档' }))
    expect(updateProject).toHaveBeenCalledWith('p1', { archived: false })

    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '在资源管理器浏览' }))
    expect(request).toHaveBeenCalledWith('fs.reveal', { projectId: 'p1' }, undefined)
  })

  it('hides archived workspaces until the archive toggle is on', async () => {
    const { setShowArchivedSessions } = setup([
      project(),
      project({ projectId: 'archived', name: 'archived', archivedAt: 3 }),
    ])
    expect(screen.queryByText('archived')).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: '显示已归档内容' }))
    expect(setShowArchivedSessions).toHaveBeenCalledWith(true)
  })

  it('shows the empty state when no projects exist', () => {
    setup([], { withRefresh: false })
    expect(screen.getByText('还没有工作空间')).toBeTruthy()
  })

  it('collapses and expands the workspace section', async () => {
    setup([project()])
    expect(screen.getByText('demo')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '收起工作空间' }))
    expect(screen.queryByText('demo')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '展开工作空间' }))
    expect(screen.getByText('demo')).toBeTruthy()
  })

  it('nests a workspace session list and toggles it with the row', async () => {
    setup([project()], {
      sessions: [session('s1', '第一项'), session('s2', '第二项')],
    })
    expect(screen.getByText('第一项')).toBeTruthy()
    expect(screen.getByText('第二项')).toBeTruthy()

    const toggle = screen.getByRole('button', { name: 'demo 的会话' })
    expect(within(toggle).queryByText('2')).toBeNull()
    await userEvent.click(toggle)
    expect(screen.queryByText('第一项')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    await userEvent.click(toggle)
    expect(screen.getByText('第一项')).toBeTruthy()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('previews long workspace session lists and selects a session', async () => {
    const onSelectSession = vi.fn()
    const { selectSession } = setup([project()], {
      sessions: Array.from({ length: 10 }, (_, index) => session(`s${index}`, `会话 ${index}`)),
      onSelectSession,
    })
    expect(screen.getAllByRole('listitem')).toHaveLength(9)

    await userEvent.click(screen.getByRole('button', { name: '展开剩余 2 个' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(11)

    await userEvent.click(screen.getByRole('button', { name: /^会话 3/ }))
    expect(selectSession).toHaveBeenCalledWith('s3')
    expect(onSelectSession).toHaveBeenCalledOnce()
  })

  it('expands the workspace session list when the active session is past the preview', () => {
    setup([project()], {
      sessions: Array.from({ length: 10 }, (_, index) => session(`s${index}`, `会话 ${index}`)),
      activeSessionId: 's9',
    })
    expect(screen.getByRole('button', { name: /^会话 9/ }).getAttribute('aria-current')).toBe(
      'true',
    )
    expect(screen.queryByRole('button', { name: /展开剩余/ })).toBeNull()
  })

  it('collapses an expanded session list back to the preview', async () => {
    setup([project()], {
      sessions: Array.from({ length: 10 }, (_, index) => session(`s${index}`, `会话 ${index}`)),
    })
    await userEvent.click(screen.getByRole('button', { name: '展开剩余 2 个' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(11)
    // 原按钮消失后焦点交给新出现的「收起」。
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '收起' }))

    await userEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(9)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '展开剩余 2 个' }))
  })

  it('closes the rename dialog without saving the same name', async () => {
    const { updateProject } = setup([project()])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const rename = screen.getByRole('dialog')
    await userEvent.click(within(rename).getByRole('button', { name: '保存' }))
    expect(updateProject).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('does not submit a rename on Enter while the input method is composing', async () => {
    const { updateProject } = setup([project()])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const input = screen.getByLabelText('名称')
    await userEvent.clear(input)
    await userEvent.type(input, 'demo-2')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(updateProject).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('keeps the rename dialog open and reports a failed rename', async () => {
    const { updateProject } = setup([project()])
    updateProject.mockResolvedValueOnce(undefined as never)
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const rename = screen.getByRole('dialog')
    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.type(screen.getByLabelText('名称'), 'demo-2')
    await userEvent.click(within(rename).getByRole('button', { name: '保存' }))
    expect(await within(rename).findByRole('alert')).toBeTruthy()
    expect(updateProject).toHaveBeenCalledWith('p1', { name: 'demo-2' })
    // 失败时留住对话框，方便改名重试。
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('opens the create dialog and adds a local folder', async () => {
    const opened = project({ projectId: 'p2', name: 'other', path: '/work/other' })
    const { openProject } = setup([project()], { openedProject: opened })
    await userEvent.click(screen.getByRole('button', { name: '新建工作空间' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('新建工作空间')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: /打开本地文件夹/ })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: /克隆 Git 仓库/ })).toBeTruthy()

    await userEvent.click(within(dialog).getByRole('button', { name: /打开本地文件夹/ }))
    expect(openProject).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('clones a repository from the create dialog', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'project.pickDirectory') return { ok: true, result: { path: '/parent' } }
      if (method === 'project.clone') {
        return {
          ok: true,
          result: {
            project: project({ projectId: 'p2', name: 'repo', path: '/parent/repo' }),
          },
        }
      }
      return { ok: true, result: {} }
    })
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request,
      on: () => () => undefined,
    }
    const { refreshProjects } = setup([project()])
    await userEvent.click(screen.getByRole('button', { name: '新建工作空间' }))
    await userEvent.click(screen.getByRole('button', { name: /克隆 Git 仓库/ }))
    await userEvent.type(screen.getByLabelText('仓库地址'), 'https://github.com/owner/repo.git')
    expect((screen.getByLabelText('工作空间名称') as HTMLInputElement).value).toBe('repo')
    await userEvent.click(screen.getByRole('button', { name: '选择' }))
    expect(await screen.findByDisplayValue('/parent')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '克隆' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'project.clone',
        {
          remoteUrl: 'https://github.com/owner/repo.git',
          parentPath: '/parent',
          name: 'repo',
        },
        { timeoutMs: 0 },
      ),
    )
    await waitFor(() => expect(refreshProjects).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('starts a new conversation from the row pencil and hides it for archived workspaces', async () => {
    const onNewConversation = vi.fn()
    setup([project(), project({ projectId: 'archived', name: 'archived', archivedAt: 3 })], {
      onNewConversation,
    })
    const pencils = screen.getAllByRole('button', { name: '新建会话' })
    expect(pencils).toHaveLength(1)
    await userEvent.click(pencils[0]!)
    expect(onNewConversation).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1' }))
  })

  it('reserves width for both row actions so the pinned badge is not covered', () => {
    setup(
      [
        project({ isPinned: true }),
        project({ projectId: 'archived', name: 'archived', archivedAt: 3 }),
      ],
      {
        onNewConversation: vi.fn(),
        showArchivedSessions: true,
      },
    )
    const liveRow = screen.getByRole('button', { name: 'demo 的会话' })
    expect(liveRow.parentElement?.className).toContain('pr-14')
    expect(screen.getByLabelText('取消置顶')).toBeTruthy()

    const archivedRow = screen.getByRole('button', { name: 'archived 的会话' })
    expect(archivedRow.parentElement?.className).toContain('pr-7')
  })

  it('selects the workspace for the composer when the row is clicked', async () => {
    const onSelectWorkspace = vi.fn()
    const { container } = setup([project()], {
      onSelectWorkspace,
      selectedProjectPath: '/work/demo',
    })
    const row = screen.getByRole('button', { name: 'demo 的会话' })
    expect(row.getAttribute('aria-current')).toBe('true')
    expect(row.parentElement?.className).toContain('text-fg')
    expect(container.querySelector('.bg-accent-soft')).toBeNull()
    await userEvent.click(row)
    expect(onSelectWorkspace).toHaveBeenCalledWith(expect.objectContaining({ path: '/work/demo' }))
  })
  it('manages secondary folders from the workspace menu', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'project.pickDirectory') {
        return { ok: true, result: { path: '/work/extra' } }
      }
      return { ok: true, result: {} }
    })
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request,
      on: () => () => undefined,
    }
    const { addProjectFolder, removeProjectFolder } = setup([project({ folders: ['/work/extra'] })])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '管理副目录' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('/work/extra')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '添加文件夹' }))
    await waitFor(() => expect(addProjectFolder).toHaveBeenCalledWith('p1', '/work/extra'))
    expect(request).toHaveBeenCalledWith('project.pickDirectory', {}, { timeoutMs: 0 })
    await userEvent.click(within(dialog).getByRole('button', { name: '取消挂载 /work/extra' }))
    await waitFor(() => expect(removeProjectFolder).toHaveBeenCalledWith('p1', '/work/extra'))
  })
  it('handles folder picker cancel and folder action failures', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'project.pickDirectory') return { ok: true, result: {} }
      return { ok: true, result: {} }
    })
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request,
      on: () => () => undefined,
    }
    const { addProjectFolder, removeProjectFolder } = setup([project({ folders: ['/work/extra'] })])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '管理副目录' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '添加文件夹' }))
    expect(addProjectFolder).not.toHaveBeenCalled()

    request.mockImplementation(async (method: string) =>
      method === 'project.pickDirectory'
        ? { ok: true, result: { path: '/work/extra' } }
        : { ok: true, result: {} },
    )
    addProjectFolder.mockResolvedValueOnce(undefined)
    await userEvent.click(within(dialog).getByRole('button', { name: '添加文件夹' }))
    await waitFor(() => expect(within(dialog).getByText(/无法挂载该目录/)).toBeTruthy())
    removeProjectFolder.mockResolvedValueOnce(undefined)
    await userEvent.click(within(dialog).getByRole('button', { name: '取消挂载 /work/extra' }))
    await waitFor(() => expect(within(dialog).getByText('取消挂载失败，请重试。')).toBeTruthy())
  })
  it('shows an empty secondary-folder state for projects without folders', async () => {
    setup([project()])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '管理副目录' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('还没有挂载副目录。')).toBeTruthy()
  })
  it('closes rename without saving when the name is cleared', async () => {
    const { updateProject } = setup([project()])
    await userEvent.click(screen.getByRole('button', { name: '工作空间操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getByLabelText('名称')
    await userEvent.clear(input)
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(updateProject).not.toHaveBeenCalled()
  })
})
