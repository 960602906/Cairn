// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { RpcError } from '@cairn/protocol'
import { stripFatalGitReason, WorkspaceGitBar } from './WorkspaceGitBar.js'

const i18n = createI18n('zh-CN')

function installBridge(handler: (method: string, params: Record<string, unknown>) => unknown) {
  const request = vi.fn(handler)
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: async (method: string, params: Record<string, unknown>) => {
      try {
        return { ok: true, result: await request(method, params) }
      } catch (error) {
        if (error instanceof RpcError) return { ok: false, error: error.toInfo() }
        return { ok: false, error: { code: 'rpc.internal' } }
      }
    },
    on: () => () => undefined,
  }
  return request
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

function view(
  projectPath: string | undefined,
  props: Partial<Parameters<typeof WorkspaceGitBar>[0]> = {},
) {
  return (
    <I18nextProvider i18n={i18n}>
      <WorkspaceGitBar projectPath={projectPath} {...props} />
    </I18nextProvider>
  )
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

function expectNoStatusBesideChip(container: HTMLElement) {
  const group = container.querySelector('[role="group"][aria-label="工作空间与分支"]')
  expect(group).not.toBeNull()
  expect(group?.querySelector('[role="status"]')).toBeNull()
  expect(group?.querySelector('[role="alert"]')).toBeNull()
}

describe('stripFatalGitReason', () => {
  it('drops fatal and error prefixes from git stderr lines', () => {
    expect(stripFatalGitReason('fatal: no upstream')).toBe('no upstream')
    expect(stripFatalGitReason('Not possible to fast-forward, aborting.')).toBe(
      'Not possible to fast-forward, aborting.',
    )
    expect(stripFatalGitReason('fatal: Not possible to fast-forward, aborting.')).toBe(
      'Not possible to fast-forward, aborting.',
    )
  })
})

describe('WorkspaceGitBar', () => {
  it('lays out as a top-bar chip row without composer margin', () => {
    const { container } = render(view('/work/src', { onSelectProject: vi.fn() }))
    const group = container.querySelector('[role="group"]')
    expect(group?.className).toContain('no-drag')
    expect(group?.className).not.toContain('mb-1.5')
  })

  it('shows the workspace with its material folder icon in a new session', async () => {
    const { container } = render(view('/work/src', { onSelectProject: vi.fn() }))

    expect(screen.getByLabelText('工作空间：src')).toBeTruthy()
    // 图标映射在首次渲染之后异步加载，首帧是通用目录图标。
    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe('./folder-src.svg'),
    )
  })

  it('renders nothing in a chat when the folder is not a Git repository', async () => {
    const request = installBridge(async () => ({}))
    const { container } = render(view('/work/src'))

    await waitFor(() => expect(request).toHaveBeenCalledOnce())
    expect(container.firstChild).toBeNull()
  })

  it('shows the workspace name and its current branch in a new session', async () => {
    const request = installBridge(async () => ({
      branch: 'main',
      branches: ['main', 'feature/x'],
    }))
    render(view('/work/demo', { onSelectProject: vi.fn() }))

    expect(screen.getByLabelText('工作空间：demo')).toBeTruthy()
    expect(screen.getByText('demo')).toBeTruthy()
    expect(await screen.findByLabelText('当前分支：main')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('project.gitInfo', { path: '/work/demo' })
  })

  it('renders only the branch in a chat', async () => {
    installBridge(async () => ({ branch: 'main', branches: ['main', 'dev'] }))
    render(view('/work/demo'))

    expect(await screen.findByLabelText('当前分支：main')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^工作空间/ })).toBeNull()
  })

  it('renders nothing without a project directory', () => {
    const request = installBridge(async () => ({ branch: 'main' }))
    const { container } = render(view(undefined))

    expect(container.firstChild).toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  it('keeps the workspace when the branch cannot be read', async () => {
    const request = installBridge(async () => {
      throw new Error('not a repository')
    })
    render(view('/work/demo', { onSelectProject: vi.fn() }))

    expect(screen.getByLabelText('工作空间：demo')).toBeTruthy()
    expect(request).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.queryByLabelText(/^当前分支/)).toBeNull())
    expect(screen.getByLabelText('工作空间：demo')).toBeTruthy()
  })

  it('still shows the workspace when the main bridge is unavailable', () => {
    render(view('/work/demo', { onSelectProject: vi.fn() }))

    expect(screen.getByLabelText('工作空间：demo')).toBeTruthy()
    expect(screen.queryByLabelText(/^当前分支/)).toBeNull()
  })

  it('refreshes the branch when the window regains focus', async () => {
    const request = installBridge(async () => ({ branch: 'main' }))
    render(view('/work/demo'))
    expect(await screen.findByLabelText('当前分支：main')).toBeTruthy()

    request.mockResolvedValueOnce({ branch: 'feature/git-bar' })
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(await screen.findByLabelText('当前分支：feature/git-bar')).toBeTruthy()
    expect(screen.queryByLabelText('当前分支：main')).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('ignores a response for a previous directory', async () => {
    const first = deferred<{ branch?: string }>()
    const second = deferred<{ branch?: string }>()
    installBridge((_method, params) =>
      params['path'] === '/work/first' ? first.promise : second.promise,
    )
    const rendered = render(view('/work/first'))
    rendered.rerender(view('/work/other'))

    await act(async () => second.resolve({ branch: 'second' }))
    expect(await screen.findByLabelText('当前分支：second')).toBeTruthy()

    await act(async () => first.resolve({ branch: 'first' }))
    expect(screen.queryByLabelText('当前分支：first')).toBeNull()
  })

  it('switches to another local branch from the branch menu', async () => {
    const request = installBridge(async (method, params) => {
      if (method === 'project.gitCheckout') return { branch: params['branch'] }
      return { branch: 'main', branches: ['main', 'feature/x'] }
    })
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'feature/x' }))

    expect(await screen.findByLabelText('当前分支：feature/x')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('project.gitCheckout', {
      path: '/work/demo',
      branch: 'feature/x',
    })
  })

  it('shows the Git reason when switching branches fails', async () => {
    installBridge(async (method) => {
      if (method === 'project.gitCheckout') {
        throw new RpcError('project.checkout_failed', { reason: 'Aborting' })
      }
      return { branch: 'main', branches: ['main', 'dirty'] }
    })
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'dirty' }))

    expect((await screen.findByRole('alert')).textContent).toContain('切换分支失败：Aborting')
    expect(screen.getByLabelText('当前分支：main')).toBeTruthy()
  })

  it.each([
    ['github', 'github.com', '远端：github.com'],
    ['gitee', 'gitee.com', '远端：gitee.com'],
    ['git', undefined, '远端：Git'],
  ])('shows the %s remote logo in the branch menu', async (remote, host, name) => {
    installBridge(async () => ({
      branch: 'main',
      branches: ['main'],
      remote,
      ...(host === undefined ? {} : { remoteHost: host }),
    }))
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    expect(await screen.findByRole('img', { name })).toBeTruthy()
  })

  it('falls back to the current branch when the branch list is missing', async () => {
    installBridge(async () => ({ branch: 'main' }))
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    expect(await screen.findByRole('menuitem', { name: 'main' })).toBeTruthy()
  })

  it('does nothing when the bridge disappears before switching', async () => {
    const request = installBridge(async () => ({ branch: 'main', branches: ['main', 'dev'] }))
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')
    delete (window as { cairn?: unknown }).cairn

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'dev' }))

    expect(request).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('当前分支：main')).toBeTruthy()
  })

  it('shows a generic message for an unexpected switch failure', async () => {
    installBridge(async () => ({ branch: 'main', branches: ['main', 'dev'] }))
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')
    ;(window as { cairn?: { request?: unknown } }).cairn!.request = async () => {
      throw new Error('boom')
    }

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'dev' }))

    expect((await screen.findByRole('alert')).textContent).toContain('切换分支失败')
    expect(screen.getByLabelText('当前分支：main')).toBeTruthy()
  })

  it('creates a branch from the branch menu and switches to it', async () => {
    const request = installBridge(async (method, params) => {
      if (method === 'project.gitCreateBranch') {
        return { branch: params['branch'], branches: ['main', String(params['branch'])] }
      }
      return { branch: 'main', branches: ['main'] }
    })
    const { container } = render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '新建分支' }))
    await userEvent.type(await screen.findByLabelText('分支名称'), 'feature/login')
    await userEvent.click(screen.getByRole('button', { name: '新建并切换' }))

    expect(await screen.findByLabelText('当前分支：feature/login')).toBeTruthy()
    expectNoStatusBesideChip(container)
    expect(request).toHaveBeenCalledWith('project.gitCreateBranch', {
      path: '/work/demo',
      branch: 'feature/login',
    })
  })

  it('shows the Git reason inside the new-branch dialog when it fails', async () => {
    installBridge(async (method) => {
      if (method === 'project.gitCreateBranch') {
        throw new RpcError('project.branch_create_failed', {
          reason: "fatal: a branch named 'main' already exists",
        })
      }
      return { branch: 'main', branches: ['main'] }
    })
    render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '新建分支' }))
    await userEvent.type(await screen.findByLabelText('分支名称'), 'main')
    await userEvent.click(screen.getByRole('button', { name: '新建并切换' }))

    expect((await screen.findByRole('alert')).textContent).toContain(
      "新建分支失败：fatal: a branch named 'main' already exists",
    )
    expect(screen.getByLabelText('当前分支：main')).toBeTruthy()
  })

  it('keeps the menu open while pulling and shows progress inside the menu', async () => {
    const pull = deferred<{ branch: string; branches: string[] }>()
    installBridge(async (method) => {
      if (method === 'project.gitPull') return pull.promise
      return { branch: 'main', branches: ['main'] }
    })
    const { container } = render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '拉取' }))

    expect(await screen.findByRole('menu')).toBeTruthy()
    expect(await screen.findByText('正在拉取…')).toBeTruthy()
    expectNoStatusBesideChip(container)

    await act(async () => pull.resolve({ branch: 'main', branches: ['main'] }))
    expect(await screen.findByText('已是最新')).toBeTruthy()
    expectNoStatusBesideChip(container)
  })

  it('pulls the current branch and reports success in the menu header', async () => {
    const request = installBridge(async (method) => {
      if (method === 'project.gitPull') return { branch: 'main', branches: ['main'] }
      return { branch: 'main', branches: ['main'] }
    })
    const { container } = render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '拉取' }))

    expect(await screen.findByText('已是最新')).toBeTruthy()
    expect(screen.getByRole('menu')).toBeTruthy()
    expectNoStatusBesideChip(container)
    expect(request).toHaveBeenCalledWith('project.gitPull', { path: '/work/demo' })
  })

  it('shows the Git reason in the menu when pulling fails', async () => {
    installBridge(async (method) => {
      if (method === 'project.gitPull') {
        throw new RpcError('project.pull_failed', {
          reason: 'fatal: Not possible to fast-forward, aborting.',
        })
      }
      return { branch: 'main', branches: ['main'] }
    })
    const { container } = render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '拉取' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('拉取失败：Not possible to fast-forward, aborting.')
    expect(alert.textContent).not.toContain('fatal:')
    expect(screen.getByRole('menu')).toBeTruthy()
    expectNoStatusBesideChip(container)
  })

  it('pushes the current branch and reports success inside the menu', async () => {
    const request = installBridge(async (method) => {
      if (method === 'project.gitPush') return { branch: 'main', branches: ['main'] }
      return { branch: 'main', branches: ['main'] }
    })
    const { container } = render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '推送' }))

    expect(await screen.findByText('已推送')).toBeTruthy()
    expect(screen.getByRole('menu')).toBeTruthy()
    expectNoStatusBesideChip(container)
    expect(request).toHaveBeenCalledWith('project.gitPush', { path: '/work/demo' })
  })

  it('shows push failure in the menu and strips the fatal prefix', async () => {
    installBridge(async (method) => {
      if (method === 'project.gitPush') {
        throw new RpcError('project.push_failed', { reason: 'fatal: no upstream' })
      }
      return { branch: 'main', branches: ['main'] }
    })
    const { container } = render(view('/work/demo'))
    await screen.findByLabelText('当前分支：main')

    await userEvent.click(screen.getByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '推送' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('推送失败：no upstream')
    expect(alert.textContent).not.toContain('fatal:')
    expectNoStatusBesideChip(container)
  })

  it('switches the workspace and opens a folder from the directory menu', async () => {
    const onSelectProject = vi.fn()
    const onOpenFolder = vi.fn()
    render(
      view('/work/demo', {
        projects: [
          { projectId: 'p1', name: 'demo', path: '/work/demo', createdAt: 1 },
          { projectId: 'p2', name: 'other', path: '/work/other', createdAt: 2 },
        ],
        onSelectProject,
        onOpenFolder,
      }),
    )

    await userEvent.click(screen.getByLabelText('工作空间：demo'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'other' }))
    expect(onSelectProject).toHaveBeenCalledWith('/work/other')

    await userEvent.click(screen.getByLabelText('工作空间：demo'))
    await userEvent.click(await screen.findByRole('menuitem', { name: '选择文件夹…' }))
    expect(onOpenFolder).toHaveBeenCalledOnce()
  })

  it('hands focus to the given target after choosing a workspace or branch', async () => {
    installBridge(async (method, params) => {
      if (method === 'project.gitCheckout') return { branch: params['branch'] }
      return { branch: 'main', branches: ['main', 'feature/x'] }
    })
    const onSelectProject = vi.fn()
    const returnFocus = vi.fn()
    render(
      view('/work/demo', {
        projects: [
          { projectId: 'p1', name: 'demo', path: '/work/demo', createdAt: 1 },
          { projectId: 'p2', name: 'other', path: '/work/other', createdAt: 2 },
        ],
        onSelectProject,
        returnFocus,
      }),
    )

    await userEvent.click(await screen.findByLabelText('当前分支：main'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'feature/x' }))
    await waitFor(() => expect(returnFocus).toHaveBeenCalledTimes(1))

    await userEvent.click(screen.getByLabelText('工作空间：demo'))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'other' }))
    expect(onSelectProject).toHaveBeenCalledWith('/work/other')
    await waitFor(() => expect(returnFocus).toHaveBeenCalledTimes(2))

    await userEvent.click(screen.getByLabelText('工作空间：demo'))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(returnFocus).toHaveBeenCalledTimes(3))
  })

  it('offers the folder dialog before a workspace is chosen', async () => {
    const onSelectProject = vi.fn()
    const onOpenFolder = vi.fn()
    render(view(undefined, { projects: [], onSelectProject, onOpenFolder }))

    await userEvent.click(screen.getByRole('button', { name: '选择工作空间' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: '选择文件夹…' }))
    expect(onOpenFolder).toHaveBeenCalledOnce()
    expect(onSelectProject).not.toHaveBeenCalled()
  })
})
