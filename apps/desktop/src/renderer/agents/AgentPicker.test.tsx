// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { AgentSummary, AgentTeamSummary } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import {
  availableAgents,
  availableTeams,
  AgentPicker,
  pickerAgents,
  pickerTeams,
  type ComposerWorkMode,
  type CurrentTeam,
} from './AgentPicker.js'

afterEach(() => {
  cleanup()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

const agent = (agentId: string, name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  agentId,
  name: { 'zh-CN': name, 'en-US': agentId },
  description: {},
  source: 'user',
  archived: false,
  status: 'published',
  version: 1,
  hasDraft: false,
  modelMode: 'inherit',
  updatedAt: 1,
  ...extra,
})

const coder = agent('builtin.coder', '智能体', {
  source: 'builtin',
  description: { 'zh-CN': '默认的智能体' },
})
const explorer = agent('builtin.helper1', '代码探索员', { source: 'builtin' })
const reviewer = agent('builtin.helper2', '代码审查员', {
  source: 'builtin',
  version: 3,
  description: { 'zh-CN': '审查改动的正确性' },
})
const delegationExplorer = agent('builtin.explorer', '内置探索', { source: 'builtin' })
const delegationReviewer = agent('builtin.reviewer', '内置审查', { source: 'builtin' })
const delegationTester = agent('builtin.tester', '内置测试', { source: 'builtin' })
const custom = agent('user.custom', '前端审查员', {
  version: 2,
  description: { 'zh-CN': '检查界面实现' },
})
const draft = agent('user.draft', '草稿', { status: 'draft', version: 0 })
const archived = agent('user.archived', '旧助手', { archived: true })

const team = (overrides: Partial<AgentTeamSummary> = {}): AgentTeamSummary => ({
  teamId: 'user.team-1',
  source: 'user',
  name: { 'zh-CN': '日常协作', 'en-US': 'Daily pair' },
  description: { 'zh-CN': '主控分派给探索员' },
  pattern: 'delegate',
  coordinator: 'builtin.coder',
  members: ['builtin.explorer', 'builtin.tester'],
  memberCount: 2,
  archived: false,
  status: 'published',
  version: 2,
  hasDraft: false,
  updatedAt: 1,
  ...overrides,
})

describe('pickerAgents', () => {
  it('keeps only published, unarchived agents with a version and hides builtin delegation subagents', () => {
    expect(
      availableAgents([
        coder,
        draft,
        archived,
        delegationExplorer,
        delegationReviewer,
        delegationTester,
      ]).map((item) => item.agentId),
    ).toEqual(['builtin.coder'])
    expect(pickerAgents([coder, draft, archived], [], '')).toEqual([coder])
  })

  it('puts built-in agents first, then custom ones, and recently used first within a group', () => {
    const agents = [custom, coder, explorer, reviewer]
    expect(pickerAgents(agents, [], '').map((item) => item.agentId)).toEqual([
      'builtin.coder',
      'builtin.helper1',
      'builtin.helper2',
      'user.custom',
    ])
    expect(
      pickerAgents(agents, ['builtin.helper2', 'user.custom', 'builtin.coder'], '').map(
        (item) => item.agentId,
      ),
    ).toEqual(['builtin.helper2', 'builtin.coder', 'builtin.helper1', 'user.custom'])
    // 用过的自定义 Agent 仍排在内置之后。
    expect(pickerAgents(agents, ['user.custom'], '').map((item) => item.agentId)).toEqual([
      'builtin.coder',
      'builtin.helper1',
      'builtin.helper2',
      'user.custom',
    ])
    // 最近列表里不存在的 id 不影响其余顺序。
    expect(pickerAgents(agents, ['gone'], '').map((item) => item.agentId)).toEqual([
      'builtin.coder',
      'builtin.helper1',
      'builtin.helper2',
      'user.custom',
    ])
  })

  it('searches both languages, the description and the id', () => {
    const zh = agent('user.zh', '前端审查', { description: { 'zh-CN': '检查界面实现' } })
    const en = agent('user.en', 'Backend', { description: { 'en-US': 'Reviews the API' } })
    const agents = [coder, zh, en]
    const ids = (query: string) => pickerAgents(agents, [], query).map((item) => item.agentId)
    expect(ids('  审查 ')).toEqual(['user.zh'])
    expect(ids('reviews')).toEqual(['user.en'])
    expect(ids('builtin.coder')).toEqual(['builtin.coder'])
    expect(ids('nothing')).toEqual([])
  })
})

describe('pickerTeams', () => {
  it('keeps published, unarchived teams with a version and searches both languages', () => {
    const daily = team()
    const archivedTeam = team({ teamId: 'user.team-2', archived: true })
    const draftTeam = team({ teamId: 'user.team-3', status: 'draft', version: 0 })
    expect(availableTeams([daily, archivedTeam, draftTeam]).map((item) => item.teamId)).toEqual([
      'user.team-1',
    ])
    expect(pickerTeams([daily, archivedTeam], '')).toEqual([daily])
    expect(pickerTeams([daily], '日常').map((item) => item.teamId)).toEqual(['user.team-1'])
    expect(pickerTeams([daily], 'daily').map((item) => item.teamId)).toEqual(['user.team-1'])
    expect(pickerTeams([daily], '探索').map((item) => item.teamId)).toEqual(['user.team-1'])
    expect(pickerTeams([daily], 'user.team-1').map((item) => item.teamId)).toEqual(['user.team-1'])
    expect(pickerTeams([daily], 'missing')).toEqual([])
  })
})

function setup({
  agents = [coder, explorer, reviewer, draft, archived],
  teams = [] as AgentTeamSummary[],
  // `false` 表示模板列表还没读回来（store 里仍是 undefined），与“确实没有模板”区分开。
  teamsLoaded = true,
  recent = [] as string[],
  // `null` 表示会话还没有运行（主进程 Default 是内置智能体）。
  current = { id: 'builtin.coder', version: 1 } as { id: string; version: number } | null,
  team = undefined as CurrentTeam | undefined,
  disabled = false,
  onManage = undefined as (() => void) | undefined,
  onManageTeams = undefined as (() => void) | undefined,
  onSelect = undefined as ((agent: AgentSummary) => void) | undefined,
  onSelectTeam = undefined as ((team: AgentTeamSummary) => void) | undefined,
  onSelectMode = undefined as ((mode: ComposerWorkMode) => void) | undefined,
  planMode = false,
  goalMode = false,
  returnFocus = undefined as (() => void) | undefined,
} = {}) {
  const request = vi.fn(async () => {
    return {}
  })
  const api = {
    ready: () => Promise.resolve(),
    request,
    on: () => () => undefined,
  } as unknown as MainApi
  const store = createSessionStore(api)
  store.setState({ agents, teams: teamsLoaded ? teams : undefined, recentAgents: recent })
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <AgentPicker
          sessionId="s1"
          agent={current ?? undefined}
          team={team}
          disabled={disabled}
          onManage={onManage}
          onManageTeams={onManageTeams}
          onSelect={onSelect}
          onSelectTeam={onSelectTeam}
          onSelectMode={onSelectMode}
          planMode={planMode}
          goalMode={goalMode}
          returnFocus={returnFocus}
        />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  const trigger = () => screen.getByRole('button', { name: /^(切换 Agent|切换团队)：/ })
  return { request, store, trigger }
}

const anyListbox = () => screen.getByRole('listbox')
const options = () => within(anyListbox()).getAllByRole('option')
const enterMoreAgents = async () => {
  await userEvent.click(within(anyListbox()).getByText('更多 Agent'))
}
const enterTeams = async () => {
  await userEvent.click(within(anyListbox()).getByText('团队模板'))
}

describe('AgentPicker', () => {
  it('labels the current agent and falls back to the default or the raw id', () => {
    setup()
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
    cleanup()
    // 还没有运行时按主进程默认的内置智能体显示，并标为当前项。
    setup({ current: null })
    expect(screen.getByRole('button', { name: '切换 Agent：智能体' })).toBeTruthy()
    cleanup()
    setup({ current: { id: 'user.gone', version: 1 } })
    expect(screen.getByRole('button', { name: '切换 Agent：user.gone' })).toBeTruthy()
  })

  it('marks project agents as read-only from .cairn/agents', async () => {
    const projectAgent = agent('project:p1:reviewer', '项目评审员', {
      source: 'project',
      projectId: 'p1',
      filePath: '.cairn/agents/reviewer.md',
      shadowed: false,
      description: { 'zh-CN': '审查项目改动' },
    })
    const { trigger } = setup({ agents: [coder, projectAgent] })
    await userEvent.click(trigger())
    await enterMoreAgents()
    expect(screen.getByText('项目评审员')).toBeDefined()
    expect(screen.getAllByText('项目只读').length).toBeGreaterThan(0)
    expect(screen.getByText(/项目只读 · 来自 \.cairn\/agents\//)).toBeDefined()
  })

  it('marks the default agent as current before the first run', async () => {
    const { trigger } = setup({ current: null })
    await userEvent.click(trigger())
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true')
  })

  it('highlights the current agent when opened so Enter does not switch', async () => {
    const { request, trigger } = setup({ current: { id: 'builtin.helper2', version: 3 } })
    await userEvent.click(trigger())
    const entry = options().find((item) => item.getAttribute('data-active') === 'true')
    expect(entry?.textContent).toContain('更多 Agent')
    expect(entry?.textContent).toContain('当前：代码审查员')
    const search = screen.getByRole('combobox', { name: '搜索 Agent' })
    await userEvent.type(search, '{Enter}')
    expect(
      options().find((item) => item.getAttribute('data-active') === 'true')?.textContent,
    ).toContain('代码审查员')
    await userEvent.type(search, '{Enter}')
    expect(request).not.toHaveBeenCalledWith('session.setAgent', expect.anything())
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('highlights the bound team when opened', async () => {
    const { trigger } = setup({
      teams: [team()],
      team: { teamId: 'user.team-1', name: { 'zh-CN': '日常协作' } },
    })
    await userEvent.click(trigger())
    const active = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .find((row) => row.getAttribute('data-active') === 'true')
    expect(active?.textContent).toContain('日常协作')
  })

  it('listbox scrolls inside the portaled panel when vertical space is tight', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger())
    const box = await screen.findByRole('listbox', { name: '选择 Agent' })
    expect(box.className).toContain('overflow-y-auto')
    expect(box.className).toContain('flex-1')
    expect(box.className).toContain('py-1')
    expect(box.className).toContain('scroll-py-2')
    const panel = box.closest('[class*="max-h-[var(--radix-popper-available-height)]"]')
    expect(panel).not.toBeNull()
  })

  it('keeps the main list to built-in entries and lists extra agents on the second level', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger())
    // 主列表只有内置智能体与二级入口，不再平铺其它 Agent。
    expect(options().map((item) => item.textContent)).toEqual([
      expect.stringContaining('智能体'),
      expect.stringContaining('更多 Agent'),
    ])
    const more = options()[1]!
    expect(more.textContent).toContain('代码探索员 · 代码审查员')
    expect(more.textContent).toContain('2')
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true')
    expect(within(anyListbox()).getByText(/可委派给/)).toBeTruthy()

    await enterMoreAgents()
    expect(screen.getByRole('button', { name: '返回 更多 Agent' })).toBeTruthy()
    expect(options().map((item) => item.textContent)).toEqual([
      expect.stringContaining('代码探索员'),
      expect.stringContaining('代码审查员'),
    ])
    expect(options()[0]!.getAttribute('data-kind')).toBe('agent')
    // 内置 Agent 不显示版本号；用户 Agent 有描述时带出版本。
    expect(within(anyListbox()).getAllByText('内置').length).toBeGreaterThanOrEqual(2)
    expect(within(anyListbox()).getByText('审查改动的正确性')).toBeTruthy()
  })

  it('switches the session agent from the secondary list and records it as recently used', async () => {
    const { request, store, trigger } = setup()
    await userEvent.click(trigger())
    await enterMoreAgents()
    await userEvent.click(within(anyListbox()).getByText('代码审查员'))
    expect(request).toHaveBeenCalledWith('session.setAgent', {
      sessionId: 's1',
      agent: { id: 'builtin.helper2', version: 3 },
    })
    await waitFor(() => expect(store.getState().recentAgents).toEqual(['builtin.helper2']))
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('does nothing when the current agent is chosen again', async () => {
    const { request, trigger } = setup()
    await userEvent.click(trigger())
    await userEvent.click(within(anyListbox()).getByText('智能体'))
    expect(request).not.toHaveBeenCalledWith('session.setAgent', expect.anything())
  })

  it('filters by search and shows the empty state', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger())
    const search = screen.getByRole('combobox', { name: '搜索 Agent' })
    expect(document.activeElement).toBe(search)
    await userEvent.type(search, '审查')
    expect(options().map((item) => item.textContent)).toEqual([
      expect.stringContaining('代码审查员'),
    ])
    await userEvent.clear(search)
    await userEvent.type(search, 'zzz')
    expect(screen.queryAllByRole('option')).toEqual([])
    expect(screen.getByText('没有可选的 Agent')).toBeTruthy()
  })

  it('navigates with the arrow keys, enters a secondary list and picks with Enter', async () => {
    const { request, trigger } = setup()
    await userEvent.click(trigger())
    const search = screen.getByRole('combobox', { name: '搜索 Agent' })
    // 主列表第 2 项是“更多 Agent”：→ 进入二级列表并高亮第一个 Agent，再 Enter 确认。
    await userEvent.type(search, '{ArrowDown}{ArrowRight}{Enter}')
    expect(request).toHaveBeenCalledWith('session.setAgent', {
      sessionId: 's1',
      agent: { id: 'builtin.helper1', version: 1 },
    })
    expect(document.activeElement).toBe(trigger())
  })

  it('keeps the highlighted agent in view while navigating with the keyboard', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const { trigger } = setup()
    await userEvent.click(trigger())
    scrollIntoView.mockClear()
    await userEvent.type(screen.getByRole('combobox', { name: '搜索 Agent' }), '{ArrowDown}')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toBe(options()[1])
  })

  it('closes on Escape and returns focus to the trigger', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger())
    await userEvent.type(screen.getByRole('combobox', { name: '搜索 Agent' }), '{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('hands focus to the given target after choosing and after Escape', async () => {
    const returnFocus = vi.fn()
    const { trigger } = setup({ returnFocus })
    await userEvent.click(trigger())
    await enterMoreAgents()
    await userEvent.click(within(anyListbox()).getByText('代码审查员'))
    expect(returnFocus).toHaveBeenCalledTimes(1)

    await userEvent.click(trigger())
    await userEvent.type(screen.getByRole('combobox', { name: '搜索 Agent' }), '{Escape}')
    expect(returnFocus).toHaveBeenCalledTimes(2)
    expect(document.activeElement).not.toBe(trigger())
  })

  it('closes when clicking outside', async () => {
    setup()
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    await userEvent.click(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('resets the search when closed by clicking outside', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger())
    await userEvent.type(screen.getByRole('combobox', { name: '搜索 Agent' }), '审查')
    await userEvent.click(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()

    await userEvent.click(trigger())
    expect((screen.getByRole('combobox', { name: '搜索 Agent' }) as HTMLInputElement).value).toBe(
      '',
    )
    expect(options().map((item) => item.textContent)).toEqual([
      expect.stringContaining('智能体'),
      expect.stringContaining('更多 Agent'),
    ])
  })

  it('opens with Ctrl+. and does not open while running', async () => {
    setup()
    fireEvent.keyDown(window, { key: '.', ctrlKey: true })
    expect(await screen.findByRole('listbox', { name: '选择 Agent' })).toBeTruthy()
    // 选择器自己开着时快捷键交给候选列表，不再重复处理。
    fireEvent.keyDown(window, { key: '.', ctrlKey: true })
    expect(screen.getByRole('listbox', { name: '选择 Agent' })).toBeTruthy()
    cleanup()

    const { trigger } = setup({ disabled: true })
    expect((trigger() as HTMLButtonElement).disabled).toBe(true)
    expect(trigger().getAttribute('title')).toBe('运行结束后可切换')
    fireEvent.keyDown(window, { key: '.', ctrlKey: true, metaKey: false })
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keeps an archived current agent visible but not selectable', async () => {
    const { request, trigger } = setup({
      agents: [coder, archived],
      current: { id: 'user.archived', version: 1 },
    })
    expect(screen.getByRole('button', { name: '切换 Agent：旧助手' })).toBeTruthy()
    await userEvent.click(trigger())
    const row = within(anyListbox()).getByRole('option', { name: /旧助手/ })
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(within(row).getByText('已归档')).toBeTruthy()
    await userEvent.click(row)
    expect(request).not.toHaveBeenCalledWith('session.setAgent', expect.anything())
  })

  it('keeps an unavailable bound team visible but not selectable', async () => {
    const archivedTeam = team({ archived: true })
    const { request, trigger } = setup({
      teams: [archivedTeam],
      team: { teamId: archivedTeam.teamId, name: archivedTeam.name },
    })
    expect(screen.getByRole('button', { name: '切换团队：日常协作' })).toBeTruthy()
    await userEvent.click(trigger())
    const box = await screen.findByRole('listbox', { name: '选择 Agent 或团队' })
    const row = within(box).getByRole('option', { name: /日常协作/ })
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.getAttribute('aria-selected')).toBe('true')
    expect(within(row).getByText('已归档或不可用')).toBeTruthy()
    await userEvent.click(row)
    expect(request).not.toHaveBeenCalledWith('session.setTeam', expect.anything())
  })

  it('does not treat a bound team as unavailable before the list loads', async () => {
    setup({ teams: [team()], teamsLoaded: false, team: team() })
    await userEvent.click(screen.getByRole('button', { name: '切换团队：日常协作' }))
    expect(await screen.findByRole('listbox', { name: '选择 Agent 或团队' })).toBeTruthy()
    expect(screen.queryByText('已归档或不可用')).toBeNull()
  })

  it('shows the latest team name on the trigger, falling back when unavailable', async () => {
    const renamed = team({ name: { 'zh-CN': '新名字', 'en-US': 'New name' } })
    const binding = { teamId: renamed.teamId, name: { 'zh-CN': '旧名字' } }
    setup({ teams: [renamed], team: binding })
    expect(screen.getByRole('button', { name: '切换团队：新名字' })).toBeTruthy()
    cleanup()

    setup({ teams: [team({ archived: true, name: renamed.name })], team: binding })
    expect(screen.getByRole('button', { name: '切换团队：旧名字' })).toBeTruthy()
    cleanup()

    // 列表里找不到主控时如实显示 id。
    setup({ agents: [coder], teams: [team({ coordinator: 'user.missing' })] })
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    await screen.findByRole('listbox', { name: '选择 Agent 或团队' })
    await enterTeams()
    expect(within(anyListbox()).getByText(/主控 user\.missing/)).toBeTruthy()
  })

  it('hands the choice to the caller in new-session mode', async () => {
    const onSelect = vi.fn()
    const { request, trigger } = setup({ onSelect })
    await userEvent.click(trigger())
    await enterMoreAgents()
    await userEvent.click(within(anyListbox()).getByText('代码审查员'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'builtin.helper2' }))
    expect(request).not.toHaveBeenCalledWith('session.setAgent', expect.anything())
  })

  it('opens Manage agents from the menu footer', async () => {
    const onManage = vi.fn()
    const { trigger } = setup({ onManage })
    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('button', { name: '管理 Agents' }))
    expect(onManage).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('closes from the manage action with Escape instead of opening settings', async () => {
    const onManage = vi.fn()
    const { trigger } = setup({ onManage })
    await userEvent.click(trigger())
    const manage = screen.getByRole('button', { name: '管理 Agents' })
    manage.focus()
    await userEvent.keyboard('{Escape}')
    expect(onManage).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('opens Manage teams from the menu footer and supports Escape', async () => {
    const onManageTeams = vi.fn()
    const { trigger } = setup({ onManageTeams })
    await userEvent.click(trigger())
    const manage = screen.getByRole('button', { name: '管理团队' })
    manage.focus()
    await userEvent.keyboard('{Escape}')
    expect(onManageTeams).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(document.activeElement).toBe(trigger())

    await userEvent.click(trigger())
    await userEvent.click(screen.getByRole('button', { name: '管理团队' }))
    expect(onManageTeams).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('shows both manage entries when both callbacks are provided', async () => {
    const onManage = vi.fn()
    const onManageTeams = vi.fn()
    setup({ onManage, onManageTeams })
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    await userEvent.click(screen.getByRole('button', { name: '管理 Agents' }))
    expect(onManage).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: /^切换 Agent：/ }))
    await userEvent.click(screen.getByRole('button', { name: '管理团队' }))
    expect(onManageTeams).toHaveBeenCalledTimes(1)
  })

  it('toggles from the trigger', async () => {
    const { trigger } = setup()
    await userEvent.click(trigger())
    expect(screen.getByRole('listbox', { name: '选择 Agent' })).toBeTruthy()
    await userEvent.click(trigger())
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('collapses team templates into an entry and shows the bound team there', async () => {
    const { trigger } = setup({ teams: [team()], team: team() })
    expect(screen.getByRole('button', { name: '切换团队：日常协作' })).toBeTruthy()
    await userEvent.click(trigger())
    const box = await screen.findByRole('listbox', { name: '选择 Agent 或团队' })
    const rows = within(box).getAllByRole('option')
    expect(rows[0]!.textContent).toContain('智能体')
    expect(rows[0]!.textContent).toContain('内置')
    // 绑定团队时当前根 Agent 是主控，不把它标成当前选择。
    expect(rows[0]!.getAttribute('aria-selected')).toBe('false')
    const entry = rows.find((row) => row.getAttribute('data-kind') === 'teams-entry')
    expect(entry).toBeTruthy()
    expect(entry!.textContent).toContain('团队模板')
    expect(entry!.textContent).toContain('当前：日常协作')
    expect(entry!.getAttribute('aria-selected')).toBe('true')
    // 主列表不再平铺团队模板。
    expect(box.querySelectorAll('[data-kind="team"]')).toHaveLength(0)
    expect(within(box).getByText('单个 Agent')).toBeTruthy()

    await enterTeams()
    const teamRow = options().find((row) => row.textContent?.includes('日常协作'))
    expect(teamRow).toBeTruthy()
    expect(teamRow!.textContent).toContain('2 名成员')
    expect(teamRow!.textContent).toContain('主控 智能体')
    expect(teamRow!.getAttribute('aria-selected')).toBe('true')
  })

  it('switches the session team and can leave it by choosing an agent', async () => {
    const { request, trigger } = setup({ teams: [team()] })
    await userEvent.click(trigger())
    await enterTeams()
    await userEvent.click(within(anyListbox()).getByText('日常协作'))
    expect(request).toHaveBeenCalledWith('session.setTeam', {
      sessionId: 's1',
      teamId: 'user.team-1',
    })
    cleanup()

    const second = setup({ teams: [team()], team: team() })
    await userEvent.click(second.trigger())
    await screen.findByRole('listbox', { name: '选择 Agent 或团队' })
    await enterMoreAgents()
    await userEvent.click(within(anyListbox()).getByText('代码审查员'))
    // 团队的主控就是当前 Agent：仍然要显式切回单个 Agent，主进程会顺带清除绑定。
    expect(second.request).toHaveBeenCalledWith('session.setAgent', {
      sessionId: 's1',
      agent: { id: 'builtin.helper2', version: 3 },
    })
  })

  it('hands team choices to the caller in new-session mode', async () => {
    const onSelectTeam = vi.fn()
    const { request, trigger } = setup({ teams: [team()], onSelectTeam })
    await userEvent.click(trigger())
    await enterTeams()
    await userEvent.click(within(anyListbox()).getByText('日常协作'))
    expect(onSelectTeam).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'user.team-1' }))
    expect(request).not.toHaveBeenCalledWith('session.setTeam', expect.anything())
  })

  it('picks a team with the keyboard and ignores navigation on empty results', async () => {
    const onSelectTeam = vi.fn()
    const { trigger } = setup({ teams: [team()], onSelectTeam })
    await userEvent.click(trigger())
    const search = await screen.findByRole('combobox', { name: '搜索 Agent 或团队' })
    await userEvent.type(search, 'zzz{ArrowDown}{ArrowUp}{Enter}')
    expect(onSelectTeam).not.toHaveBeenCalled()
    await userEvent.clear(search)
    // 主列表按 ↓ 移到“团队模板”，按 → 进入二级列表后确认第一项。
    await userEvent.type(search, '{ArrowDown}{ArrowDown}{ArrowRight}{Enter}')
    expect(onSelectTeam).toHaveBeenCalledWith(expect.objectContaining({ teamId: 'user.team-1' }))
  })

  it('groups common templates and expert panels, showing expert domains on the second level', async () => {
    const security = agent('builtin.expert-security', '安全专家', { source: 'builtin' })
    const performance = agent('builtin.expert-performance', '性能专家', { source: 'builtin' })
    const expert = team({
      teamId: 'builtin.team-experts',
      source: 'builtin',
      name: { 'zh-CN': '通用专家团' },
      description: { 'zh-CN': '安全与性能评审' },
      members: [security.agentId, performance.agentId],
    })
    const { trigger } = setup({ agents: [coder, security, performance], teams: [team(), expert] })
    await userEvent.click(trigger())
    await enterTeams()
    expect(within(anyListbox()).getByText('常用模板')).toBeTruthy()
    expect(within(anyListbox()).getByText('专家团')).toBeTruthy()
    const rows = options()
    expect(rows.map((row) => row.getAttribute('data-group'))).toEqual(['common', 'expert'])
    expect(rows[1]!.textContent).toContain('通用专家团')
    expect(rows[1]!.textContent).toContain('安全专家 · 性能专家')

    // 搜索绕过层级：直接显示命中的专家团，清空后回到团队二级列表。
    const search = screen.getByRole('combobox', { name: '搜索 Agent 或团队' })
    await userEvent.type(search, '安全')
    expect(options().map((row) => row.textContent)).toEqual([expect.stringContaining('通用专家团')])
    await userEvent.clear(search)
    expect(screen.getByRole('button', { name: '返回 团队模板' })).toBeTruthy()
  })

  it('returns from a secondary list with the back button and ArrowLeft', async () => {
    const { trigger } = setup({ teams: [team()] })
    await userEvent.click(trigger())
    await enterTeams()
    expect(screen.getByRole('button', { name: '返回 团队模板' })).toBeTruthy()
    // 清空搜索时 ← 返回主列表。
    const search = screen.getByRole('combobox', { name: '搜索 Agent 或团队' })
    await userEvent.type(search, 'x')
    await userEvent.clear(search)
    await userEvent.type(search, '{ArrowLeft}')
    expect(screen.queryByRole('button', { name: '返回 团队模板' })).toBeNull()
    expect(options().some((row) => row.getAttribute('data-kind') === 'teams-entry')).toBe(true)

    // 再次进入后点击返回按钮同样回到主列表。
    await enterTeams()
    await userEvent.click(screen.getByRole('button', { name: '返回 团队模板' }))
    expect(screen.queryByRole('button', { name: '返回 团队模板' })).toBeNull()
    expect(options().some((row) => row.getAttribute('data-kind') === 'teams-entry')).toBe(true)
  })

  it('shows a custom agent in the secondary list and marks it as current on the entry', async () => {
    const { trigger } = setup({
      agents: [coder, custom],
      current: { id: 'user.custom', version: 2 },
    })
    await userEvent.click(trigger())
    const entry = options().find((row) => row.getAttribute('data-kind') === 'agents-entry')
    expect(entry?.textContent).toContain('当前：前端审查员')
    expect(entry?.getAttribute('aria-selected')).toBe('true')
    await enterMoreAgents()
    const row = options().find((item) => item.textContent?.includes('前端审查员'))
    expect(row?.textContent).toContain('检查界面实现 · v2')
    expect(row?.getAttribute('aria-selected')).toBe('true')
  })

  it('searches teams together with agents and explains an empty result', async () => {
    const { trigger } = setup({ teams: [team()] })
    await userEvent.click(trigger())
    const search = await screen.findByRole('combobox', { name: '搜索 Agent 或团队' })
    await userEvent.type(search, '分派')
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('option')
        .map((item) => item.textContent),
    ).toEqual([expect.stringContaining('日常协作')])
    await userEvent.clear(search)
    await userEvent.type(search, 'zzz')
    expect(screen.queryAllByRole('option')).toEqual([])
    expect(screen.getByText('没有匹配的 Agent 或团队')).toBeTruthy()
  })

  it('filters work modes by search and restores coder when picking agent mode from a team', async () => {
    const onSelect = vi.fn()
    const onSelectMode = vi.fn()
    const { trigger } = setup({
      current: { id: 'builtin.helper2', version: 3 },
      team: { teamId: 'user.team-1', name: { 'zh-CN': '日常协作', 'en-US': 'Daily pair' } },
      teams: [team()],
      onSelect,
      onSelectMode,
      planMode: false,
      goalMode: false,
    })

    await userEvent.click(trigger())
    const search = await screen.findByRole('combobox', { name: '搜索 Agent 或团队' })
    await userEvent.type(search, '计划')
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('option')
        .map((item) => item.getAttribute('data-mode')),
    ).toEqual(['plan'])

    await userEvent.clear(search)
    await userEvent.type(search, '智能体{Enter}')
    expect(onSelectMode).toHaveBeenCalledWith('agent')
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'builtin.coder' }))

    cleanup()
    const { trigger: sessionTrigger, request } = setup({
      current: { id: 'builtin.helper2', version: 3 },
      onSelectMode,
      planMode: true,
    })
    await userEvent.click(sessionTrigger())
    const sessionSearch = await screen.findByRole('combobox', { name: '搜索 Agent' })
    await userEvent.type(sessionSearch, '智能体{Enter}')
    expect(request).toHaveBeenCalledWith('session.setAgent', {
      sessionId: 's1',
      agent: { id: 'builtin.coder', version: 1 },
    })
  })
})
