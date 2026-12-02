// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { ArtifactViewer } from './ArtifactViewer.js'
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
      budget: undefined,
      turnId: 't1',
      createdAt: 2,
      completed: undefined,
    },
  ],
}

function installBridge(handler: (method: string, params: unknown) => unknown) {
  const request = vi.fn(async (method: string, params: unknown) => {
    try {
      return { ok: true, result: await handler(method, params) }
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'artifact.conflict',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  })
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
