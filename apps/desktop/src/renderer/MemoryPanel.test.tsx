// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import type { MemoryEntry } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { MemoryPanel, sortPanelMemories } from './MemoryPanel.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')

const view = {
  ...createSessionView('s1'),
  info: {
    projectId: 'p1',
    projectPath: '/work/a',
    workspacePath: '/work/a',
    title: 'A',
    model: undefined,
    thinkingLevel: undefined,
    team: undefined,
    createdAt: 0,
  },
}

const entries: readonly MemoryEntry[] = [
  {
    memoryId: 's1m',
    scope: 'session',
    sessionId: 's1',
    content: '本会话约定',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 1,
    updatedAt: 1,
  },
  {
    memoryId: 'p1m',
    scope: 'project',
    projectId: 'p1',
    content: '本项目约定',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 2,
    updatedAt: 2,
  },
  {
    memoryId: 'p2m',
    scope: 'project',
    projectId: 'p2',
    content: '别的项目',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 3,
    updatedAt: 3,
  },
  {
    memoryId: 'g1',
    scope: 'global',
    content: '全局偏好',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 4,
    updatedAt: 4,
  },
]

const makeStore = (
  listMemories: () => Promise<MemoryEntry[] | undefined> = vi.fn(async () => [...entries]),
  deleteMemory = vi.fn(async () => true),
  pinMemory = vi.fn(async () => true),
  createMemory = vi.fn(async () => entries[0]),
  respondMemory = vi.fn(async () => true),
  updateMemory = vi.fn(async () => entries[0]),
) =>
  createStore<Record<string, unknown>>(() => ({
    listMemories,
    deleteMemory,
    pinMemory,
    createMemory,
    respondMemory,
    updateMemory,
  })) as unknown as SessionStore

const wrap = (ui: ReactNode, store = makeStore()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )

afterEach(cleanup)

describe('MemoryPanel（M7-04 & M10）', () => {
  it('只显示本会话、本项目与全局的记忆，并按待确认/钉选/重要度/命中次数排序', async () => {
    const unordered: MemoryEntry[] = [
      {
        ...entries[0]!,
        memoryId: 'low',
        content: '普通旧条',
        importance: 0.5,
        useCount: 1,
        updatedAt: 1,
      },
      {
        ...entries[0]!,
        memoryId: 'used',
        content: '常用条',
        importance: 0.5,
        useCount: 5,
        updatedAt: 1,
      },
      {
        ...entries[0]!,
        memoryId: 'imp',
        content: '高重要条',
        importance: 0.9,
        useCount: 0,
        updatedAt: 1,
      },
      {
        ...entries[0]!,
        memoryId: 'pin',
        content: '已钉选条',
        pinned: true,
        importance: 0.5,
        updatedAt: 1,
      },
      { ...entries[0]!, memoryId: 'prop', content: '待确认条', status: 'proposed', updatedAt: 1 },
    ]
    expect(sortPanelMemories(unordered).map((x) => x.memoryId)).toEqual([
      'prop',
      'pin',
      'imp',
      'used',
      'low',
    ])
    expect(
      sortPanelMemories([unordered[4]!, unordered[3]!, unordered[0]!]).map((x) => x.memoryId),
    ).toEqual(['prop', 'pin', 'low'])

    wrap(<MemoryPanel sessionId="s1" view={view} />)
    expect(await screen.findByText('本会话约定')).toBeTruthy()
    expect(screen.getByText('本项目约定')).toBeTruthy()
    expect(screen.getByText('全局偏好')).toBeTruthy()
    expect(screen.queryByText('别的项目')).toBeNull()
  })

  it('没有记忆时显示空状态，且仍可打开新建表单', async () => {
    const user = userEvent.setup()
    const createMemory = vi.fn(async () => entries[0])
    wrap(
      <MemoryPanel sessionId="s1" view={view} />,
      makeStore(
        vi.fn(async () => []),
        undefined,
        undefined,
        createMemory,
      ),
    )
    expect(await screen.findByText('还没有记忆')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '新建记忆' }))
    const box = screen.getByRole('textbox', { name: '新建记忆' })
    await user.type(box, '第一条会话记忆')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText('还没有记忆')).toBeTruthy()
  })

  it('读取失败时显示错误，重试后恢复', async () => {
    const listMemories = vi
      .fn<() => Promise<MemoryEntry[] | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([...entries])
    wrap(<MemoryPanel sessionId="s1" view={view} />, makeStore(listMemories))
    expect(await screen.findByRole('alert')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.getByText('本会话约定')).toBeTruthy())
  })

  it('删除时把当前会话 id 交给 store', async () => {
    const deleteMemory = vi.fn(async () => true)
    wrap(<MemoryPanel sessionId="s1" view={view} />, makeStore(undefined, deleteMemory))
    await screen.findByText('本会话约定')
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith('g1', 's1'))
  })

  it('支持在侧栏新建会话/项目/全局记忆、立即钉选、失败提示以及无项目回退', async () => {
    const user = userEvent.setup()
    const listMemories = vi.fn(async () => [...entries])
    const pinMemory = vi.fn(async () => true)
    const createMemory = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...entries[1]!, memoryId: 'new-proj' })
      .mockResolvedValueOnce({ ...entries[3]!, memoryId: 'new-global' })

    const store = makeStore(listMemories, undefined, pinMemory, createMemory)
    const rendered = wrap(<MemoryPanel sessionId="s1" view={view} />, store)
    await screen.findByText('本会话约定')

    await user.click(screen.getByRole('button', { name: '新建记忆' }))
    await user.click(screen.getByRole('radio', { name: '本项目' }))
    const box = screen.getByRole('textbox', { name: '新建记忆' })
    await user.type(box, '使用 pnpm')
    await user.click(screen.getByRole('checkbox', { name: /创建后钉选/ }))

    // 第一次保存失败：展示错误且保留表单
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect((await screen.findByRole('alert')).textContent).toContain('未能创建记忆')

    // 第二次保存成功并自动钉选
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(createMemory).toHaveBeenCalledWith({
        scope: 'project',
        content: '使用 pnpm',
        projectId: 'p1',
      }),
    )
    expect(pinMemory).toHaveBeenCalledWith('new-proj', true)

    // 无 projectId 的会话只展示会话与全局范围，并可创建会话范围记忆
    const viewWithoutProject = { ...createSessionView('s1'), info: undefined }
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <MemoryPanel sessionId="s1" view={viewWithoutProject} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await screen.findByText('本会话约定')
    await user.click(screen.getByRole('button', { name: '新建记忆' }))
    expect(screen.queryByRole('radio', { name: '本项目' })).toBeNull()
    await user.type(screen.getByRole('textbox', { name: '新建记忆' }), '临时规则')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(createMemory).toHaveBeenLastCalledWith({
        scope: 'session',
        content: '临时规则',
        sessionId: 's1',
      }),
    )
  })

  it('支持一键全部记住待确认提议，并随轮次结束、提议变更与标签激活静默刷新', async () => {
    const user = userEvent.setup()
    const withProposals: MemoryEntry[] = [
      ...entries,
      {
        memoryId: 'prop-1',
        scope: 'session',
        sessionId: 's1',
        content: '自动提取约定一',
        status: 'proposed',
        importance: 0.6,
        pinned: false,
        useCount: 0,
        source: 'extract',
        createdAt: 10,
        updatedAt: 10,
      },
    ]
    const listMemories = vi.fn(async () => [...withProposals])
    const respondMemory = vi.fn(async () => true)
    const store = makeStore(listMemories, undefined, undefined, undefined, respondMemory)

    const rendered = wrap(<MemoryPanel sessionId="s1" view={view} status="running" active />, store)
    expect(await screen.findByText('自动提取约定一')).toBeTruthy()
    expect(listMemories).toHaveBeenCalledTimes(1)

    // 一键全部记住（首次失败不刷新，再次成功刷新）
    respondMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await user.click(screen.getByRole('button', { name: '全部记住（1）' }))
    await waitFor(() => expect(respondMemory).toHaveBeenCalledTimes(1))
    expect(listMemories).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '全部记住（1）' }))
    await waitFor(() => expect(respondMemory).toHaveBeenCalledWith('prop-1', 'accept', 's1'))
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2))

    // 轮次从 running -> idle 触发一次自动刷新
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <MemoryPanel sessionId="s1" view={view} status="idle" active />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(3))

    // 标签隐藏时不刷新；重新切回 active 时自动刷新
    const viewWithNewProposal = {
      ...view,
      memoryProposals: [
        {
          memoryId: 'prop-2',
          scope: 'project' as const,
          content: '后台新提议',
          sourceAgentId: 'builtin.coder',
          runId: 'r1',
          createdAt: 20,
        },
      ],
    }
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <MemoryPanel sessionId="s1" view={viewWithNewProposal} status="idle" active={false} />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(listMemories).toHaveBeenCalledTimes(3)

    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>
          <MemoryPanel sessionId="s1" view={viewWithNewProposal} status="idle" active />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(4))
  })

  it('支持按待审批、本项目与全局标签筛选记忆', async () => {
    const user = userEvent.setup()
    const withProposal: MemoryEntry[] = [
      ...entries,
      {
        memoryId: 'prop-1',
        scope: 'global',
        content: '待审批全局偏好',
        status: 'proposed',
        importance: 0.5,
        pinned: false,
        useCount: 0,
        source: 'extract',
        createdAt: 10,
        updatedAt: 10,
      },
    ]
    wrap(<MemoryPanel sessionId="s1" view={view} />, makeStore(vi.fn(async () => withProposal)))
    expect(await screen.findByText('待审批全局偏好')).toBeTruthy()

    await user.click(screen.getByRole('tab', { name: '本项目' }))
    expect(screen.getByText('本项目约定')).toBeTruthy()
    expect(screen.queryByText('全局偏好')).toBeNull()
    expect(screen.queryByText('待审批全局偏好')).toBeNull()

    await user.click(screen.getByRole('tab', { name: '待审批 1' }))
    expect(screen.getByText('待审批全局偏好')).toBeTruthy()
    expect(screen.queryByText('本项目约定')).toBeNull()

    await user.click(screen.getByRole('tab', { name: '所有项目' }))
    expect(screen.getByText('全局偏好')).toBeTruthy()
    expect(screen.queryByText('本项目约定')).toBeNull()
  })

  it('支持单条审批、钉选切换、行内编辑与取消删除，以及空筛选页', async () => {
    const user = userEvent.setup()
    const listMemories = vi.fn(async () => [
      { ...entries[0]!, memoryId: 's1m', pinned: false },
      { ...entries[1]!, memoryId: 'p1m', pinned: true },
      {
        memoryId: 'prop-1',
        scope: 'global' as const,
        content: '待单条审批',
        status: 'proposed' as const,
        importance: 0.5,
        pinned: false,
        useCount: 0,
        source: 'extract' as const,
        createdAt: 12,
        updatedAt: 12,
      },
      {
        memoryId: 'prop-2',
        scope: 'global' as const,
        content: '待忽略条目',
        status: 'proposed' as const,
        importance: 0.5,
        pinned: false,
        useCount: 0,
        source: 'extract' as const,
        createdAt: 11,
        updatedAt: 11,
      },
    ])
    const deleteMemory = vi.fn(async () => true)
    const pinMemory = vi.fn(async () => true)
    const respondMemory = vi.fn(async () => true)
    const updateMemory = vi.fn(async () => entries[0])

    wrap(
      <MemoryPanel sessionId="s1" view={view} />,
      makeStore(listMemories, deleteMemory, pinMemory, undefined, respondMemory, updateMemory),
    )
    expect(await screen.findByText('待单条审批')).toBeTruthy()

    // 单条记住与忽略（含失败分支）
    respondMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await user.click(screen.getAllByRole('button', { name: '记住' })[0]!)
    await waitFor(() => expect(respondMemory).toHaveBeenCalledWith('prop-1', 'accept', undefined))
    await user.click(screen.getAllByRole('button', { name: '忽略' })[1]!)
    await waitFor(() => expect(respondMemory).toHaveBeenCalledWith('prop-2', 'reject', undefined))
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2))

    // 在“待审批”标签页里审批最后一条后自动回退到“全部”
    await user.click(screen.getByRole('tab', { name: '待审批 2' }))
    listMemories.mockResolvedValue([
      { ...entries[0]!, memoryId: 's1m', pinned: false },
      { ...entries[1]!, memoryId: 'p1m', pinned: true },
    ])
    await user.click(screen.getAllByRole('button', { name: '记住' })[0]!)
    await waitFor(() => expect(screen.getByText('本会话约定')).toBeTruthy())

    // 钉选与取消钉选（含失败分支）
    pinMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await user.click(screen.getAllByRole('button', { name: '取消钉选' })[0]!)
    await waitFor(() => expect(pinMemory).toHaveBeenCalledWith('p1m', false))
    await user.click(screen.getAllByRole('button', { name: '钉选' })[0]!)
    await waitFor(() => expect(pinMemory).toHaveBeenCalledWith('s1m', true))
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(4))

    // 行内编辑：取消、未修改直接关闭、保存失败、修改并保存
    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('textbox', { name: '编辑' })).toBeNull()

    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(updateMemory).not.toHaveBeenCalled()

    updateMemory.mockResolvedValueOnce(undefined).mockResolvedValueOnce(entries[0])
    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    const editor = screen.getByRole('textbox', { name: '编辑' })
    await user.clear(editor)
    await user.type(editor, '更新后的会话约定')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalledWith('p1m', '更新后的会话约定'))
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '编辑' })).toBeNull())

    // 取消删除 + 删除失败分支
    await user.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(deleteMemory).not.toHaveBeenCalled()

    deleteMemory.mockResolvedValueOnce(false)
    await user.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await user.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith('p1m', 's1'))

    // 空筛选页（待审批在全部通过/空时切回或全局无条目）
    await user.click(screen.getByRole('tab', { name: '所有项目' }))
    expect(screen.getByText('还没有记忆')).toBeTruthy()
  })
})
