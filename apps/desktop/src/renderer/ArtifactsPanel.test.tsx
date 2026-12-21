// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { ArtifactViewer, formatArtifactBytes } from './ArtifactViewer.js'
import { ArtifactsPanel } from './ArtifactsPanel.js'

const i18n = createI18n('zh-CN')

const sessionView: SessionView = {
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
  delegations: [
    {
      childRunId: 'r-sub',
      parentRunId: 'r-root',
      agent: { id: 'builtin.explorer', version: 1 },
      task: '调研架构',
      workspace: 'shared',
      workspacePath: '/work/demo',
      turnId: 't1',
      createdAt: 2,
      completed: undefined,
    },
  ],
}

function installBridge(
  handler: (method: string, params: unknown) => unknown,
  options: {
    readonly on?: (name: string, listener: (data: unknown) => void) => () => void
  } = {},
) {
  const request = vi.fn(async (method: string, params: unknown) => {
    try {
      return { ok: true, result: await handler(method, params) }
    } catch (error) {
      const info = error as { code?: string; params?: Record<string, string | number | boolean> }
      return {
        ok: false,
        error: {
          code: info.code ?? 'artifact.conflict',
          ...(info.params === undefined ? {} : { params: info.params }),
        },
      }
    }
  })
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request,
    on: options.on ?? (() => () => undefined),
  }
  return request
}

/** 桥的请求函数本身抛错（而不是返回 `{ ok: false }`），用于覆盖非 RpcError 的错误显示。 */
function installThrowingBridge(error: unknown) {
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: async () => {
      throw error
    },
    on: () => () => undefined,
  }
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('ArtifactsPanel & ArtifactViewer', () => {
  it('renders grouped agent outputs and user attachments, and supports preview, rename, delete, and save to project', async () => {
    const onOpenFile = vi.fn()
    const onFileRenamed = vi.fn()
    const onFileDeleted = vi.fn()
    let items = [
      {
        path: 'plan.md',
        name: 'plan.md',
        size: 512,
        mimeType: 'text/markdown',
        updatedAt: 20,
        source: 'plan' as const,
      },
      {
        path: 'report.md',
        name: 'report.md',
        size: 2048,
        mimeType: 'text/markdown',
        updatedAt: 19,
        source: 'tool' as const,
      },
      {
        path: 'runs/r-sub/notes.txt',
        name: 'notes.txt',
        size: 120,
        mimeType: 'text/plain',
        updatedAt: 18,
        source: 'command' as const,
        runId: 'r-sub',
      },
    ]

    const request = installBridge((method, params) => {
      if (method === 'artifact.list') {
        return {
          artifacts: items,
          attachments: [
            {
              blobRef: 'b'.repeat(64),
              name: 'image-1.png',
              mimeType: 'image/png',
              size: 1024,
              kind: 'image',
              messageId: 'm1',
              createdAt: 10,
            },
          ],
        }
      }
      if (method === 'attachment.read') {
        return { data: 'iVBORw0KGgo=' }
      }
      if (method === 'artifact.rename') {
        const p = params as { from: string; to: string }
        items = items.map((i) =>
          i.path === p.from ? { ...i, path: p.to, name: p.to.split('/').at(-1)! } : i,
        )
        return { path: p.to }
      }
      if (method === 'artifact.delete') {
        const p = params as { path: string }
        items = items.filter((i) => i.path !== p.path)
        return {}
      }
      if (method === 'artifact.saveToProject') {
        const p = params as { targetPath: string }
        return { path: p.targetPath }
      }
      return {}
    })

    render(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s1"
          view={sessionView}
          status="idle"
          active
          onOpenFile={onOpenFile}
          onFileRenamed={onFileRenamed}
          onFileDeleted={onFileDeleted}
          selectedPlanId={undefined}
          selectedChangeSetId={undefined}
          selectedRunId={undefined}
          onOpenPanel={vi.fn()}
        />
      </I18nextProvider>,
    )

    expect(await screen.findByText('plan.md')).toBeTruthy()
    expect(screen.getByText('计划快照')).toBeTruthy()
    expect(screen.getByText('命令生成')).toBeTruthy()
    expect(screen.getByText('子运行 · 调研架构')).toBeTruthy()
    expect(screen.getByText('image-1.png')).toBeTruthy()

    await userEvent.click(screen.getByText('report.md'))
    expect(onOpenFile).toHaveBeenCalledWith('@artifacts/report.md')

    // Rename report.md -> summary.md
    const reportRow = screen.getByText('report.md').closest('li')!
    await userEvent.click(within(reportRow).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const renameInput = screen.getByLabelText('新名称或子路径')
    await userEvent.clear(renameInput)
    await userEvent.type(renameInput, 'summary.md')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    await waitFor(() => {
      expect(onFileRenamed).toHaveBeenCalledWith('@artifacts/report.md', '@artifacts/summary.md')
    })

    // Save summary.md to project
    const summaryRow = (await screen.findByText('summary.md')).closest('li')!
    await userEvent.click(within(summaryRow).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '保存到项目…' }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('已保存到 summary.md')).toBeTruthy()

    // Delete summary.md
    await userEvent.click(within(summaryRow).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => {
      expect(onFileDeleted).toHaveBeenCalledWith('@artifacts/summary.md')
    })

    expect(request).toHaveBeenCalledWith(
      'artifact.saveToProject',
      { sessionId: 's1', path: 'summary.md', targetPath: 'summary.md' },
      undefined,
    )
  })

  it('renders markdown preview/source toggle and binary external open in ArtifactViewer', async () => {
    const request = installBridge((method, params) => {
      if (method === 'artifact.read') {
        const p = params as { path: string }
        if (p.path === 'guide.md') {
          return {
            content: {
              kind: 'text',
              text: '# Guide Heading\n\nBody paragraph.',
              mimeType: 'text/markdown',
              size: 32,
            },
          }
        }
        return {
          content: {
            kind: 'other',
            mimeType: 'application/pdf',
            size: 4096,
          },
        }
      }
      return {}
    })

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <ArtifactViewer sessionId="s1" path="guide.md" view={sessionView} />
      </I18nextProvider>,
    )

    expect(await screen.findByRole('heading', { name: 'Guide Heading' })).toBeTruthy()
    await userEvent.click(screen.getByRole('radio', { name: '源码' }))
    expect(await screen.findByText(/Body paragraph/)).toBeTruthy()

    rerender(
      <I18nextProvider i18n={i18n}>
        <ArtifactViewer sessionId="s1" path="doc.pdf" view={sessionView} />
      </I18nextProvider>,
    )
    const openButtons = await screen.findAllByRole('button', { name: '用系统应用打开' })
    await userEvent.click(openButtons[openButtons.length - 1]!)
    expect(request).toHaveBeenCalledWith(
      'artifact.openExternal',
      { sessionId: 's1', path: 'doc.pdf' },
      undefined,
    )
  })
})

const PANEL_PROPS = {
  status: 'idle' as const,
  selectedPlanId: undefined,
  selectedChangeSetId: undefined,
  selectedRunId: undefined,
  onOpenPanel: vi.fn(),
}

function renderPanel(
  props: {
    readonly sessionId?: string
    readonly active?: boolean
    readonly view?: SessionView | undefined
  } = {},
) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ArtifactsPanel
        sessionId={props.sessionId ?? 's1'}
        view={props.view ?? sessionView}
        active={props.active ?? true}
        onOpenFile={vi.fn()}
        onFileRenamed={vi.fn()}
        onFileDeleted={vi.fn()}
        {...PANEL_PROPS}
      />
    </I18nextProvider>,
  )
}

function renderViewer(path: string, view: SessionView | undefined = sessionView) {
  return (
    <I18nextProvider i18n={i18n}>
      <ArtifactViewer sessionId="s1" path={path} view={view} />
    </I18nextProvider>
  )
}

describe('ArtifactsPanel states and actions', () => {
  it('skips watch setup without a session id', () => {
    const request = installBridge(() => ({ artifacts: [], attachments: [] }))
    renderPanel({ sessionId: '', active: true })
    expect(request.mock.calls.filter((call) => call[0] === 'artifact.list')).toHaveLength(0)
  })

  it('does not enable directory watching while inactive', () => {
    const request = installBridge(() => ({ artifacts: [], attachments: [] }))
    renderPanel({ active: false })
    expect(
      request.mock.calls.filter(
        (call) => call[0] === 'artifact.list' && (call[1] as { watch?: boolean }).watch === true,
      ),
    ).toHaveLength(0)
  })

  it('shows loading and empty states without a bridge or session', async () => {
    delete (window as { cairn?: unknown }).cairn
    const { rerender } = renderPanel({ sessionId: '', active: true })
    expect(screen.getByText('正在读取产物…')).toBeTruthy()

    // 有会话但没有桥：结束 loading，显示空状态
    rerender(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s1"
          view={sessionView}
          active
          onOpenFile={vi.fn()}
          onFileRenamed={vi.fn()}
          onFileDeleted={vi.fn()}
          {...PANEL_PROPS}
        />
      </I18nextProvider>,
    )
    await waitFor(() => expect(screen.getByText(/本会话还没有产物/)).toBeTruthy())

    // 有桥但列表为空：同样是空状态；产物变化通过推送重新拉取
    const changedListeners: Array<(data: unknown) => void> = []
    const request = installBridge(() => ({ artifacts: [], attachments: [] }), {
      on: (name, listener) => {
        if (name === 'artifact.changed') changedListeners.push(listener)
        return () => undefined
      },
    })
    rerender(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s2"
          view={sessionView}
          active
          onOpenFile={vi.fn()}
          onFileRenamed={vi.fn()}
          onFileDeleted={vi.fn()}
          {...PANEL_PROPS}
        />
      </I18nextProvider>,
    )
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'artifact.list',
        { sessionId: 's2', watch: true },
        undefined,
      ),
    )
    const listCalls = request.mock.calls.filter((call) => call[0] === 'artifact.list').length
    changedListeners[0]!({ sessionId: 's2' })
    await waitFor(() =>
      expect(
        request.mock.calls.filter((call) => call[0] === 'artifact.list').length,
      ).toBeGreaterThan(listCalls),
    )

    // 只有附件（没有会话视图）时：产出为空提示，附件仍然展示
    installBridge((method) => {
      if (method === 'artifact.list') {
        return {
          artifacts: [],
          attachments: [
            {
              blobRef: 'a'.repeat(64),
              name: 'doc.pdf',
              mimeType: 'application/pdf',
              size: 0,
              kind: 'file',
              messageId: 'm1',
              createdAt: 1,
            },
          ],
        }
      }
      return {}
    })
    rerender(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s2a"
          view={undefined}
          active
          onOpenFile={vi.fn()}
          onFileRenamed={vi.fn()}
          onFileDeleted={vi.fn()}
          {...PANEL_PROPS}
        />
      </I18nextProvider>,
    )
    expect(await screen.findByText('暂无 Agent 产出')).toBeTruthy()
    expect(screen.getByText('doc.pdf')).toBeTruthy()

    // 非活动面板不发请求
    const idleRequest = installBridge(() => ({ artifacts: [], attachments: [] }))
    rerender(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s3"
          view={sessionView}
          active={false}
          onOpenFile={vi.fn()}
          onFileRenamed={vi.fn()}
          onFileDeleted={vi.fn()}
          {...PANEL_PROPS}
        />
      </I18nextProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(idleRequest).not.toHaveBeenCalled()

    // 没有桥时查看器也不会卡在 loading
    delete (window as { cairn?: unknown }).cairn
    rerender(renderViewer('a.txt'))
    await waitFor(() => expect(screen.queryByText('正在读取产物…')).toBeNull())
  })

  it('groups sub-run outputs, labels attachments, and runs row actions', async () => {
    const onOpenFile = vi.fn()
    const artifacts = [
      {
        path: 'plan.md',
        name: 'plan.md',
        size: 512,
        mimeType: 'text/markdown',
        updatedAt: 20,
        source: 'plan' as const,
      },
      {
        path: 'out.txt',
        name: 'out.txt',
        size: 0,
        mimeType: 'text/plain',
        updatedAt: 19,
        source: 'command' as const,
      },
      {
        path: 'runs/r-sub/deep.txt',
        name: 'deep.txt',
        size: 9,
        mimeType: 'text/plain',
        updatedAt: 18,
        source: 'tool' as const,
        runId: 'r-sub',
      },
      {
        path: 'runs/r-blank/b.txt',
        name: 'b.txt',
        size: 1,
        mimeType: 'text/plain',
        updatedAt: 17,
        source: 'tool' as const,
        runId: 'r-blank',
      },
      {
        path: 'runs/r-missing/c.txt',
        name: 'c.txt',
        size: 1,
        mimeType: 'text/plain',
        updatedAt: 16,
        source: 'tool' as const,
        runId: 'r-missing',
      },
    ]
    const attachments = [
      {
        blobRef: 'a'.repeat(64),
        name: 'shot.png',
        mimeType: 'image/png',
        size: 1024,
        kind: 'image' as const,
        messageId: 'm1',
        createdAt: 5,
      },
      {
        blobRef: 'b'.repeat(64),
        name: 'doc.pdf',
        mimeType: 'application/pdf',
        size: 0,
        kind: 'file' as const,
        messageId: 'm2',
        createdAt: 6,
      },
      {
        blobRef: 'c'.repeat(64),
        name: 'x.bin',
        mimeType: 'application/octet-stream',
        size: 8,
        kind: 'file' as const,
        messageId: 'm9',
        createdAt: 7,
      },
      {
        blobRef: 'd'.repeat(64),
        name: 'bad.png',
        mimeType: 'image/png',
        size: 10,
        kind: 'image' as const,
        messageId: 'm1',
        createdAt: 8,
      },
    ]
    const request = installBridge((method, params) => {
      if (method === 'artifact.list') return { artifacts, attachments }
      if (method === 'attachment.read') {
        const p = params as { blobRef: string }
        if (p.blobRef === 'd'.repeat(64)) throw new Error('gone')
        return { data: 'iVBORw0KGgo=' }
      }
      if (method === 'artifact.rename' || method === 'artifact.saveToProject') {
        return {
          path:
            (params as { to?: string; targetPath?: string }).to ??
            (params as { targetPath?: string }).targetPath,
        }
      }
      return {}
    })
    const longTask = '这是一个非常非常长的委派任务标题需要截断显示的子运行任务，再多写一些文字'
    const view: SessionView = {
      ...sessionView,
      delegations: [
        { ...sessionView.delegations![0]!, childRunId: 'r-sub', task: longTask },
        {
          ...sessionView.delegations![0]!,
          childRunId: 'r-blank',
          task: '   ',
          agent: { id: 'builtin.helper', version: 1 },
        },
      ],
    }
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s1"
          view={view}
          active
          onOpenFile={onOpenFile}
          onFileRenamed={vi.fn()}
          onFileDeleted={vi.fn()}
          {...PANEL_PROPS}
        />
      </I18nextProvider>,
    )
    await screen.findByText('plan.md')
    // 根产物与子运行分组标题
    expect(screen.getByText('主会话')).toBeTruthy()
    const subrunHeadings = screen.getAllByText(/^子运行 · /).map((el) => el.textContent)
    expect(subrunHeadings.some((heading) => heading?.endsWith('…'))).toBe(true)
    expect(subrunHeadings).toContain('子运行 · builtin.helper')
    expect(subrunHeadings).toContain('子运行 · r-missin')
    // 子运行内的路径去掉 runs/<id>/ 前缀
    expect(screen.getByText('deep.txt')).toBeTruthy()
    // 计划快照与命令生成的徽标
    expect(screen.getByText('计划快照')).toBeTruthy()
    expect(screen.getByText('命令生成')).toBeTruthy()
    // 图片缩略图加载成功只显示一次；失败的保留占位图标
    await waitFor(() => expect(document.querySelectorAll('img[aria-hidden]')).toHaveLength(1))
    expect(screen.getByText('8 B')).toBeTruthy()

    // 定位到消息：存在的消息滚动过去，不存在的忽略
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    const scrolled = vi.fn()
    scroller.scrollTo = scrolled
    const target = document.createElement('div')
    target.dataset.messageId = 'm1'
    const scrollIntoView = vi.fn()
    target.scrollIntoView = scrollIntoView
    scroller.append(target)
    document.body.append(scroller)
    const jumps = screen.getAllByTitle('定位到消息')
    await userEvent.click(jumps[0]!)
    expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    expect(scrollIntoView).not.toHaveBeenCalled()
    await userEvent.click(jumps[2]!)
    expect(scrolled).toHaveBeenCalledTimes(1)
    scroller.remove()

    // 打开产物目录
    await userEvent.click(screen.getByRole('button', { name: '打开产物目录' }))
    expect(request).toHaveBeenCalledWith('artifact.reveal', { sessionId: 's1' }, undefined)

    // 行菜单：预览、系统打开、定位
    const row = screen.getByText('out.txt').closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '预览' }))
    expect(onOpenFile).toHaveBeenCalledWith('@artifacts/out.txt')
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '用系统应用打开' }))
    expect(request).toHaveBeenCalledWith(
      'artifact.openExternal',
      { sessionId: 's1', path: 'out.txt' },
      undefined,
    )
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '在资源管理器显示' }))
    expect(request).toHaveBeenCalledWith(
      'artifact.reveal',
      { sessionId: 's1', path: 'out.txt' },
      undefined,
    )

    // plan.md 不能重命名
    const planRow = screen.getByText('plan.md').closest('li')!
    await userEvent.click(within(planRow).getByRole('button', { name: '产物操作' }))
    expect(screen.queryByRole('menuitem', { name: '重命名' })).toBeNull()
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // 保存到项目：空路径不提交；回车提交默认名称
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '保存到项目…' }))
    const saveInput = screen.getByLabelText('项目内相对路径') as HTMLInputElement
    expect(saveInput.value).toBe('out.txt')
    await userEvent.clear(saveInput)
    request.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(request).not.toHaveBeenCalledWith('artifact.saveToProject', expect.anything(), undefined)
    await userEvent.type(saveInput, 'exports/out.txt')
    fireEvent.keyDown(saveInput, { key: 'Enter' })
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'artifact.saveToProject',
        { sessionId: 's1', path: 'out.txt', targetPath: 'exports/out.txt' },
        undefined,
      ),
    )
    expect(await screen.findByText('已保存到 exports/out.txt')).toBeTruthy()

    // 组合输入时的回车不提交；取消关闭保存对话框
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '保存到项目…' }))
    const composingInput = screen.getByLabelText('项目内相对路径')
    request.mockClear()
    fireEvent.keyDown(composingInput, { key: 'Enter', isComposing: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(request).not.toHaveBeenCalledWith('artifact.saveToProject', expect.anything(), undefined)
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // 重命名：取消关闭；值没变或为空都不提交；回车提交新名称
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const renameInput = screen.getByLabelText('新名称或子路径') as HTMLInputElement
    expect(renameInput.value).toBe('out.txt')
    request.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(request).not.toHaveBeenCalledWith('artifact.rename', expect.anything(), undefined)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 清空后确定：同样不提交，直接关闭
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const renameInput2 = screen.getByLabelText('新名称或子路径')
    await userEvent.clear(renameInput2)
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    expect(request).not.toHaveBeenCalledWith('artifact.rename', expect.anything(), undefined)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 输入新名称后回车提交
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    const renameInput3 = screen.getByLabelText('新名称或子路径')
    await userEvent.clear(renameInput3)
    await userEvent.type(renameInput3, 'renamed.txt')
    fireEvent.keyDown(renameInput3, { key: 'Enter' })
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'artifact.rename',
        { sessionId: 's1', from: 'out.txt', to: 'renamed.txt' },
        undefined,
      ),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 删除：确认后提交
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '删除' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'artifact.delete',
        { sessionId: 's1', path: 'out.txt' },
        undefined,
      ),
    )

    // 没有项目时不能保存到项目
    rerender(
      <I18nextProvider i18n={i18n}>
        <ArtifactsPanel
          sessionId="s1"
          view={{ ...view, info: undefined }}
          active
          onOpenFile={onOpenFile}
          onFileRenamed={vi.fn()}
          onFileDeleted={vi.fn()}
          {...PANEL_PROPS}
        />
      </I18nextProvider>,
    )
    await screen.findByText('plan.md')
    const planRow2 = screen.getByText('plan.md').closest('li')!
    await userEvent.click(within(planRow2).getByRole('button', { name: '产物操作' }))
    expect(screen.queryByRole('menuitem', { name: '保存到项目…' })).toBeNull()
  })

  it('shows list and action errors and closes dialogs', async () => {
    // RpcError（带 params）：翻译后的文案
    installBridge((method) => {
      if (method === 'artifact.list') {
        throw Object.assign(new Error('x'), { code: 'artifact.failed', params: { path: 'a' } })
      }
      return {}
    })
    const { rerender } = renderPanel()
    const rerenderWithSession = (sessionId: string) => {
      rerender(
        <I18nextProvider i18n={i18n}>
          <ArtifactsPanel
            sessionId={sessionId}
            view={sessionView}
            active
            onOpenFile={vi.fn()}
            onFileRenamed={vi.fn()}
            onFileDeleted={vi.fn()}
            {...PANEL_PROPS}
          />
        </I18nextProvider>,
      )
    }
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('读写产物时发生错误'))

    // 桥请求本身抛出普通 Error 与非 Error 值
    installThrowingBridge(new Error('boom'))
    rerenderWithSession('s2')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('boom'))

    installThrowingBridge('oops')
    rerenderWithSession('s3')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('oops'))

    // 恢复列表；操作失败：提示并关闭对话框
    const actionError = Object.assign(new Error('x'), { code: 'artifact.conflict' })
    installBridge((method) => {
      if (method === 'artifact.list') {
        return {
          artifacts: [
            {
              path: 'a.txt',
              name: 'a.txt',
              size: 1,
              mimeType: 'text/plain',
              updatedAt: 1,
              source: 'tool',
            },
          ],
          attachments: [],
        }
      }
      if (
        method === 'artifact.rename' ||
        method === 'artifact.delete' ||
        method === 'artifact.saveToProject'
      ) {
        throw actionError
      }
      return {}
    })
    rerenderWithSession('s4')
    await screen.findByText('a.txt')
    const row = screen.getByText('a.txt').closest('li')!
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
    await userEvent.type(screen.getByLabelText('新名称或子路径'), 'b.txt')
    await userEvent.click(screen.getByRole('button', { name: '确定' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('目标位置已存在同名文件'),
    )
    expect(screen.queryByRole('dialog')).toBeNull()

    // 删除失败
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('alert').textContent).toBe('目标位置已存在同名文件')

    // 保存失败
    await userEvent.click(within(row).getByRole('button', { name: '产物操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '保存到项目…' }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('alert').textContent).toBe('目标位置已存在同名文件')
  })

  it('formats artifact sizes across units', () => {
    expect(formatArtifactBytes(512)).toBe('512 B')
    expect(formatArtifactBytes(2048)).toBe('2.0 KB')
    expect(formatArtifactBytes(20_480)).toBe('20 KB')
    expect(formatArtifactBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })

  it('refreshes the panel on artifact.changed for the active session only', async () => {
    const listeners: ((data: unknown) => void)[] = []
    const request = installBridge(() => ({ artifacts: [], attachments: [] }), {
      on: (name: string, listener: (data: unknown) => void) => {
        if (name === 'artifact.changed') listeners.push(listener)
        return () => undefined
      },
    })
    renderPanel()
    await waitFor(() => expect(request).toHaveBeenCalled())
    request.mockClear()
    act(() => listeners[0]!({ sessionId: 'other' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(request).not.toHaveBeenCalled()
    act(() => listeners[0]!({ sessionId: 's1' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'artifact.list',
        { sessionId: 's1', watch: true },
        undefined,
      ),
    )
  })
  it('drops attachment thumbnails that resolve after unmount', async () => {
    let resolveRead!: (value: unknown) => void
    installBridge((method) => {
      if (method === 'artifact.list') {
        return {
          artifacts: [],
          attachments: [
            {
              blobRef: 'p'.repeat(64),
              name: 'image-1.png',
              mimeType: 'image/png',
              size: 4,
              kind: 'image',
              messageId: 'm1',
              createdAt: 1,
            },
          ],
        }
      }
      if (method === 'attachment.read') {
        return new Promise((resolve) => {
          resolveRead = resolve
        })
      }
      return {}
    })
    const rendered = renderPanel()
    await screen.findByText('image-1.png')
    rendered.unmount()
    resolveRead({ data: 'iVBORw0KGgo=' })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
})

describe('ArtifactViewer states and errors', () => {
  it('renders images, HTML hints and truncated text, and saves to the project', async () => {
    const request = installBridge((method, params) => {
      if (method === 'artifact.read') {
        const p = (params as { path: string }).path
        if (p === 'pic.png') {
          return {
            content: {
              kind: 'image',
              dataUrl: 'data:image/png;base64,AA==',
              mimeType: 'image/png',
              size: 2,
            },
          }
        }
        if (p === 'page.html') {
          return {
            content: { kind: 'text', text: '<h1>Hi</h1>', mimeType: 'text/html', size: 12 },
          }
        }
        if (p === 'big.md') {
          return {
            content: {
              kind: 'text',
              text: '# Big\n\nhello',
              mimeType: 'text/markdown',
              size: 5_000_000,
              truncated: true,
            },
          }
        }
        return { content: { kind: 'text', text: 'plain text', mimeType: 'text/plain', size: 10 } }
      }
      if (method === 'artifact.saveToProject') {
        return { path: (params as { targetPath: string }).targetPath }
      }
      return {}
    })
    const { rerender } = render(renderViewer('pic.png'))
    expect(await screen.findByRole('img', { name: 'pic.png' })).toBeTruthy()
    // 头部按钮：定位与系统打开
    await userEvent.click(screen.getByRole('button', { name: '在资源管理器显示' }))
    expect(request).toHaveBeenCalledWith(
      'artifact.reveal',
      { sessionId: 's1', path: 'pic.png' },
      undefined,
    )
    await userEvent.click(screen.getByRole('button', { name: '用系统应用打开' }))
    expect(request).toHaveBeenCalledWith(
      'artifact.openExternal',
      { sessionId: 's1', path: 'pic.png' },
      undefined,
    )

    // HTML 安全提示 + 两个打开按钮，且支持沙箱预览与源码切换
    rerender(renderViewer('page.html'))
    expect(
      await screen.findByText('为安全起见不在应用内直接执行 HTML，可用系统浏览器打开查看。'),
    ).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '用系统应用打开' })).toHaveLength(2)
    expect(document.querySelector('iframe[title="page.html"]')).not.toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: '源码' }))
    await waitFor(() => expect(document.querySelector('iframe[title="page.html"]')).toBeNull())

    // 截断提示与 Markdown 源码切换
    rerender(renderViewer('big.md'))
    expect(await screen.findByText('文件较大，仅展示前 2 MB 内容。')).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Big' })).toBeTruthy()
    await userEvent.click(screen.getByRole('radio', { name: '源码' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Big' })).toBeNull())

    // 保存到项目：输入为空不提交；回车提交
    await userEvent.click(screen.getByRole('button', { name: '保存到项目…' }))
    const input = screen.getByLabelText('项目内相对路径') as HTMLInputElement
    expect(input.value).toBe('big.md')
    await userEvent.clear(input)
    request.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(request).not.toHaveBeenCalledWith('artifact.saveToProject', expect.anything(), undefined)
    await userEvent.type(input, 'docs/big.md')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(request).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'artifact.saveToProject',
        { sessionId: 's1', path: 'big.md', targetPath: 'docs/big.md' },
        undefined,
      ),
    )
    expect(await screen.findByText('已保存到 docs/big.md')).toBeTruthy()

    // 取消关闭对话框
    await userEvent.click(screen.getByRole('button', { name: '保存到项目…' }))
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // 保存失败展示错误并关闭
    installBridge((method) => {
      if (method === 'artifact.read') {
        return { content: { kind: 'text', text: 'plain', mimeType: 'text/plain', size: 5 } }
      }
      if (method === 'artifact.saveToProject') {
        throw Object.assign(new Error('x'), { code: 'artifact.conflict' })
      }
      return {}
    })
    rerender(renderViewer('plain.txt'))
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: '保存到项目…' }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('目标位置已存在同名文件'),
    )
    expect(screen.queryByRole('dialog')).toBeNull()

    // 没有项目时不显示保存按钮
    rerender(renderViewer('plain.txt', { ...sessionView, info: undefined }))
    expect(await screen.findByText('plain')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '保存到项目…' })).toBeNull()

    // 没有桥时点保存：不提交，也不崩溃
    rerender(renderViewer('plain.txt'))
    await screen.findByText('plain')
    await userEvent.click(screen.getByRole('button', { name: '保存到项目…' }))
    delete (window as { cairn?: unknown }).cairn
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })

  it('shows request errors and reloads when the session artifacts change', async () => {
    const listeners: ((data: unknown) => void)[] = []
    // 'ok' | RpcError 信息（包成 { ok: false }） | 请求本身抛出的错误
    let mode:
      | 'ok'
      | { readonly code: string; readonly params?: Record<string, string | number | boolean> }
      | Error
      | string = 'ok'
    const request = vi.fn(async (method: string) => {
      if (mode !== 'ok') {
        if (typeof mode === 'string' || mode instanceof Error) throw mode
        return {
          ok: false,
          error: { code: mode.code, ...(mode.params === undefined ? {} : { params: mode.params }) },
        }
      }
      return {
        ok: true,
        result:
          method === 'artifact.read'
            ? { content: { kind: 'text', text: 'plain', mimeType: 'text/plain', size: 10 } }
            : {},
      }
    })
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request,
      on: (name: string, listener: (data: unknown) => void) => {
        if (name === 'artifact.changed') listeners.push(listener)
        return () => undefined
      },
    }
    render(renderViewer('a.txt'))
    expect(await screen.findByText('plain')).toBeTruthy()
    expect(listeners).toHaveLength(1)

    // 其他会话的变化不重新读取
    request.mockClear()
    act(() => listeners[0]!({ sessionId: 'other' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(request).not.toHaveBeenCalled()

    mode = { code: 'artifact.not_found' }
    act(() => listeners[0]!({ sessionId: 's1' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('找不到该产物文件'))

    // 带 params 的错误码
    mode = { code: 'artifact.invalid_path', params: { path: 'x' } }
    act(() => listeners[0]!({ sessionId: 's1' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('产物路径无效'))

    mode = new Error('boom')
    act(() => listeners[0]!({ sessionId: 's1' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('boom'))

    mode = 'oops'
    act(() => listeners[0]!({ sessionId: 's1' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('oops'))
  })
})
