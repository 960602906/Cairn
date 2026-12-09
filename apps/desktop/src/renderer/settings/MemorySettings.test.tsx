// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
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
) =>
  createStore<Record<string, unknown>>(() => ({
    listMemories,
    createMemory,
    updateMemory: vi.fn(async () => true),
    deleteMemory: vi.fn(async () => true),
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

  it('概览指标统计生效、钉选、待确认与覆盖项目，并估算注入预算', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
      ),
    )
    await screen.findByText('项目重要约定')
    expect(screen.getByRole('button', { name: /^7\s*已生效$/ }).textContent).toContain('7')
    expect(screen.getByRole('button', { name: /^2\s*已钉选$/ }).textContent).toContain('2')
    expect(screen.getByRole('button', { name: /^1\s*待确认$/ }).textContent).toContain('1')
    expect(screen.getByRole('button', { name: /^3\s*覆盖项目$/ }).textContent).toContain('3')
    expect(screen.getByText(/Core 0\.1 KB · Recall 余量 5\.9 KB \/ 6 KB/)).toBeTruthy()
    expect(screen.getByText('用过 2 次')).toBeTruthy()
    expect(screen.getByText('未知项目约定')).toBeTruthy()
  })

  it('点击概览指标快速筛选，再次点击取消钉选筛选', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
      ),
    )
    await screen.findByText('项目重要约定')

    await userEvent.click(screen.getByRole('button', { name: /^2\s*已钉选$/ }))
    expect(screen.getByText('会话钉选约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^2\s*已钉选$/ }))
    expect(await screen.findByText('项目重要约定')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: /^7\s*已生效$/ }))
    expect(screen.queryByText('待确认约定')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: /^1\s*待确认$/ }))
    expect(screen.getByText('待确认约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: /^3\s*覆盖项目$/ }))
    expect(screen.getByRole('combobox', { name: '按项目筛选' })).toBeTruthy()
    expect(screen.queryByText('全局约定')).toBeNull()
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

    await userEvent.click(screen.getByRole('radio', { name: '本会话' }))
    expect(screen.getByText('会话钉选约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.click(screen.getByRole('radio', { name: '所有项目' }))
    expect(screen.getByText('全局约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()

    await userEvent.click(screen.getByRole('radio', { name: '本项目' }))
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

  it('状态芯片可筛选并可再次点击取消', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
      ),
    )
    await screen.findByText('项目重要约定')

    await userEvent.click(screen.getByRole('button', { name: '仅看已钉选' }))
    expect(screen.getByText('会话钉选约定')).toBeTruthy()
    expect(screen.queryByText('项目重要约定')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '仅看已钉选' }))
    expect(await screen.findByText('项目重要约定')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '仅看已生效' }))
    expect(screen.queryByText('待确认约定')).toBeNull()

    // 顶部项目指标卡片可点击筛选，再次点击恢复全部并同步 aria-pressed
    const projMetric = screen.getByRole('button', { name: /覆盖项目/ })
    expect(projMetric.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(projMetric)
    expect(projMetric.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(projMetric)
    expect(projMetric.getAttribute('aria-pressed')).toBe('false')
  })

  it('从策略摘要进入策略页，并可切换自动记忆开关', async () => {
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
    await userEvent.click(screen.getByRole('button', { name: /自动提取：/ }))
    const autoMemory = await screen.findByRole('switch', { name: '允许 Agent 自动记忆' })
    expect(autoMemory.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(autoMemory)
    expect(updateSettings).toHaveBeenCalledWith({ agentAutoMemory: true })
  })

  it('策略摘要显示自动落库与允许敏感属性', async () => {
    wrap(
      <MemorySettings />,
      makeStore(
        vi.fn(async () => [...richEntries]),
        undefined,
        projects,
        {
          locale: 'zh-CN',
          providers: [],
          agentAutoMemory: true,
          allowSensitiveMemory: true,
        },
      ),
    )
    await screen.findByText('项目重要约定')
    const summary = screen.getByRole('button', { name: /自动提取：/ })
    expect(summary.textContent).toContain('自动落库')
    expect(summary.textContent).toContain('允许')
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
})
