// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { AgentSummary, SessionSummary, SkillSummary } from '@cairn/protocol'
import {
  agentMentionCandidates,
  agentMentionOptions,
  availableCommands,
  commandPanel,
  parsePrompt,
  sessionMentionCandidates,
  sessionOnlyCommand,
  syncTextareaHeight,
} from './composer-shared.js'

const skill = (name: string, enabled = true): SkillSummary => ({
  name,
  description: `${name} description`,
  sha256: 'a'.repeat(64),
  source: 'user',
  enabled,
  pinned: false,
  tokens: { index: 5, pinned: 12 },
  shadowed: false,
  hasScripts: false,
  files: [],
})

const t = (key: string) => key

const agent = (
  agentId: string,
  name: { readonly 'zh-CN'?: string; readonly 'en-US'?: string },
  extra: Partial<AgentSummary> = {},
): AgentSummary => ({
  agentId,
  name,
  description: { 'zh-CN': `${agentId} 说明`, 'en-US': `${agentId} description` },
  source: 'builtin',
  archived: false,
  status: 'published',
  version: 1,
  hasDraft: false,
  modelMode: 'inherit',
  updatedAt: 0,
  ...extra,
})

describe('agentMentionOptions', () => {
  const agents = [
    agent('builtin.coder', { 'zh-CN': '编码', 'en-US': 'Coder' }),
    agent('builtin.reviewer', { 'zh-CN': '审查', 'en-US': 'Reviewer' }, { archived: true }),
    agent('user.writer', { 'en-US': 'Writer' }),
  ]

  it('localizes names and descriptions, skipping archived agents', () => {
    expect(agentMentionOptions(agents, 'zh-CN')).toEqual([
      { agentId: 'builtin.coder', name: '编码', description: 'builtin.coder 说明' },
      // 没有中文名时退回英文名。
      { agentId: 'user.writer', name: 'Writer', description: 'user.writer 说明' },
    ])
    expect(agentMentionOptions(agents, 'en-US').map((option) => option.name)).toEqual([
      'Coder',
      'Writer',
    ])
  })

  it('keeps only the agents in the delegate list', () => {
    expect(agentMentionOptions(agents, 'en-US', ['user.writer'])).toEqual([
      { agentId: 'user.writer', name: 'Writer', description: 'user.writer description' },
    ])
    expect(agentMentionOptions(agents, 'en-US', [])).toEqual([])
  })
})

describe('sessionMentionCandidates', () => {
  const session = (
    sessionId: string,
    title: string,
    extra: Partial<SessionSummary> = {},
  ): SessionSummary => ({
    sessionId,
    title,
    projectPath: '/w',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  })

  it('lists same-project, unarchived, other sessions and disambiguates duplicate titles', () => {
    const sessions = [
      session('s1', '当前'),
      session('s2', '会话二'),
      session('s3', '会话二'),
      session('s4', '别的项目', { projectPath: '/other' }),
      session('s5', '归档', { status: 'archived' }),
      session('s6', '   '),
    ]
    expect(sessionMentionCandidates(sessions, 's1', '/w')).toEqual([
      { sessionId: 's2', name: '会话二 (s2)', title: '会话二' },
      { sessionId: 's3', name: '会话二 (s3)', title: '会话二' },
      { sessionId: 's6', name: 's6', title: 's6' },
    ])
    expect(sessionMentionCandidates(sessions, 's1', undefined)).toEqual([])
  })

  it('keeps old titles as aliases and stored targets when editing', () => {
    const sessions = [session('s2', '新标题')]
    expect(
      sessionMentionCandidates(sessions, 's1', '/w', [
        { sessionId: 's2', title: '旧标题' },
        { sessionId: 's9', title: '已不在列表' },
        { sessionId: 's9', title: '重复' },
      ]),
    ).toEqual([
      {
        sessionId: 's2',
        name: '新标题',
        title: '新标题',
        aliases: ['旧标题'],
      },
      { sessionId: 's9', name: '已不在列表', title: '已不在列表', aliases: ['s9'] },
    ])
  })
})

describe('agentMentionCandidates', () => {
  it('registers both languages, trims names and skips archived agents', () => {
    const agents = [
      agent('builtin.coder', { 'zh-CN': ' 编码 ', 'en-US': 'Coder' }),
      agent('builtin.reviewer', { 'zh-CN': '审查', 'en-US': 'Reviewer' }, { archived: true }),
      agent('user.writer', { 'en-US': 'Writer', 'zh-CN': '   ' }),
    ]
    expect(agentMentionCandidates(agents)).toEqual([
      { agentId: 'builtin.coder', name: '编码' },
      { agentId: 'builtin.coder', name: 'Coder' },
      { agentId: 'user.writer', name: 'Writer' },
    ])
  })

  it('lets the later agent win on a duplicate name and honors delegateIds', () => {
    const agents = [
      agent('builtin.coder', { 'en-US': 'Reviewer' }),
      agent('user.reviewer', { 'en-US': 'Reviewer' }),
    ]
    expect(agentMentionCandidates(agents)).toEqual([{ agentId: 'user.reviewer', name: 'Reviewer' }])
    expect(agentMentionCandidates(agents, ['builtin.coder'])).toEqual([
      { agentId: 'builtin.coder', name: 'Reviewer' },
    ])
  })
})

describe('availableCommands', () => {
  it('offers every command in a session when callbacks exist', () => {
    const commands = availableCommands(
      [],
      t,
      { onOpenPanel: () => {}, onNewChat: () => {}, onOpenSettings: () => {}, undoAvailable: true },
      true,
    )
    expect(commands.map((command) => command.id)).toContain('files')
    expect(commands.map((command) => command.id)).toContain('undo')
    expect(commands.find((command) => command.id === 'undo')?.unavailable).toBeUndefined()
  })

  it('keeps plan, agent, and enabled skills on the new-session page', () => {
    const commands = availableCommands(
      [skill('review'), skill('disabled', false), { ...skill('shadowed'), shadowed: true }],
      t,
      {},
      false,
    )
    expect(commands.map((command) => command.name)).toEqual(['plan', 'goal', 'agent', 'review'])
    expect(commands.find((command) => command.name === 'plan')?.description).toBe(
      'composer.command.plan.hint',
    )
  })

  it('only offers commands whose callback or target exists', () => {
    const bare = availableCommands([], t, {}, true)
    expect(bare.map((command) => command.id)).toEqual(
      expect.arrayContaining(['help', 'plan', 'model', 'permissions', 'context', 'status', 'stop']),
    )
    expect(bare.map((command) => command.id)).not.toContain('search')
    expect(bare.map((command) => command.id)).not.toContain('mcp')
    expect(bare.map((command) => command.id)).not.toContain('memory')

    const withCallbacks = availableCommands(
      [],
      t,
      {
        onOpenSearch: () => {},
        onOpenSettings: () => {},
        onOpenPanel: () => {},
        onNewChat: () => {},
      },
      true,
    )
    expect(withCallbacks.map((command) => command.id)).toEqual(
      expect.arrayContaining(['search', 'mcp', 'skills', 'providers', 'memory', 'delegation']),
    )
  })

  it('marks unavailable commands while a turn is running', () => {
    const commands = availableCommands(
      [],
      t,
      {
        active: true,
        modelMenuDisabled: true,
        undoAvailable: false,
        onOpenPanel: () => {},
        onNewChat: () => {},
        onOpenSettings: () => {},
      },
      true,
    )
    expect(commands.find((command) => command.id === 'compact')?.unavailable).toBe(
      'composer.command.unavailable.running',
    )
    expect(commands.find((command) => command.id === 'model')?.unavailable).toBe(
      'composer.command.unavailable.model',
    )
    // 运行中优先说明「运行中不可用」；没有可撤销轮次时才提示撤销不可用。
    expect(commands.find((command) => command.id === 'undo')?.unavailable).toBe(
      'composer.command.unavailable.running',
    )
    expect(commands.find((command) => command.id === 'agent')?.unavailable).toBe(
      'composer.command.unavailable.running',
    )
    expect(commands.find((command) => command.id === 'stop')?.unavailable).toBeUndefined()
    const idle = availableCommands(
      [],
      t,
      {
        undoAvailable: false,
        onOpenPanel: () => {},
        onNewChat: () => {},
        onOpenSettings: () => {},
      },
      true,
    )
    expect(idle.find((command) => command.id === 'undo')?.unavailable).toBe(
      'composer.command.unavailable.undo',
    )
    expect(idle.find((command) => command.id === 'stop')?.unavailable).toBe(
      'composer.command.unavailable.idle',
    )
  })
})

describe('sessionOnlyCommand', () => {
  it('recognizes session-only commands before a session exists', () => {
    expect(sessionOnlyCommand('/delegation')).toBe('delegation')
    expect(sessionOnlyCommand('/help')).toBe('help')
    expect(sessionOnlyCommand('/settings')).toBe('settings')
    expect(sessionOnlyCommand('/model deepseek')).toBe('model')
  })

  it('leaves /goal, /plan, /agent and unknown text alone', () => {
    expect(sessionOnlyCommand('/goal')).toBeUndefined()
    expect(sessionOnlyCommand('/goal 测试全部通过')).toBeUndefined()
    expect(sessionOnlyCommand('/plan 做点事')).toBeUndefined()
    expect(sessionOnlyCommand('/goals')).toBeUndefined()
    expect(sessionOnlyCommand('先说 /goal')).toBeUndefined()
    expect(sessionOnlyCommand('/agent')).toBeUndefined()
    expect(sessionOnlyCommand('')).toBeUndefined()
  })
})

describe('commandPanel', () => {
  const commands = availableCommands([skill('review')], t, {}, false)

  it('ranks commands before skills for a query and ignores a dismissed draft', () => {
    const panel = commandPanel('/re', commands, null, 0)
    expect(panel.open).toBe(true)
    expect(panel.filtered.map((command) => command.name)).toEqual(['review'])
    const dismissed = commandPanel('/re', commands, '/re', 0)
    expect(dismissed.open).toBe(false)
    expect(dismissed.filtered).toEqual([])
  })

  it('closes after whitespace and clamps the highlighted index', () => {
    expect(commandPanel('/plan 任务', commands, null, 0).open).toBe(false)
    // 新对话页：plan、goal、agent、review
    expect(commandPanel('/', commands, null, 99).activeIndex).toBe(3)
  })
})

describe('parsePrompt', () => {
  const commands = availableCommands([skill('review')], t, {}, false)

  it('toggles plan mode without creating a session', () => {
    expect(parsePrompt('/plan', commands, false)).toEqual({
      draft: '',
      plan: true,
      goal: false,
      skills: [],
      toggleOnly: true,
    })
  })

  it('toggles goal mode without creating a session', () => {
    expect(parsePrompt('/goal', commands, { planMode: false, goalMode: false })).toEqual({
      draft: '',
      plan: false,
      goal: true,
      skills: [],
      toggleOnly: true,
    })
  })

  it('sends a plan task without the command prefix', () => {
    expect(parsePrompt('/plan 整理目录', commands, false)).toEqual({
      draft: '整理目录',
      plan: true,
      goal: false,
      skills: [],
      toggleOnly: false,
    })
  })

  it('sends a goal task without the command prefix', () => {
    expect(parsePrompt('/goal 测试全部通过', commands, false)).toEqual({
      draft: '测试全部通过',
      plan: false,
      goal: true,
      skills: [],
      toggleOnly: false,
    })
  })

  it('sends a skill task with the skill payload', () => {
    expect(parsePrompt('/review 看看改动', commands, false)).toEqual({
      draft: '看看改动',
      plan: false,
      goal: false,
      skills: ['review'],
      toggleOnly: false,
    })
  })

  it('keeps unknown slash drafts as ordinary messages', () => {
    expect(parsePrompt('/unknown 做点事', commands, false)).toEqual({
      draft: '/unknown 做点事',
      plan: false,
      goal: false,
      skills: [],
      toggleOnly: false,
    })
  })
})

describe('syncTextareaHeight', () => {
  it('hides vertical scrollbar while content fits within maxHeight and enables it on overflow', () => {
    const el = document.createElement('textarea')
    let scrollHeight = 26
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight })

    syncTextareaHeight(el, 200)
    expect(el.style.height).toBe('26px')
    expect(el.style.overflowY).toBe('hidden')

    scrollHeight = 200
    syncTextareaHeight(el, 200)
    expect(el.style.height).toBe('200px')
    expect(el.style.overflowY).toBe('hidden')

    scrollHeight = 480
    syncTextareaHeight(el, 200)
    expect(el.style.height).toBe('200px')
    expect(el.style.overflowY).toBe('auto')
  })
})
