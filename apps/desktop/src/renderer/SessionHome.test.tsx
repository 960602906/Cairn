// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, type PlanView, type SessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { ProjectSummary } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { SessionHome } from './SessionHome.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const project: ProjectSummary = {
  projectId: 'p1',
  name: 'demo',
  path: 'C:\\work\\demo',
  createdAt: 1,
}

const plan: PlanView = {
  planId: 'pl1',
  content: {
    goal: '修复登录流程',
    files: ['src/login.ts'],
    steps: [
      { id: 'read', title: '查看登录流程' },
      { id: 'test', title: '补测试' },
    ],
    risks: '',
    verification: '测试通过',
    markdown: '',
  },
  steps: [
    { id: 'read', title: '查看登录流程', status: 'done' },
    { id: 'test', title: '补测试', status: 'pending' },
  ],
  status: 'approved',
  seq: 4,
  runId: 'r1',
  turnId: 't1',
}

const view: SessionView = {
  ...createSessionView('s1'),
  info: {
    projectId: 'p1',
    projectPath: 'C:\\work\\demo',
    workspacePath: 'C:\\work\\demo',
    title: '修复登录',
    model: undefined,
    thinkingLevel: undefined,
    team: undefined,
    createdAt: 1,
  },
  brief: { content: '## 目标\n修复登录\n- 不要改 API', editedBy: 'user' as const },
  plans: [plan],
  runOrder: ['r1', 'r2'],
  contextTokens: 12_500,
  usage: { inputTokens: 20_000, outputTokens: 5_000 },
}

function installBridge(
  request: (method: string, params: unknown) => unknown,
  options: {
    readonly on?: (name: string, listener: (data: unknown) => void) => () => void
  } = {},
) {
  const handler = vi.fn(async (method: string, params: unknown) => {
    try {
      return { ok: true, result: await request(method, params) }
    } catch (cause) {
      return {
        ok: false,
        error: {
          code: 'rpc.failed',
          message: cause instanceof Error ? cause.message : String(cause),
        },
      }
    }
  })
  ;(window as { cairn?: unknown }).cairn = {
    ready: async () => ({ ok: true, result: undefined }),
    request: handler,
    on: options.on ?? (() => () => undefined),
  }
  return handler
}

function setup({
  homeView = view,
  projects = [project],
  onOpenFiles = vi.fn(),
  onOpenBackground,
  onOpenArtifacts,
  sessionId,
  extraState = {},
}: {
  homeView?: SessionView
  projects?: readonly ProjectSummary[]
  onOpenFiles?: () => void
  onOpenBackground?: () => void
  onOpenArtifacts?: () => void
  sessionId?: string
  extraState?: Record<string, unknown>
} = {}) {
  const store = createStore<Record<string, unknown>>(() => ({
    projects,
    ...extraState,
  }))
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store as never}>
        <SessionHome
          view={homeView}
          {...(sessionId !== undefined ? { sessionId } : {})}
          onOpenFiles={onOpenFiles}
          {...(onOpenArtifacts !== undefined ? { onOpenArtifacts } : {})}
          {...(onOpenBackground !== undefined ? { onOpenBackground } : {})}
        />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  const rerender = (next: Parameters<typeof setup>[0] = {}) =>
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store as never}>
          <SessionHome
            view={next.homeView ?? homeView}
            {...(next.sessionId !== undefined
              ? { sessionId: next.sessionId }
              : sessionId !== undefined
                ? { sessionId }
                : {})}
            onOpenFiles={next.onOpenFiles ?? onOpenFiles}
            {...((next.onOpenArtifacts ?? onOpenArtifacts) !== undefined
              ? { onOpenArtifacts: next.onOpenArtifacts ?? onOpenArtifacts }
              : {})}
            {...((next.onOpenBackground ?? onOpenBackground) !== undefined
              ? { onOpenBackground: next.onOpenBackground ?? onOpenBackground }
              : {})}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
  return { onOpenFiles, unmount: rendered.unmount, rerender }
}

afterEach(() => {
  cleanup()
  delete (window as { cairn?: unknown }).cairn
})

describe('SessionHome', () => {
  it('previews the tree and opens the files section', async () => {
    const request = installBridge((method) =>
      method === 'fs.list'
        ? {
            entries: [
              { path: 'src', name: 'src', kind: 'dir', hidden: false },
              { path: 'README.md', name: 'README.md', kind: 'file', hidden: false },
            ],
            truncated: false,
          }
        : {},
    )
    const callbacks = setup()

    expect(await screen.findByText('src')).toBeTruthy()
    expect(screen.getByText('README.md')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('fs.list', { projectId: 'p1', limit: 6 }, undefined)

    // 改动从对话里的「本轮变更」进入，概要从「+」菜单打开，首页不再重复这两个入口。
    expect(screen.queryByRole('button', { name: '打开改动' })).toBeNull()
    expect(screen.queryByRole('button', { name: '打开概要' })).toBeNull()

    expect(screen.queryByRole('button', { name: '打开计划' })).toBeNull()
    expect(screen.queryByRole('button', { name: '打开检查' })).toBeNull()
    expect(screen.queryByText('累计 25.0K tokens')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '打开文件树' }))
    expect(callbacks.onOpenFiles).toHaveBeenCalledOnce()

    await userEvent.click(screen.getByRole('button', { name: '在终端中打开' }))
    expect(request).toHaveBeenCalledWith('fs.openTerminal', { projectId: 'p1' }, undefined)
  })

  it('marks a truncated file preview instead of hiding the rest silently', async () => {
    installBridge((method) =>
      method === 'fs.list'
        ? {
            entries: Array.from({ length: 6 }, (_, index) => ({
              path: `file-${index}.ts`,
              name: `file-${index}.ts`,
              kind: 'file',
              hidden: false,
            })),
            truncated: true,
          }
        : {},
    )
    setup()
    expect(await screen.findByRole('button', { name: '查看全部' })).toBeTruthy()
  })

  it('keeps the remaining entries visible with empty states and no plan card', async () => {
    installBridge(() => ({ entries: [], truncated: false }))
    const emptyView: SessionView = {
      ...createSessionView('s1'),
      info: {
        projectId: 'p1',
        projectPath: 'C:\\work\\demo',
        workspacePath: 'C:\\work\\demo',
        title: '',
        model: undefined,
        thinkingLevel: undefined,
        team: undefined,
        createdAt: 1,
      },
    }
    setup({ homeView: emptyView, projects: [] })

    expect(await screen.findByText('demo')).toBeTruthy()
    expect(screen.getByText('没有关联的工作空间。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '打开检查' })).toBeNull()
    expect(screen.queryByRole('button', { name: '打开计划' })).toBeNull()
  })

  it('reports a tree read failure without hiding the entry', async () => {
    installBridge(() => {
      throw new Error('offline')
    })
    setup()
    expect(await screen.findByText('无法读取文件树。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '打开文件树' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('正在读取目录…')).toBeNull())
  })

  it('shows an empty tree without the main process bridge', async () => {
    setup()
    expect(await screen.findByRole('button', { name: '打开文件树' })).toBeTruthy()
    expect(screen.queryByText('无法读取文件树。')).toBeNull()
    expect(screen.queryByText('正在读取目录…')).toBeNull()
  })

  it('opens the terminal through the store action when it exists', async () => {
    const request = installBridge(() => ({ entries: [], truncated: false }))
    const openTerminal = vi.fn(async () => true)
    setup({ extraState: { openTerminal } })

    await userEvent.click(await screen.findByRole('button', { name: '在终端中打开' }))
    expect(openTerminal).toHaveBeenCalledWith('p1')
    // 有 store action 时不再直连 IPC。
    expect(request).not.toHaveBeenCalledWith('fs.openTerminal', expect.anything(), undefined)
  })

  it('counts how many running background tasks are not shown', async () => {
    installBridge(() => ({ entries: [], truncated: false }))
    const busyView: SessionView = {
      ...view,
      delegations: Array.from({ length: 3 }, (_, index) => ({
        childRunId: `child-${index}`,
        parentRunId: 'r1',
        agent: { id: 'agent-1', version: 1 },
        task: `任务 ${index}`,
        workspace: undefined,
        workspacePath: undefined,
        budget: undefined,
        turnId: undefined,
        createdAt: index,
        completed: undefined,
      })),
    }
    setup({ homeView: busyView, onOpenBackground: vi.fn() })

    expect(await screen.findByText('还有 1 个')).toBeTruthy()
  })

  it('ignores tree results that arrive after unmount', async () => {
    let resolveList: ((value: unknown) => void) | undefined
    installBridge((method) =>
      method === 'fs.list'
        ? new Promise((resolve) => {
            resolveList = resolve
          })
        : {},
    )
    const { unmount } = setup()
    unmount()
    resolveList?.({
      entries: [{ path: 'late.ts', name: 'late.ts', kind: 'file', hidden: false }],
      truncated: false,
    })
    // 等回调链跑完：卸载后的结果不再写入状态。
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('ignores tree failures that arrive after unmount', async () => {
    let rejectList: ((reason: unknown) => void) | undefined
    installBridge((method) =>
      method === 'fs.list'
        ? new Promise((_resolve, reject) => {
            rejectList = reject
          })
        : {},
    )
    const { unmount } = setup()
    unmount()
    rejectList?.(new Error('offline'))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('loads artifact counts without subscribing when the bridge has no on()', async () => {
    ;(window as { cairn?: unknown }).cairn = {
      ready: async () => ({ ok: true, result: undefined }),
      request: async (method: string) => ({
        ok: true,
        result:
          method === 'artifact.list'
            ? { artifacts: [{ path: 'note.md' }], attachments: [] }
            : method === 'fs.list'
              ? { entries: [], truncated: false }
              : method === 'project.gitInfo'
                ? { branch: 'main' }
                : undefined,
      }),
    }
    setup({ sessionId: 's1', onOpenArtifacts: vi.fn() })
    expect(await screen.findByText('1 个产出 · 0 个附件')).toBeTruthy()
  })

  it('shows artifact counts on the home card and refreshes them on changes', async () => {
    const listeners: ((data: unknown) => void)[] = []
    let listResult: unknown = {
      artifacts: [{ path: 'a.md' }, { path: 'b.md' }],
      attachments: [{ blobRef: 'x' }],
    }
    const onOpenArtifacts = vi.fn()
    installBridge(
      (method) => {
        if (method === 'artifact.list') return listResult
        if (method === 'fs.list') return { entries: [], truncated: false }
        return {}
      },
      {
        on: (name, listener) => {
          if (name === 'artifact.changed') listeners.push(listener)
          return () => undefined
        },
      },
    )
    setup({ sessionId: 's1', onOpenArtifacts })
    expect(await screen.findByText('2 个产出 · 1 个附件')).toBeTruthy()
    expect(listeners).toHaveLength(1)

    await userEvent.click(screen.getByText('产物'))
    expect(onOpenArtifacts).toHaveBeenCalled()

    // 其他会话的变化不刷新
    listResult = { artifacts: [{ path: 'c.md' }], attachments: [] }
    listeners[0]!({ sessionId: 'other' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByText('2 个产出 · 1 个附件')).toBeTruthy()

    // 本会话的变化重新统计
    listeners[0]!({ sessionId: 's1' })
    expect(await screen.findByText('1 个产出 · 0 个附件')).toBeTruthy()

    // 返回结构不合法时保留上一次的统计
    listResult = { artifacts: null }
    listeners[0]!({ sessionId: 's1' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByText('1 个产出 · 0 个附件')).toBeTruthy()
  })

  it('does not refetch artifact counts when the view message count changes', async () => {
    const handler = installBridge(
      (method) => {
        if (method === 'artifact.list') {
          return { artifacts: [{ path: 'a.md' }], attachments: [] }
        }
        if (method === 'fs.list') return { entries: [], truncated: false }
        return {}
      },
      { on: () => () => undefined },
    )
    const onOpenArtifacts = vi.fn()
    const { rerender } = setup({ sessionId: 's1', onOpenArtifacts })
    expect(await screen.findByText('1 个产出 · 0 个附件')).toBeTruthy()
    const artifactCalls = () =>
      handler.mock.calls.filter((call) => call[0] === 'artifact.list').length
    expect(artifactCalls()).toBe(1)

    const withMoreMessages: SessionView = {
      ...view,
      messages: [
        ...view.messages,
        {
          role: 'user',
          messageId: 'm2',
          runId: 'r1',
          turnId: 't2',
          seq: view.messages.length + 1,
          ts: 2,
          content: [{ type: 'text', text: 'another prompt' }],
          mentions: [],
          skills: [],
          agents: [],
        },
      ],
    }
    rerender({ homeView: withMoreMessages, sessionId: 's1', onOpenArtifacts })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(artifactCalls()).toBe(1)
  })

  it('falls back to view counts when artifact listing fails and skips without a session', async () => {
    installBridge((method) => {
      if (method === 'artifact.list') throw new Error('offline')
      if (method === 'fs.list') return { entries: [], truncated: false }
      return {}
    })
    const { unmount } = setup({ sessionId: 's1', onOpenArtifacts: vi.fn() })
    expect(await screen.findByText('暂无产物或附件')).toBeTruthy()
    unmount()

    // 没有会话 id：不请求产物，卡片按消息里的图片与文件计数
    const handler = installBridge((method) => {
      if (method === 'fs.list') return { entries: [], truncated: false }
      return {}
    })
    const withAttachments: SessionView = {
      ...view,
      messages: [
        {
          role: 'user',
          messageId: 'm1',
          runId: 'r1',
          turnId: 't1',
          seq: 1,
          ts: 1,
          content: [
            { type: 'image', blobRef: 'x'.repeat(64), mimeType: 'image/png' },
            {
              type: 'file',
              blobRef: 'y'.repeat(64),
              name: 'a.pdf',
              mimeType: 'application/pdf',
              size: 1,
            },
          ],
          mentions: [],
          skills: [],
          agents: [],
        },
      ],
    }
    setup({ sessionId: '', onOpenArtifacts: vi.fn(), homeView: withAttachments })
    expect(screen.getByText('0 个产出 · 2 个附件')).toBeTruthy()
    expect(handler).not.toHaveBeenCalledWith('artifact.list', expect.anything(), expect.anything())
  })
})
