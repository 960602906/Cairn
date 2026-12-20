// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { AgentSummary } from '@cairn/protocol'
import { agentStatus, filterAgents, AgentsPage } from './AgentsPage.js'
import { agentName } from './model.js'
import { SessionStoreContext } from '../store-context.js'
import { createSessionStore } from '../session-store.js'
import type { MainApi } from '../api.js'

const i18n = createI18n('zh-CN')

afterEach(cleanup)

const mockAgents: AgentSummary[] = [
  {
    agentId: 'builtin.coder',
    source: 'builtin',
    version: 1,
    status: 'published',
    hasDraft: false,
    archived: false,
    name: { 'zh-CN': '编程助手', 'en-US': 'Coding Assistant' },
    description: { 'zh-CN': '编写代码', 'en-US': 'Code helper' },
    modelMode: 'inherit',
    updatedAt: 1000,
  },
  {
    agentId: 'user.reviewer',
    source: 'user',
    version: 2,
    status: 'published',
    hasDraft: true,
    archived: false,
    name: { 'zh-CN': '代码审查员' },
    description: { 'zh-CN': '审查代码规范' },
    modelMode: 'fixed',
    model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    updatedAt: 2000,
  },
  {
    agentId: 'user.draft_only',
    source: 'user',
    version: 0,
    status: 'draft',
    hasDraft: true,
    archived: false,
    name: { 'en-US': 'Draft Agent' },
    description: {},
    modelMode: 'inherit',
    updatedAt: 3000,
  },
  {
    agentId: 'user.archived',
    source: 'user',
    version: 1,
    status: 'published',
    hasDraft: false,
    archived: true,
    name: { 'zh-CN': '已归档' },
    description: {},
    modelMode: 'inherit',
    updatedAt: 4000,
  },
]

describe('AgentsPage utilities', () => {
  it('extracts agentName accurately with fallbacks', () => {
    expect(agentName(mockAgents[0]!, 'zh-CN')).toBe('编程助手')
    expect(agentName(mockAgents[0]!, 'en-US')).toBe('Coding Assistant')
    expect(agentName(mockAgents[1]!, 'en-US')).toBe('代码审查员')
    expect(agentName({ ...mockAgents[3]!, name: {} }, 'zh-CN')).toBe('user.archived')
  })

  it('determines agentStatus accurately', () => {
    expect(agentStatus(mockAgents[0]!)).toBe('published')
    expect(agentStatus(mockAgents[1]!)).toBe('dirty')
    expect(agentStatus(mockAgents[2]!)).toBe('draft')
    expect(agentStatus(mockAgents[3]!)).toBe('archived')
  })

  it('filters agents by category and text search', () => {
    // all (excludes archived)
    const all = filterAgents(mockAgents, 'all', '')
    expect(all.map((a) => a.agentId)).toEqual(['builtin.coder', 'user.reviewer', 'user.draft_only'])

    // builtin
    const builtin = filterAgents(mockAgents, 'builtin', '')
    expect(builtin.map((a) => a.agentId)).toEqual(['builtin.coder'])

    // user
    const user = filterAgents(mockAgents, 'user', '')
    expect(user.map((a) => a.agentId)).toEqual(['user.reviewer', 'user.draft_only'])

    // draft
    const drafts = filterAgents(mockAgents, 'draft', '')
    expect(drafts.map((a) => a.agentId)).toEqual(['user.draft_only'])

    // archived
    const archived = filterAgents(mockAgents, 'archived', '')
    expect(archived.map((a) => a.agentId)).toEqual(['user.archived'])

    // search by name / query
    const searchName = filterAgents(mockAgents, 'all', '审查')
    expect(searchName.map((a) => a.agentId)).toEqual(['user.reviewer'])

    const searchEn = filterAgents(mockAgents, 'all', 'coding')
    expect(searchEn.map((a) => a.agentId)).toEqual(['builtin.coder'])
  })
})

describe('AgentsPage component', () => {
  it('renders list of agents and handles actions', async () => {
    const onOpen = vi.fn()
    const fakeApi = {
      request: async (method: string) => {
        if (method === 'agent.list') return { agents: mockAgents }
        return undefined
      },
      on: () => () => {},
    }
    const store = createSessionStore(fakeApi as unknown as MainApi)
    // 固定模型按设置里的显示名展示。
    store.setState({
      settings: {
        locale: 'zh-CN',
        providers: [
          {
            id: 'deepseek',
            kind: 'openai',
            displayName: 'DeepSeek',
            baseUrl: 'https://api.deepseek.com',
            models: [
              {
                id: 'deepseek-chat',
                displayName: 'DeepSeek Chat',
                contextWindow: 64_000,
                maxOutputTokens: 8_000,
                supportsTools: true,
                supportsParallelToolCalls: true,
                supportsReasoning: false,
              },
            ],
          },
        ],
      },
    })
    await store.getState().refreshAgents()

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentsPage onOpen={onOpen} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )

    expect(screen.getByText('编程助手')).toBeDefined()
    expect(screen.getByText('代码审查员')).toBeDefined()
    expect(screen.getByText('DeepSeek · DeepSeek Chat')).toBeDefined()

    // Click card opens editor
    fireEvent.click(screen.getByText('代码审查员'))
    expect(onOpen).toHaveBeenCalledWith('user.reviewer')

    // Search box
    const searchInput = screen.getByPlaceholderText(/搜索/i)
    fireEvent.change(searchInput, { target: { value: '代码审查' } })
    expect(screen.getByText('代码审查员')).toBeDefined()
    expect(screen.queryByText('编程助手')).toBeNull()

    // 搜索不到时提示没有匹配项。
    fireEvent.change(searchInput, { target: { value: '不存在的名字' } })
    expect(screen.getByText('没有匹配的 Agent')).toBeDefined()

    // 归档筛选单独显示已归档的 Agent。
    fireEvent.change(searchInput, { target: { value: '' } })
    fireEvent.click(screen.getByRole('radio', { name: '已归档' }))
    expect(screen.getAllByText('已归档').length).toBeGreaterThan(0)
    expect(screen.queryByText('编程助手')).toBeNull()
  })

  it('shows project agents and refreshes with the active session', async () => {
    const requests: unknown[] = []
    const projectAgent: AgentSummary = {
      ...mockAgents[0]!,
      agentId: 'project:p1:reviewer',
      source: 'project',
      name: { 'zh-CN': '项目评审员', 'en-US': 'Project Reviewer' },
      description: { 'zh-CN': '来自项目', 'en-US': 'From project' },
      projectId: 'p1',
      filePath: '.cairn/agents/reviewer.md',
      shadowed: false,
    }
    const fakeApi = {
      request: async (method: string, params: unknown) => {
        if (method === 'agent.list') {
          requests.push(params)
          return { agents: [...mockAgents, projectAgent] }
        }
        return undefined
      },
      on: () => () => {},
    }
    const store = createSessionStore(fakeApi as unknown as MainApi)
    await store.getState().refreshAgents()
    requests.length = 0
    store.setState({ activeSessionId: 's1' })

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentsPage onOpen={vi.fn()} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )

    expect(await screen.findByText('项目评审员')).toBeDefined()
    expect(screen.getByText('项目只读')).toBeDefined()
    await waitFor(() => expect(requests).toContainEqual({ includeArchived: true, sessionId: 's1' }))
  })

  it('shows the custom empty state only under the custom filter', async () => {
    const fakeApi = {
      request: async (method: string) => {
        if (method === 'agent.list') return { agents: [mockAgents[0]!] }
        return undefined
      },
      on: () => () => {},
    }
    const store = createSessionStore(fakeApi as unknown as MainApi)
    await store.getState().refreshAgents()

    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreContext.Provider value={store}>
          <AgentsPage onOpen={vi.fn()} />
        </SessionStoreContext.Provider>
      </I18nextProvider>,
    )

    // 全部筛选下列出内置 Agent，不再用一句孤立的提示占位。
    expect(screen.getByText('编程助手')).toBeDefined()
    expect(screen.queryByText('还没有自定义 Agent')).toBeNull()

    // 自定义筛选下用空状态卡片说明创建方式，没有额外的新建按钮。
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }))
    expect(screen.getByText('还没有自定义 Agent')).toBeDefined()
    expect(screen.getByText(/点右上角/)).toBeDefined()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
