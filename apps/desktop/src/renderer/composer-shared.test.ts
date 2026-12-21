// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type {
  AgentSummary,
  SessionSummary,
  SkillSummary,
  SlashCommandSummary,
} from '@cairn/protocol'
import { BUILTIN_SLASH_COMMAND_NAMES } from '@cairn/protocol'
import { COMPOSER_COMMANDS } from './composer-commands.js'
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

  it('keeps legacy built-in skill slash names as aliases', () => {
    const commands = availableCommands(
      [skill('mcp-management'), skill('plan-interview')],
      t,
      {},
      false,
    )
    const legacy = commands.find((command) => command.name === 'add-mcp')
    expect(legacy?.kind).toBe('skill')
    expect(legacy?.skill).toBe('mcp-management')
    expect(commands.some((command) => command.name === 'grill-me')).toBe(true)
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

  it('maps legacy built-in slash names to the renamed skill', () => {
    const legacy = availableCommands([skill('plan-interview')], t, {}, false)
    expect(parsePrompt('/grill-me 审计划', legacy, false)).toEqual({
      draft: '审计划',
      plan: false,
      goal: false,
      skills: ['plan-interview'],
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

describe('custom slash commands（M13-02）', () => {
  const custom = (
    name: string,
    source: SlashCommandSummary['source'] = 'project',
    patch: Partial<SlashCommandSummary> = {},
  ): SlashCommandSummary => ({
    name,
    description: `${name} description`,
    source,
    shadowed: false,
    ...patch,
  })

  it('keeps protocol built-in names in sync with composer commands', () => {
    expect(COMPOSER_COMMANDS.map((command) => command.name)).toEqual([
      ...BUILTIN_SLASH_COMMAND_NAMES,
    ])
  })

  it('merges project/global commands after built-ins and above skills', () => {
    const commands = availableCommands([skill('review'), skill('release')], t, {}, true, [
      custom('review', 'project', { argumentHint: '[files]', mode: 'plan' }),
      custom('help', 'project'),
      custom('plan', 'global'),
      custom('shadowed', 'global', { shadowed: true }),
      custom('release', 'global'),
    ])
    const byName = new Map(commands.map((command) => [command.name, command]))
    expect(commands.find((command) => command.name === 'review')).toMatchObject({
      source: 'project',
      description: 'review description',
      argumentHint: '[files]',
      mode: 'plan',
    })
    expect(commands.filter((command) => command.name === 'review')).toHaveLength(1)
    expect(byName.has('help')).toBe(true)
    expect(byName.has('plan')).toBe(true)
    expect(byName.has('shadowed')).toBe(false)
    expect(byName.get('release')?.source).toBe('global')
    expect(commands.find((command) => command.name === 'help')?.source).toBe('builtin')
  })

  it('keeps custom commands available on the new-session page', () => {
    const commands = availableCommands([], t, {}, false, [custom('review')])
    expect(commands.map((command) => command.name)).toEqual(['plan', 'goal', 'agent', 'review'])
  })

  it('parses custom commands with the raw draft and declared mode', () => {
    const commands = availableCommands([], t, {}, true, [
      custom('plain', 'project'),
      custom('planned', 'global', { mode: 'plan' }),
      custom('normal', 'project', { mode: 'normal' }),
    ])
    const base = { planMode: false, goalMode: false }
    expect(parsePrompt('/plain file.ts', commands, base)).toMatchObject({
      draft: '/plain file.ts',
      command: { name: 'plain', args: 'file.ts' },
      plan: false,
    })
    expect(parsePrompt('/planned task', commands, base)).toMatchObject({
      draft: '/planned task',
      commandMode: 'plan',
      plan: true,
    })
    expect(
      parsePrompt('/normal task', commands, { planMode: true, goalMode: false }),
    ).toMatchObject({
      commandMode: 'normal',
      plan: false,
      goal: false,
    })
  })
})
