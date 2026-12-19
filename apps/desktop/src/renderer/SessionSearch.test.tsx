// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import type { ProjectSummary, SessionSummary, Settings } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { App } from './App.js'
import { createSessionStore } from './session-store.js'
import { SEARCH_LIMIT, highlightParts, searchSessions } from './SessionSearch.js'

afterEach(() => {
  cleanup()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

const summary = (sessionId: string, title: string, projectPath = '/work/api'): SessionSummary => ({
  sessionId,
  title,
  projectPath,
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
})

const PROJECTS: ProjectSummary[] = [
  { projectId: 'p1', name: 'API 服务', path: '/work/api', createdAt: 1 },
]
const SESSIONS = [
  summary('a', '修复登录失败'),
  summary('b', 'Refactor parser', '/work/web'),
  summary('c', ''),
]

function setup(
  sessions: SessionSummary[] = SESSIONS,
  settings: Partial<Settings> = { providers: [] },
  projects: ProjectSummary[] = PROJECTS,
) {
  const request = vi.fn(async (method: string, params?: { query?: string }) => {
    switch (method) {
      case 'session.list':
        return { sessions }
      case 'project.list':
        return { projects }
      case 'settings.get':
        return { locale: 'zh-CN', ...settings }
      case 'settings.shell':
        return { detected: 'bash', options: ['auto'] }
      case 'session.subscribe':
        return { events: [], lastSeq: 0 }
      case 'session.searchText':
        if (params?.query === 'boom') throw new Error('boom')
        return {
          hits:
            params?.query === '登录' ? [{ sessionId: 'c', snippet: '…用旧版登录接口举例…' }] : [],
        }
      default:
        return {}
    }
  })
  const api = { ready: async () => {}, request, on: () => () => {} } as unknown as MainApi
  const store = createSessionStore(api)
  render(<App i18n={createI18n('zh-CN')} store={store} />)
  return { request, store }
}

const press = (key: string) => userEvent.keyboard(key)

describe('searchSessions', () => {
  it('matches every term in the title or project name, case-insensitively', () => {
    const names = (query: string, limit?: number) =>
      searchSessions(SESSIONS, PROJECTS, query, limit).map((r) => [r.session.sessionId, r.project])
    expect(names('')).toEqual([
      ['a', 'API 服务'],
      ['b', 'web'],
      ['c', 'API 服务'],
    ])
    expect(names('登录')).toEqual([['a', 'API 服务']])
    expect(names('api 登录')).toEqual([['a', 'API 服务']])
    expect(names('PARSER web')).toEqual([['b', 'web']])
    expect(names('parser api')).toEqual([])
    expect(names('', 2)).toHaveLength(2)
  })

  it('includes sessions whose messages match and attaches their snippet', () => {
    const snippets = new Map([['c', '…用旧版登录接口举例…']])
    const results = searchSessions(SESSIONS, PROJECTS, '登录', SEARCH_LIMIT, undefined, snippets)
    expect(results.map((result) => [result.session.sessionId, result.snippet])).toEqual([
      ['a', undefined],
      ['c', '…用旧版登录接口举例…'],
    ])
    expect(results[1]?.project).toBe('API 服务')
  })
})

describe('highlightParts', () => {
  it('splits text into case-insensitive matches for every term', () => {
    expect(highlightParts('Fix Login, fix logout', 'fix')).toEqual([
      { text: 'Fix', match: true },
      { text: ' Login, ', match: false },
      { text: 'fix', match: true },
      { text: ' logout', match: false },
    ])
    expect(highlightParts('API 服务', 'api 登录')).toEqual([
      { text: 'API', match: true },
      { text: ' 服务', match: false },
    ])
  })

  it('prefers longer terms and escapes regular-expression characters', () => {
    expect(highlightParts('C++ parser', 'c++ c')).toEqual([
      { text: 'C++', match: true },
      { text: ' parser', match: false },
    ])
  })

  it('returns the whole text when the query is empty', () => {
    expect(highlightParts('修复登录失败', '')).toEqual([{ text: '修复登录失败', match: false }])
    expect(highlightParts('', '登录')).toEqual([])
  })
})

describe('SessionSearch', () => {
  it('opens from the sidebar, filters and opens a session with the keyboard', async () => {
    const { store } = setup()
    await userEvent.click(await screen.findByRole('button', { name: '搜索对话' }))
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    const options = () => within(dialog).getAllByRole('option')
    await waitFor(() => expect(options()).toHaveLength(3))
    expect(options().map((o) => o.textContent)).toEqual([
      '修复登录失败API 服务',
      'Refactor parserweb',
      '未命名会话API 服务',
    ])
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true')
    expect(within(options()[1]!).getByTitle('Refactor parser')).toBeTruthy()

    await press('{ArrowDown}')
    expect(options()[1]!.getAttribute('aria-selected')).toBe('true')
    await press('{ArrowUp}{ArrowUp}')
    expect(options()[2]!.getAttribute('aria-selected')).toBe('true')

    await userEvent.type(within(dialog).getByRole('combobox'), 'parser')
    expect(options().map((o) => o.textContent)).toEqual(['Refactor parserweb'])
    await press('{Enter}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(store.getState().activeSessionId).toBe('b')
    // 宽窗口里搜索是从常驻侧栏打开的：选中会话后侧栏仍然展开。
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeTruthy()
  })

  it('ignores Enter and arrows while the input method is composing', async () => {
    const { store } = setup()
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    const options = () => within(dialog).getAllByRole('option')
    await waitFor(() => expect(options()).toHaveLength(3))
    const before = store.getState().activeSessionId
    const input = within(dialog).getByRole('combobox')
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(screen.queryByRole('dialog')).not.toBeNull()
    expect(store.getState().activeSessionId).toBe(before)
  })

  it('keeps the active result in view while navigating with the keyboard', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    setup()
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    await waitFor(() => expect(within(dialog).getAllByRole('option')).toHaveLength(3))
    scrollIntoView.mockClear()

    await press('{ArrowDown}')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toBe(within(dialog).getAllByRole('option')[1])
  })

  it('finds sessions by message text and shows the matching snippet', async () => {
    const { request } = setup()
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    await userEvent.type(within(dialog).getByRole('combobox'), '登录')

    // 标题命中的 a 在前，只在消息正文里命中的 c 在后（按会话列表顺序）
    await waitFor(() => expect(within(dialog).getAllByRole('option')).toHaveLength(2))
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['修复登录失败API 服务', '未命名会话API 服务…用旧版登录接口举例…'])
    expect(request).toHaveBeenCalledWith('session.searchText', { query: '登录' })

    // 没有消息命中的输入不会留下上一次的片段
    await userEvent.clear(within(dialog).getByRole('combobox'))
    await userEvent.type(within(dialog).getByRole('combobox'), 'parser')
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Refactor parserweb'])
    expect(within(dialog).queryByText('…用旧版登录接口举例…')).toBeNull()
  })

  it('highlights matches in titles, projects and message snippets', async () => {
    setup()
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    const input = within(dialog).getByRole('combobox')
    await userEvent.type(input, '登录')

    await waitFor(() => expect(within(dialog).getAllByRole('option')).toHaveLength(2))
    const [byTitle, bySnippet] = within(dialog).getAllByRole('option')
    expect(byTitle!.querySelectorAll('mark')).toHaveLength(1)
    expect(byTitle!.querySelector('mark')?.textContent).toBe('登录')
    expect(bySnippet!.querySelectorAll('mark')).toHaveLength(1)
    expect(bySnippet!.querySelector('mark')?.textContent).toBe('登录')

    // 标题和项目各命中一个词。
    await userEvent.clear(input)
    await userEvent.type(input, 'api 登录')
    await waitFor(() => expect(within(dialog).getAllByRole('option')).toHaveLength(1))
    const both = within(dialog).getAllByRole('option')[0]!
    expect([...both.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
      '登录',
      'API',
    ])
  })

  it('stops the searching state when the message search fails', async () => {
    setup()
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    await userEvent.type(within(dialog).getByRole('combobox'), 'boom')
    expect(await within(dialog).findByText('没有找到匹配的对话')).toBeTruthy()
  })

  it('opens with Ctrl+K, also from the settings page, and returns to the conversation', async () => {
    const { store } = setup()
    await userEvent.click(await screen.findByRole('button', { name: /^设置/ }))
    expect(await screen.findByRole('heading', { name: '通用与外观' })).toBeTruthy()
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    await userEvent.type(within(dialog).getByRole('combobox'), 'xyz')
    expect(await within(dialog).findByText('没有找到匹配的对话')).toBeTruthy()
    await userEvent.clear(within(dialog).getByRole('combobox'))
    await userEvent.click(within(dialog).getAllByRole('option')[0]!)
    expect(store.getState().activeSessionId).toBe('a')
    expect(screen.queryByRole('heading', { name: '通用与外观' })).toBeNull()

    // 再次打开时输入框是空的
    await press('{Control>}k{/Control}')
    const again = await screen.findByRole('dialog', { name: '搜索对话' })
    expect((within(again).getByRole('combobox') as HTMLInputElement).value).toBe('')
    await press('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says there are no conversations yet', async () => {
    setup([])
    await press('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '搜索对话' })
    expect(within(dialog).getByText('还没有会话')).toBeTruthy()
    // 没有结果时 Enter 不做任何事
    await press('{Enter}')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('NewSession workspace selection', () => {
  it('prefills the project chosen from a workspace row', async () => {
    setup([], { providers: [] }, [
      { projectId: 'p1', name: 'API 服务', path: '/work/api', createdAt: 1 },
      { projectId: 'p2', name: 'Web', path: '/work/web', createdAt: 2 },
    ])
    expect(
      (await screen.findByRole('button', { name: '工作空间：API 服务' })).getAttribute(
        'aria-label',
      ),
    ).toBe('工作空间：API 服务')
    const pencils = await screen.findAllByRole('button', { name: '新建会话' })
    await userEvent.click(pencils[1]!)
    await waitFor(() => expect(screen.getByRole('button', { name: '工作空间：Web' })).toBeTruthy())
  })
})
