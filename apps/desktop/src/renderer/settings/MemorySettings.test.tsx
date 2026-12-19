// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { MemoryEntry, Settings } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { MemorySettings } from './MemorySettings.js'
import { clearSettingsData } from './settings-data-cache.js'

const i18n = createI18n('zh-CN')

const entries: readonly MemoryEntry[] = [
  {
    memoryId: 's1m',
    scope: 'session',
    sessionId: 's1',
    content: '本会话先跑单测',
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
    content: '提交信息用中文',
    status: 'proposed',
    sourceAgentId: 'builtin.coder',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'remember',
    createdAt: 2,
    updatedAt: 2,
  },
  {
    memoryId: 'g1',
    scope: 'global',
    content: '回复用英文',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 3,
    updatedAt: 3,
  },
]

const projects = [
  { projectId: 'p1', name: 'Cairn', path: '/work/cairn', createdAt: 1 },
  { projectId: 'p2', name: 'Other', path: '/work/other', createdAt: 2 },
]

/** 覆盖排序、预算与筛选分支：钉选、高重要度、多项目、待确认、未知项目。 */
const richEntries: readonly MemoryEntry[] = [
  {
    memoryId: 'sPinned',
    scope: 'session',
    sessionId: 's1',
    content: '会话钉选约定',
    status: 'active',
    importance: 0.5,
    pinned: true,
    useCount: 2,
    source: 'user',
    createdAt: 10,
    updatedAt: 10,
  },
  {
    memoryId: 'pHigh',
    scope: 'project',
    projectId: 'p1',
    content: '项目重要约定',
    status: 'active',
    importance: 0.9,
    pinned: false,
    useCount: 1,
    source: 'user',
    createdAt: 20,
    updatedAt: 20,
  },
  {
    memoryId: 'pNormal',
    scope: 'project',
    projectId: 'p1',
    content: '项目普通约定',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 3,
    source: 'user',
    createdAt: 30,
    updatedAt: 30,
  },
  {
    memoryId: 'gActive',
    scope: 'global',
    content: '全局约定',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 40,
    updatedAt: 40,
  },
  {
    memoryId: 'gProposed',
    scope: 'global',
    content: '待确认约定',
    status: 'proposed',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'remember',
    createdAt: 50,
    updatedAt: 50,
  },
  {
    memoryId: 'pOther',
    scope: 'project',
    projectId: 'p2',
    content: '另一个项目约定',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 60,
    updatedAt: 60,
  },
  {
    memoryId: 'pUnknown',
    scope: 'project',
    projectId: 'p3',
    content: '未知项目约定',
    status: 'active',
    importance: 0.5,
    pinned: false,
    useCount: 0,
    source: 'user',
    createdAt: 70,
    updatedAt: 70,
  },
  {
    memoryId: 'pLatePinned',
    scope: 'project',
    projectId: 'p2',
    content: '稍后钉选约定',
    status: 'active',
    importance: 0.5,
    pinned: true,
    useCount: 4,
    source: 'user',
    createdAt: 80,
    updatedAt: 80,
  },
]

const makeStore = (
  listMemories: () => Promise<MemoryEntry[] | undefined> = vi.fn(async () => [...entries]),
  createMemory = vi.fn(async () => entries[0]),
  projects: readonly { projectId: string; name: string; path: string; createdAt: number }[] = [],
  settings: Settings = { locale: 'zh-CN', providers: [] },
  updateSettings = vi.fn(async () => true),
  respondMemory = vi.fn(async () => true),
  pinMemory = vi.fn(async () => true),
  updateMemory = vi.fn(async () => true),
  deleteMemory = vi.fn(async () => true),
) =>
  createStore<Record<string, unknown>>(() => ({
    listMemories,
    createMemory,
    updateMemory,
    deleteMemory,
    pinMemory,
    respondMemory,
    projects,
    settings,
    updateSettings,
  })) as unknown as SessionStore

const wrap = (ui: ReactNode, store = makeStore()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
    </I18nextProvider>,
  )

beforeEach(clearSettingsData)
afterEach(cleanup)

describe('MemorySettings（M7-04）', () => {
  it('按范围分组显示条目', async () => {
    wrap(<MemorySettings />)
    expect(await screen.findByRole('region', { name: '本会话' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '本项目' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '所有项目' })).toBeTruthy()
    expect(screen.getByText('本会话先跑单测')).toBeTruthy()
    expect(screen.getAllByText('待确认').length).toBeGreaterThan(0)
  })

  it('搜索只留下匹配的条目', async () => {
    wrap(<MemorySettings />)
    await screen.findByText('提交信息用中文')
    await userEvent.type(screen.getByRole('searchbox', { name: '搜索记忆' }), '英文')
    expect(screen.queryByText('提交信息用中文')).toBeNull()
    expect(screen.getByText('回复用英文')).toBeTruthy()
    await userEvent.type(screen.getByRole('searchbox', { name: '搜索记忆' }), 'zzz')
    expect(screen.getByText('没有匹配的记忆。')).toBeTruthy()
  })

  it('没有条目时显示空状态', async () => {
    wrap(<MemorySettings />, makeStore(vi.fn(async () => [])))
    expect(await screen.findByText('还没有记忆')).toBeTruthy()
  })

  it('读取失败时显示错误并可重试', async () => {
    const listMemories = vi
      .fn<() => Promise<MemoryEntry[] | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([...entries])
    wrap(<MemorySettings />, makeStore(listMemories))
    expect(await screen.findByRole('alert')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.getByText('提交信息用中文')).toBeTruthy())
  })

  it('可以新建全局记忆并刷新列表（M10-01）', async () => {
    const createMemory = vi.fn(async () => entries[0])
    wrap(<MemorySettings />, makeStore(undefined, createMemory))
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    expect(screen.getByRole('textbox', { name: '内容' })).toBeTruthy()
    await userEvent.type(screen.getByRole('textbox', { name: '内容' }), '新约定')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(createMemory).toHaveBeenCalledWith({ scope: 'global', content: '新约定' }),
    )
    expect(await screen.findByText('已创建，下一轮对话生效。')).toBeTruthy()
  })

  it('新建失败时显示错误（M10-01）', async () => {
    const createMemory = vi.fn(async () => undefined)
    wrap(<MemorySettings />, makeStore(undefined, createMemory))
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    await userEvent.type(screen.getByRole('textbox', { name: '内容' }), '新约定')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('创建失败，请重试。')).toBeTruthy()
  })

  it('项目范围选择项目并按项目创建（M10-01）', async () => {
    const createMemory = vi.fn(async () => entries[1])
    wrap(
      <MemorySettings />,
      makeStore(undefined, createMemory, [
        { projectId: 'p1', name: 'Cairn', path: '/work/cairn', createdAt: 1 },
        { projectId: 'p2', name: 'Other', path: '/work/other', createdAt: 2 },
      ]),
    )
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '范围' }), 'project')
    expect(screen.getByRole('combobox', { name: '项目' })).toBeTruthy()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '项目' }), 'p2')
    await userEvent.type(screen.getByRole('textbox', { name: '内容' }), '项目约定')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(createMemory).toHaveBeenCalledWith({
        scope: 'project',
        content: '项目约定',
        projectId: 'p2',
      }),
    )
  })

  it('没有项目时提示只能创建全局记忆（M10-01）', async () => {
    wrap(<MemorySettings />)
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '范围' }), 'project')
    expect(screen.getByText('还没有打开过项目，只能创建全局记忆。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '保存' }).hasAttribute('disabled')).toBe(true)
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '范围' }), 'global')
    expect(screen.queryByRole('combobox', { name: '项目' })).toBeNull()
  })

  it('取消新建会收起表单（M10-01）', async () => {
    wrap(<MemorySettings />)
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    expect(screen.getByRole('textbox', { name: '内容' })).toBeTruthy()
    const cancelButtons = screen.getAllByRole('button', { name: '取消' })
    await userEvent.click(cancelButtons[cancelButtons.length - 1]!)
    expect(screen.queryByRole('textbox', { name: '内容' })).toBeNull()
  })

  it('可以开关从对话生成与敏感个人属性（M10-02）', async () => {
    const updateSettings = vi.fn(async () => true)
    wrap(<MemorySettings />, makeStore(undefined, undefined, [], undefined, updateSettings))
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))
    const generate = await screen.findByRole('switch', { name: '从对话生成记忆' })
    expect(generate.getAttribute('aria-checked')).toBe('true')
    await userEvent.click(generate)
    expect(updateSettings).toHaveBeenCalledWith({ generateFromChat: false })

    const sensitive = screen.getByRole('switch', { name: '允许敏感个人属性' })
    expect(sensitive.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(sensitive)
    expect(updateSettings).toHaveBeenCalledWith({ allowSensitiveMemory: true })
  })

  it('设置关闭时开关显示为关（M10-02）', async () => {
    wrap(
      <MemorySettings />,
      makeStore(undefined, undefined, [], {
        locale: 'zh-CN',
        providers: [],
        generateFromChat: false,
        allowSensitiveMemory: true,
      }),
    )
    await screen.findByText('提交信息用中文')
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))
    expect(
      (await screen.findByRole('switch', { name: '从对话生成记忆' })).getAttribute('aria-checked'),
    ).toBe('false')
    expect(
      screen.getByRole('switch', { name: '允许敏感个人属性' }).getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('支持按范围、状态筛选，以及一键通过待确认记忆', async () => {
    const respondMemory = vi.fn(async () => true)
    wrap(
      <MemorySettings />,
      makeStore(
        undefined,
        undefined,
        [{ projectId: 'p1', name: 'Cairn', path: '/work/cairn', createdAt: 1 }],
        undefined,
        undefined,
        respondMemory,
      ),
    )
    await screen.findByText('提交信息用中文')
    // 项目徽章正常显示（除下拉选项外，卡片内也有项目名）
    expect(screen.getAllByText('Cairn').length).toBeGreaterThan(1)

    // 点击“只看待确认”筛选
    await userEvent.click(screen.getByRole('button', { name: '只看待确认' }))
    expect(screen.queryByText('回复用英文')).toBeNull()
    expect(screen.getByText('提交信息用中文')).toBeTruthy()

    // 一键全部通过
    await userEvent.click(screen.getByRole('button', { name: '全部通过' }))
    await waitFor(() => expect(respondMemory).toHaveBeenCalledWith('p1m', 'accept', undefined))
  })

  it('按范围与具体项目筛选，并支持查看全部项目', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
      ),
    )
    await screen.findByText('项目重要约定')

    const scopeSelect = screen.getByRole('combobox', { name: '按范围筛选' })
    await userEvent.selectOptions(scopeSelect, 'session')
    expect(screen.getByText('会话钉选约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.selectOptions(scopeSelect, 'global')
    expect(screen.getByText('全局约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.selectOptions(scopeSelect, 'project')
    const projectFilter = screen.getByRole('combobox', { name: '按项目筛选' })
    await userEvent.selectOptions(projectFilter, 'p2')
    expect(screen.getByText('另一个项目约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()
    await userEvent.selectOptions(projectFilter, 'all')
    expect(screen.getByText('项目重要约定')).toBeTruthy()
    expect(screen.getByText('未知项目约定')).toBeTruthy()
  })

  it('支持按最近更新与命中次数排序', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
      ),
    )
    await screen.findByText('项目重要约定')
    const sort = screen.getByRole('combobox', { name: '排序方式' })
    await userEvent.selectOptions(sort, 'updated')
    expect(screen.getByText('项目普通约定')).toBeTruthy()
    await userEvent.selectOptions(sort, 'used')
    expect(screen.getByText('项目普通约定')).toBeTruthy()
    await userEvent.selectOptions(sort, 'priority')
    expect(screen.getByText('待确认约定')).toBeTruthy()
  })

  it('支持按状态（已钉选、待确认、已生效）筛选并可恢复全部', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
      ),
    )
    await screen.findByText('项目重要约定')

    const statusSelect = screen.getByRole('combobox', { name: '按状态筛选' })
    await userEvent.selectOptions(statusSelect, 'pinned')
    expect(screen.getByText('会话钉选约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.selectOptions(statusSelect, 'proposed')
    expect(screen.getByText('待确认约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.selectOptions(statusSelect, 'active')
    expect(screen.queryByText('待确认约定')).toBeNull()
    expect(screen.getByText('项目重要约定')).toBeTruthy()

    await userEvent.selectOptions(statusSelect, 'all')
    expect(screen.getByText('待确认约定')).toBeTruthy()
  })

  it('切换到策略标签可切换自动记忆开关', async () => {
    const updateSettings = vi.fn(async () => true)
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
        { locale: 'zh-CN', providers: [] },
        updateSettings,
      ),
    )
    await screen.findByText('项目重要约定')
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))
    const autoMemory = await screen.findByRole('switch', { name: '允许 Agent 自动记忆' })
    expect(autoMemory.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(autoMemory)
    expect(updateSettings).toHaveBeenCalledWith({ agentAutoMemory: true })
  })

  it('新建记忆时可设置重要度并立即钉选', async () => {
    const createMemory = vi.fn(async () => richEntries[0])
    const pinMemory = vi.fn(async () => true)
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        createMemory,
        projects,
        undefined,
        undefined,
        undefined,
        pinMemory,
      ),
    )
    await screen.findByText('项目重要约定')
    await userEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    await userEvent.type(screen.getByRole('textbox', { name: '内容' }), '核心约定')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '重要度' }), '1')
    await userEvent.click(screen.getByRole('checkbox', { name: /立即钉选/ }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(createMemory).toHaveBeenCalledWith({
        scope: 'global',
        content: '核心约定',
        importance: 1,
      }),
    )
    await waitFor(() => expect(pinMemory).toHaveBeenCalledWith('sPinned', true))
  })

  it('卡片钉选后重新读取列表，编辑可取消', async () => {
    const listMemories = vi.fn(async () => [...richEntries])
    wrap(<MemorySettings />, makeStore(listMemories, undefined, projects))
    await screen.findByText('会话钉选约定')

    await userEvent.click(screen.getAllByRole('button', { name: '钉选' })[0]!)
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2))

    await userEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    expect(screen.getByRole('textbox', { name: '编辑' })).toBeTruthy()
    await userEvent.click(screen.getAllByRole('button', { name: '取消' })[0]!)
    expect(screen.queryByRole('textbox', { name: '编辑' })).toBeNull()
  })

  it('支持单条审批、取消钉选、行内编辑保存与删除，以及横幅筛选切换', async () => {
    const listMemories = vi.fn(async () => [...richEntries])
    const respondMemory = vi.fn(async () => true)
    const pinMemory = vi.fn(async () => true)
    const updateMemory = vi.fn(async () => true)
    const deleteMemory = vi.fn(async () => true)
    wrap(
      <MemorySettings />,
      makeStore(
        listMemories,
        undefined,
        projects,
        undefined,
        undefined,
        respondMemory,
        pinMemory,
        updateMemory,
        deleteMemory,
      ),
    )
    await screen.findByText('待确认约定')

    // 横幅“只看待确认”来回切换
    await userEvent.click(screen.getByRole('button', { name: '只看待确认' }))
    expect(screen.queryByText('项目重要约定')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '只看待确认' }))
    expect(await screen.findByText('项目重要约定')).toBeTruthy()

    // 单条记住与忽略（含失败分支）
    respondMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await userEvent.click(screen.getByRole('button', { name: '记住' }))
    await waitFor(() => expect(respondMemory).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('button', { name: '忽略' }))
    await waitFor(() => expect(respondMemory).toHaveBeenCalledTimes(2))

    // 取消钉选（含失败分支）
    pinMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await userEvent.click(screen.getAllByRole('button', { name: '取消钉选' })[0]!)
    await waitFor(() => expect(pinMemory).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getAllByRole('button', { name: '取消钉选' })[0]!)
    await waitFor(() => expect(pinMemory).toHaveBeenCalledTimes(2))

    // 行内编辑：未改动直接关闭 + 保存失败 + 保存成功
    await userEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(updateMemory).not.toHaveBeenCalled()

    updateMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await userEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!)
    const editor = screen.getByRole('textbox', { name: '编辑' })
    await userEvent.clear(editor)
    await userEvent.type(editor, '已更新的会话钉选约定')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updateMemory).toHaveBeenCalledTimes(2))

    // 行内删除：取消 + 删除失败 + 删除成功
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(deleteMemory).not.toHaveBeenCalled()

    deleteMemory.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!)
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledTimes(2))
  })

  it('支持在提取与策略页配置嵌入模型、测试连接并查看索引状态', async () => {
    const updateSettings = vi.fn(async () => true)
    const getMemoryEmbeddingStatus = vi.fn(async () => ({
      configured: false,
      indexed: 2,
      total: 5,
    }))
    const testMemoryEmbedding = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, dims: 1536 })
      .mockResolvedValueOnce({ ok: false, error: '404 Not Found' })

    const baseStore = makeStore(undefined, undefined, [], undefined, updateSettings)
    const state = {
      ...baseStore.getState(),
      settings: {
        ...baseStore.getState().settings!,
        providers: [
          {
            id: 'openai',
            kind: 'openai' as const,
            displayName: 'OpenAI',
            baseUrl: 'https://api.openai.com/v1',
            models: [{ id: 'gpt-4o', contextWindow: 128_000, maxOutputTokens: 4096 }],
          },
          {
            id: 'claude',
            kind: 'anthropic' as const,
            displayName: 'Anthropic',
            baseUrl: 'https://api.anthropic.com',
            models: [{ id: 'claude-3-7', contextWindow: 200_000, maxOutputTokens: 8192 }],
          },
        ],
      },
      getMemoryEmbeddingStatus,
      testMemoryEmbedding,
    }
    const store = {
      getState: () => state,
      subscribe: baseStore.subscribe,
    } as unknown as SessionStore

    wrap(<MemorySettings />, store)
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))

    expect(await screen.findByText('已向量化 2 / 5 条活跃记忆')).toBeTruthy()
    const anthropicOption = screen.getByRole('option', {
      name: 'Anthropic（不支持嵌入接口）',
    }) as HTMLOptionElement
    expect(anthropicOption.disabled).toBe(true)

    const select = screen.getByLabelText('嵌入供应商')
    await userEvent.selectOptions(select, 'openai')
    expect(updateSettings).toHaveBeenCalledWith({
      memoryEmbeddingModel: { providerId: 'openai', modelId: 'text-embedding-3-small' },
    })

    await userEvent.click(screen.getByRole('button', { name: '测试连接' }))
    expect(await screen.findByText('连接正常（1536 维）')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '测试连接' }))
    expect(await screen.findByText('连接失败：404 Not Found')).toBeTruthy()

    await userEvent.selectOptions(select, '')
    expect(updateSettings).toHaveBeenCalledWith({ memoryEmbeddingModel: null })
  })

  it('支持切换 Gemini、编辑与清空模型、失焦/回车提交和未知测试错误', async () => {
    const updateSettings = vi.fn(async () => true)
    const getMemoryEmbeddingStatus = vi.fn(async () => undefined)
    const testMemoryEmbedding = vi.fn(async () => ({ ok: false }))
    const baseStore = makeStore(undefined, undefined, [], undefined, updateSettings)
    const state = {
      ...baseStore.getState(),
      settings: {
        ...baseStore.getState().settings!,
        providers: [
          {
            id: 'openai',
            kind: 'openai' as const,
            displayName: 'OpenAI',
            baseUrl: 'https://api.openai.com/v1',
            models: [{ id: 'gpt-4o', contextWindow: 128_000, maxOutputTokens: 4096 }],
          },
          {
            id: 'gemini',
            kind: 'gemini' as const,
            displayName: 'Gemini',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            models: [],
          },
        ],
      },
      getMemoryEmbeddingStatus,
      testMemoryEmbedding,
    }
    const store = {
      getState: () => state,
      subscribe: baseStore.subscribe,
    } as unknown as SessionStore

    wrap(<MemorySettings />, store)
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))
    const select = await screen.findByLabelText('嵌入供应商')
    await userEvent.selectOptions(select, 'gemini')
    expect(updateSettings).toHaveBeenCalledWith({
      memoryEmbeddingModel: { providerId: 'gemini', modelId: 'text-embedding-004' },
    })

    const modelInput = screen.getByLabelText('嵌入模型 ID')
    expect((modelInput as HTMLInputElement).value).toBe('text-embedding-004')
    await userEvent.clear(modelInput)
    await userEvent.tab()
    await waitFor(() =>
      expect(updateSettings).toHaveBeenLastCalledWith({ memoryEmbeddingModel: null }),
    )

    await userEvent.type(modelInput, 'text-embedding-005')
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(updateSettings).toHaveBeenLastCalledWith({
        memoryEmbeddingModel: { providerId: 'gemini', modelId: 'text-embedding-005' },
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: '测试连接' }))
    expect(await screen.findByText('连接失败：Unknown error')).toBeTruthy()
  })

  it('缺少嵌入状态与测试连接接口时保持可用', async () => {
    const updateSettings = vi.fn(async () => true)
    const baseStore = makeStore(undefined, undefined, [], undefined, updateSettings)
    const state = {
      ...baseStore.getState(),
      settings: {
        ...baseStore.getState().settings!,
        providers: [
          {
            id: 'openai',
            kind: 'openai' as const,
            displayName: 'OpenAI',
            baseUrl: 'https://api.openai.com/v1',
            models: [],
          },
        ],
      },
    }
    const store = {
      getState: () => state,
      subscribe: baseStore.subscribe,
    } as unknown as SessionStore

    wrap(<MemorySettings />, store)
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))
    const select = await screen.findByLabelText('嵌入供应商')
    await userEvent.selectOptions(select, 'openai')
    await userEvent.click(screen.getByRole('button', { name: '测试连接' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(updateSettings).toHaveBeenCalledWith({
      memoryEmbeddingModel: { providerId: 'openai', modelId: 'text-embedding-3-small' },
    })
  })

  it('重复选择已配置的供应商时保留当前模型', async () => {
    const updateSettings = vi.fn(async () => true)
    const baseStore = makeStore(undefined, undefined, [], undefined, updateSettings)
    const state = {
      ...baseStore.getState(),
      settings: {
        ...baseStore.getState().settings!,
        memoryEmbeddingModel: { providerId: 'openai', modelId: 'custom-embed' },
        providers: [
          {
            id: 'openai',
            kind: 'openai' as const,
            displayName: 'OpenAI',
            baseUrl: 'https://api.openai.com/v1',
            models: [],
          },
        ],
      },
    }
    const store = {
      getState: () => state,
      subscribe: baseStore.subscribe,
    } as unknown as SessionStore

    wrap(<MemorySettings />, store)
    await userEvent.click(screen.getByRole('radio', { name: '提取与策略' }))
    const select = await screen.findByLabelText('嵌入供应商')
    const modelInput = screen.getByLabelText('嵌入模型 ID') as HTMLInputElement
    expect(modelInput.value).toBe('custom-embed')
    fireEvent.change(select, { target: { value: 'openai' } })
    expect(updateSettings).toHaveBeenCalledWith({
      memoryEmbeddingModel: { providerId: 'openai', modelId: 'custom-embed' },
    })
  })
})
