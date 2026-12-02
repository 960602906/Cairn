import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_CODER,
  BUILTIN_EXPLORER,
  BUILTIN_REVIEWER,
  BUILTIN_TEAM_REVIEW_LOOP_ID,
  BUILTIN_TEAMS,
  TEAM_REVIEW_LOOP_ID,
  BUILTIN_TESTER,
  agentPluginDefinition,
  parseAgentPlugin,
  parseTeamPlugin,
  teamPluginInfo,
  AGENT_EXPLORER_PLUGIN_TEXT,
  AGENT_REVIEWER_PLUGIN_TEXT,
  TEAM_REVIEW_LOOP_PLUGIN_TEXT,
} from '@cairn/core'
import { RpcError, type AgentDefinition, type TeamDraftInput } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './event-service.js'
import { createTeamService } from './team-service.js'

const projectPath = path.resolve('/work/team')

const coordinator: AgentDefinition = {
  id: 'user.coordinator',
  version: 2,
  source: 'user',
  status: 'published',
  name: { 'en-US': 'Coordinator' },
  description: { 'en-US': 'Runs the team' },
  instructions: 'Coordinate.',
  model: { mode: 'inherit' },
  tools: { allow: ['read'] },
  skills: { allow: [] },
  permissions: 'read-only',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
  delegation: {
    enabled: true,
    allowedAgents: ['user.maker', 'user.checker'],
    maxDepth: 1,
    maxChildrenPerTurn: 6,
    maxParallel: 2,
    childBudgetShare: 0.5,
    defaultWorkspace: 'shared',
    mergeReview: 'user',
  },
  createdAt: 1,
  updatedAt: 1,
  schemaVersion: 1,
}

const reviewer: AgentDefinition = {
  ...coordinator,
  id: 'user.checker',
  name: { 'en-US': 'Checker' },
  delegation: { ...coordinator.delegation!, enabled: false },
}

const maker: AgentDefinition = {
  ...coordinator,
  id: 'user.maker',
  name: { 'en-US': 'Maker' },
  delegation: { ...coordinator.delegation!, enabled: false },
}

const draft = (patch: Partial<TeamDraftInput> = {}): TeamDraftInput => ({
  name: { 'zh-CN': '审查小组' },
  description: { 'zh-CN': 'maker 写、checker 审' },
  coordinator: coordinator.id,
  members: ['user.maker', 'user.checker'],
  pattern: 'review-loop',
  reviewLoop: { maker: 'user.maker', checker: 'user.checker', maxRounds: 2 },
  ...patch,
})

function setup() {
  let clock = 1_000
  let counter = 0
  const storage = createMemoryStorage({ now: () => clock })
  const events = createSessionEventService({ storage })
  const definitions = new Map<string, AgentDefinition>([
    [coordinator.id, coordinator],
    [reviewer.id, reviewer],
    [maker.id, maker],
    // 内置模板引用内置 Agent，校验与选用都要能取到。
    ...([BUILTIN_CODER, BUILTIN_EXPLORER, BUILTIN_REVIEWER, BUILTIN_TESTER] as const).map(
      (agent) => [agent.id, agent] as const,
    ),
  ])
  const agents = {
    get: vi.fn(({ agentId }: { agentId: string }) => {
      const published = definitions.get(agentId)
      if (!published) throw new RpcError('agent.not_found', { agentId })
      return { agentId, published }
    }),
  }
  const refreshed: string[] = []
  const pluginList = { plugins: [] as ReturnType<typeof teamPluginInfo>[], skipped: [] as never[] }
  const pluginManifests = new Map<string, ReturnType<typeof parseTeamPlugin>>()
  const plugins = {
    list: () => pluginList,
    get: (id: string) => pluginManifests.get(id),
  }
  const service = createTeamService({
    storage,
    events,
    agents: agents as never,
    plugins: plugins as never,
    sessions: {
      refreshTeam: (teamId) => refreshed.push(teamId),
    },
    createId: () => `${++counter}`,
    now: () => clock,
  })
  return {
    storage,
    events,
    agents,
    definitions,
    service,
    refreshed,
    pluginList,
    pluginManifests,
    advance: () => {
      clock += 1
    },
  }
}

describe('团队模板命令（M7-09）', () => {
  it('新模板没有 id 时生成一个，草稿出现在列表里', () => {
    const { service } = setup()
    const detail = service.saveDraft({ definition: draft() })
    expect(detail.teamId).toMatch(/^user\.team-/)
    expect(detail.draft).toMatchObject({ id: detail.teamId, pattern: 'review-loop' })
    expect(detail.validation.ok).toBe(true)
    const list = service.list({})
    expect(list.teams.filter((team) => team.source === 'user')).toEqual([
      expect.objectContaining({
        teamId: detail.teamId,
        pattern: 'review-loop',
        memberCount: 2,
        status: 'draft',
        version: 0,
        hasDraft: true,
      }),
    ])
  })

  it('保存草稿时校验问题照常返回，发布时才拒绝', () => {
    const { service } = setup()
    const saved = service.saveDraft({ definition: draft({ coordinator: 'user.missing' }) })
    expect(saved.validation.ok).toBe(false)
    expect(() => service.publish({ teamId: saved.teamId })).toThrowError(
      expect.objectContaining({ code: 'team.invalid' }),
    )
  })

  it('发布校验通过的草稿，版本号自增并清掉草稿', () => {
    const { service, refreshed } = setup()
    const created = service.saveDraft({ definition: draft() })
    const published = service.publish({ teamId: created.teamId })
    expect(published.draft).toBeUndefined()
    expect(published.published).toMatchObject({
      id: created.teamId,
      version: 1,
      pattern: 'review-loop',
      schemaVersion: 1,
    })
    // 已绑定这个模板的会话要重建宿主，下一轮用新版本。
    expect(refreshed).toEqual([created.teamId])
    service.saveDraft({
      definition: { ...draft({ description: { 'zh-CN': '第二版' } }), id: created.teamId },
    })
    const second = service.publish({ teamId: created.teamId })
    expect(second.published?.version).toBe(2)
    expect(service.get({ teamId: created.teamId, version: 1 }).published?.description).toEqual({
      'zh-CN': 'maker 写、checker 审',
    })
    expect(service.list({}).teams.find((team) => team.teamId === created.teamId)).toMatchObject({
      status: 'published',
      version: 2,
      hasDraft: false,
    })
    expect(() => service.get({ teamId: created.teamId, version: 9 })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('按版本号升序列出已发布版本，并带上发布时间与摘要', () => {
    const { service, advance } = setup()
    const created = service.saveDraft({ definition: draft() })
    expect(service.versions({ teamId: created.teamId })).toEqual({ versions: [] })

    advance()
    const first = service.publish({ teamId: created.teamId })
    advance()
    service.saveDraft({
      definition: { ...draft({ description: { 'zh-CN': '第二版' } }), id: created.teamId },
    })
    const second = service.publish({ teamId: created.teamId })

    const { versions } = service.versions({ teamId: created.teamId })
    expect(versions.map((version) => version.version)).toEqual([1, 2])
    expect(versions[0]).toMatchObject({
      publishedAt: first.published?.createdAt,
      pattern: 'review-loop',
      memberCount: 2,
    })
    expect(versions[1]).toMatchObject({
      publishedAt: second.published?.createdAt,
      memberCount: 2,
      description: { 'zh-CN': '第二版' },
    })
    expect(() => service.versions({ teamId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('归档后从默认列表隐藏，取消归档后恢复，草稿与版本都保留', () => {
    const { service } = setup()
    const created = service.saveDraft({ definition: draft() })
    service.publish({ teamId: created.teamId })
    service.saveDraft({
      definition: { ...draft({ description: { 'zh-CN': '新草稿' } }), id: created.teamId },
    })

    const archived = service.archive({ teamId: created.teamId })
    expect(archived.archived).toBe(true)
    expect(archived.published?.version).toBe(1)
    expect(archived.draft?.description).toEqual({ 'zh-CN': '新草稿' })
    const userTeams = (includeArchived = false) =>
      service.list({ includeArchived }).teams.filter((team) => team.source === 'user')
    expect(userTeams()).toEqual([])
    expect(userTeams(true)).toEqual([
      expect.objectContaining({ teamId: created.teamId, archived: true }),
    ])

    const restored = service.unarchive({ teamId: created.teamId })
    expect(restored.archived).toBe(false)
    expect(userTeams().map((team) => team.teamId)).toEqual([created.teamId])
    expect(() => service.archive({ teamId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
    expect(() => service.unarchive({ teamId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('lists installed team plugins as readonly published templates', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const { service, pluginList, pluginManifests } = setup()
    pluginList.plugins = [teamPluginInfo(manifest, 'official')]
    pluginManifests.set('team-review-loop', manifest)
    const detail = service.get({ teamId: 'team-review-loop' })
    expect(detail.source).toBe('official')
    expect(detail.published?.pattern).toBe('review-loop')
  })

  it('includes plugin-only rows in list and versions when manifest is missing', () => {
    const info = teamPluginInfo(parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT), 'official')
    const { service, pluginList } = setup()
    pluginList.plugins = [info]
    expect(service.list({}).teams).toContainEqual(
      expect.objectContaining({
        teamId: 'team-review-loop',
        source: 'official',
        status: 'draft',
        version: 0,
      }),
    )
    expect(() => service.versions({ teamId: 'team-review-loop' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('exposes plugin team versions when manifest is present', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const { service, pluginList, pluginManifests } = setup()
    pluginList.plugins = [teamPluginInfo(manifest, 'official')]
    pluginManifests.set('team-review-loop', manifest)
    expect(service.versions({ teamId: 'team-review-loop' }).versions[0]?.pattern).toBe(
      'review-loop',
    )
    expect(() => service.get({ teamId: 'team-review-loop', version: 99 })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('blocks mutating and exporting installed team plugins', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const { service, pluginList, pluginManifests } = setup()
    pluginList.plugins = [teamPluginInfo(manifest, 'third-party')]
    pluginManifests.set('team-review-loop', manifest)
    expect(() => service.publish({ teamId: 'team-review-loop' })).toThrowError(
      expect.objectContaining({ code: 'team.readonly' }),
    )
    expect(() => service.archive({ teamId: 'team-review-loop' })).toThrowError(
      expect.objectContaining({ code: 'team.readonly' }),
    )
    expect(() => service.export({ teamId: 'team-review-loop' })).toThrowError(
      expect.objectContaining({ code: 'team.readonly' }),
    )
  })

  it('exports manifests with zh-CN display names when en-US is absent', () => {
    const { service } = setup()
    const created = service.saveDraft({ definition: draft() })
    service.publish({ teamId: created.teamId })
    const manifest = JSON.parse(service.export({ teamId: created.teamId }).json) as {
      name: string
    }
    expect(manifest.name).toBe('审查小组')
  })

  it('returns the coordinator unchanged when the session binding references a missing team', () => {
    const { storage, events, service } = setup()
    storage.projects.create({ projectId: 'p1', name: 'Team', path: projectPath })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: projectPath,
      title: '',
    })
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 1,
        type: 'session.team.changed',
        payload: {
          team: {
            teamId: 'user.missing-team',
            name: draft().name,
            version: 1,
            pattern: 'review-loop',
          },
        },
      },
    ])
    expect(service.applySessionTeam('s1', coordinator)).toBe(coordinator)
  })

  it('exports a published user team with bundled non-builtin agents', () => {
    const { agents, definitions, service } = setup()
    definitions.set('user.member', {
      ...maker,
      id: 'user.member',
      name: { 'en-US': 'Member' },
    })
    agents.get.mockImplementation(({ agentId }: { agentId: string }) => {
      const published = definitions.get(agentId)
      if (!published) throw new RpcError('agent.not_found', { agentId })
      return { agentId, published }
    })
    const created = service.saveDraft({
      definition: {
        ...draft(),
        pattern: 'delegate',
        members: ['user.maker', 'user.member'],
        reviewLoop: undefined,
      },
    })
    service.publish({ teamId: created.teamId })
    definitions.delete('user.member')
    const exported = service.export({ teamId: created.teamId })
    const manifest = JSON.parse(exported.json) as { agents?: { id: string }[] }
    expect(manifest.agents?.map((agent) => agent.id).sort()).toEqual([
      'user.coordinator',
      'user.maker',
    ])
    expect(() => service.export({ teamId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('没有草稿或模板不存在时报错', () => {
    const { service } = setup()
    expect(() => service.get({ teamId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
    const created = service.saveDraft({ definition: draft() })
    service.publish({ teamId: created.teamId })
    expect(() => service.publish({ teamId: created.teamId })).toThrowError(
      expect.objectContaining({ code: 'team.no_draft' }),
    )
  })

  it('普通会话选用已发布模板后，每轮并入最新已发布版本', () => {
    const { storage, events, service } = setup()
    storage.projects.create({ projectId: 'p1', name: 'Team', path: projectPath })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: projectPath,
      title: '',
    })
    const created = service.saveDraft({
      definition: draft({ delegation: { maxChildrenPerTurn: 3 } }),
    })
    service.publish({ teamId: created.teamId })
    // 还没有绑定：原样返回。
    expect(service.applySessionTeam('s1', coordinator)).toBe(coordinator)
    const bind = (teamId: string) =>
      events.publish([
        {
          v: 1,
          sessionId: 's1',
          runId: 's1',
          ts: 1,
          type: 'session.team.changed',
          payload: { team: { teamId, name: draft().name, version: 1, pattern: 'review-loop' } },
        },
      ])
    bind(created.teamId)
    const merged = service.applySessionTeam('s1', coordinator)
    expect(merged.delegation).toMatchObject({ maxChildrenPerTurn: 3, enabled: true })
    expect(merged.instructions).toContain('# Team: 审查小组')
    // 之后发布的新版本从下一轮起生效，不需要重新绑定。
    service.saveDraft({
      definition: draft({ id: created.teamId, delegation: { maxChildrenPerTurn: 5 } }),
    })
    service.publish({ teamId: created.teamId })
    expect(service.applySessionTeam('s1', coordinator).delegation).toMatchObject({
      maxChildrenPerTurn: 5,
    })
    // 取消选用（省略 team）后回到主控定义。
    events.publish([
      { v: 1, sessionId: 's1', runId: 's1', ts: 2, type: 'session.team.changed', payload: {} },
    ])
    expect(service.applySessionTeam('s1', coordinator)).toBe(coordinator)
  })

  it('自动修复会话不并入团队说明', () => {
    const { storage, events, service } = setup()
    storage.projects.create({ projectId: 'p1', name: 'Team', path: projectPath })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: projectPath,
      title: '',
      kind: 'auto-fix',
    })
    const created = service.saveDraft({ definition: draft() })
    service.publish({ teamId: created.teamId })
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 1,
        type: 'session.team.changed',
        payload: {
          team: { teamId: created.teamId, name: draft().name, version: 1, pattern: 'review-loop' },
        },
      },
    ])
    expect(service.applySessionTeam('s1', coordinator)).toBe(coordinator)
  })

  it('resolveTeam 只返回已发布、未归档且主控可用的模板', () => {
    const { agents, definitions, service } = setup()
    const created = service.saveDraft({ definition: draft() })
    expect(service.resolveTeam(created.teamId)).toBeUndefined()
    service.publish({ teamId: created.teamId })
    expect(service.resolveTeam(created.teamId)).toEqual({
      team: {
        teamId: created.teamId,
        name: draft().name,
        version: 1,
        pattern: 'review-loop',
      },
      coordinator: { id: coordinator.id, version: coordinator.version },
    })
    // 主控 Agent 找不到（例如之后被删除）时不能选用。
    agents.get.mockImplementation(({ agentId }: { agentId: string }) => {
      if (agentId === coordinator.id) {
        throw new RpcError('agent.not_found', { agentId: coordinator.id })
      }
      const published = definitions.get(agentId)
      if (!published) throw new RpcError('agent.not_found', { agentId })
      return { agentId, published }
    })
    expect(service.resolveTeam(created.teamId)).toBeUndefined()
    agents.get.mockImplementation(({ agentId }: { agentId: string }) => {
      const published = definitions.get(agentId)
      if (!published) throw new RpcError('agent.not_found', { agentId })
      return { agentId, published }
    })
    // 归档后不再出现在选择器里；取消归档后恢复。
    service.archive({ teamId: created.teamId })
    expect(service.resolveTeam(created.teamId)).toBeUndefined()
    service.unarchive({ teamId: created.teamId })
    expect(service.resolveTeam(created.teamId)).toBeDefined()
    expect(service.resolveTeam('missing')).toBeUndefined()
  })

  it('definitionForTeam 返回已发布模板合并后的主控定义', () => {
    const { service } = setup()
    const created = service.saveDraft({
      definition: draft({ delegation: { maxChildrenPerTurn: 3 } }),
    })
    expect(service.definitionForTeam(created.teamId)).toBeUndefined()
    service.publish({ teamId: created.teamId })
    const merged = service.definitionForTeam(created.teamId)
    expect(merged).toMatchObject({
      id: coordinator.id,
      delegation: { enabled: true, maxChildrenPerTurn: 3 },
    })
    expect(merged?.instructions).toContain('# Team: 审查小组')
    service.archive({ teamId: created.teamId })
    expect(service.definitionForTeam(created.teamId)).toBeUndefined()
    expect(service.definitionForTeam('missing')).toBeUndefined()
  })

  it('列出时跳过空记录，并可以包含已归档模板', () => {
    const { storage, service } = setup()
    storage.teams.create({ teamId: 'empty' })
    const created = service.saveDraft({ definition: draft() })
    const userTeams = (includeArchived = false) =>
      service.list({ includeArchived }).teams.filter((team) => team.source === 'user')
    expect(userTeams().map((team) => team.teamId)).toEqual([created.teamId])
    expect(() => service.get({ teamId: 'empty' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
    storage.teams.setArchived(created.teamId, true)
    expect(userTeams()).toEqual([])
    expect(userTeams(true)).toEqual([
      expect.objectContaining({ teamId: created.teamId, archived: true }),
    ])
  })

  it('生成 id 时退回名称或 team', () => {
    const { service } = setup()
    const unnamed = service.saveDraft({ definition: draft({ name: {} }) })
    expect(unnamed.teamId).toMatch(/^user\.team-team-/)
    const symbols = service.saveDraft({ definition: draft({ name: { 'zh-CN': '!!!' } }) })
    expect(symbols.teamId).toMatch(/^user\.team-team-/)
  })

  it('默认使用随机 id 与系统时钟', () => {
    const storage = createMemoryStorage()
    const events = createSessionEventService({ storage })
    const service = createTeamService({
      storage,
      events,
      agents: { get: () => undefined } as never,
      plugins: { list: () => ({ plugins: [], skipped: [] }), get: () => undefined } as never,
      sessions: { refreshTeam: () => undefined },
    })
    const detail = service.saveDraft({ definition: draft() })
    expect(detail.teamId).toMatch(/^user\.team-.*-[0-9a-f-]{36}$/)
    expect(storage.teams.get(detail.teamId)?.createdAt).toBeGreaterThan(0)
  })
})

function setupWithOfficialReviewLoop() {
  const base = setup()
  const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
  const info = teamPluginInfo(manifest, 'official')
  for (const text of [AGENT_EXPLORER_PLUGIN_TEXT, AGENT_REVIEWER_PLUGIN_TEXT]) {
    const agentManifest = parseAgentPlugin(text)
    base.definitions.set(agentManifest.id, agentPluginDefinition(agentManifest, 'official'))
  }
  const plugins = {
    list: () => ({ plugins: [info], skipped: [] }),
    get: (id: string) => (id === TEAM_REVIEW_LOOP_ID ? manifest : undefined),
  }
  const service = createTeamService({
    storage: base.storage,
    events: base.events,
    agents: base.agents as never,
    plugins: plugins as never,
    sessions: { refreshTeam: () => undefined },
  })
  return { ...base, service, manifest, plugins }
}

describe('官方插件团队模板', () => {
  it('已安装插件排在列表前部，标记为官方并可直接选用', () => {
    const { service } = setupWithOfficialReviewLoop()
    const { teams } = service.list({})
    expect(teams[0]?.teamId).toBe(TEAM_REVIEW_LOOP_ID)
    expect(teams[0]).toMatchObject({
      source: 'official',
      status: 'published',
      version: 1,
      archived: false,
      hasDraft: false,
    })
    expect(service.resolveTeam(BUILTIN_TEAMS[0]!.id)).toBeUndefined()
    expect(service.resolveTeam(TEAM_REVIEW_LOOP_ID)?.team).toMatchObject({
      teamId: TEAM_REVIEW_LOOP_ID,
      version: 1,
    })
  })

  it('详情与版本可读，校验通过且没有草稿', () => {
    const { service } = setupWithOfficialReviewLoop()
    const detail = service.get({ teamId: TEAM_REVIEW_LOOP_ID })
    expect(detail).toMatchObject({ source: 'official', archived: false })
    expect(detail.published?.id).toBe(TEAM_REVIEW_LOOP_ID)
    expect(detail.draft).toBeUndefined()
    expect(detail.validation).toEqual({ ok: true, errors: [], warnings: [] })
    expect(
      service.versions({ teamId: TEAM_REVIEW_LOOP_ID }).versions.map((entry) => entry.version),
    ).toEqual([1])
    expect(() => service.get({ teamId: TEAM_REVIEW_LOOP_ID, version: 9 })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('只读：保存、发布、归档都返回 team.readonly，复制副本另存为用户模板', () => {
    const { service } = setupWithOfficialReviewLoop()
    const readonly = expect.objectContaining({ code: 'team.readonly' })
    expect(() =>
      service.saveDraft({ definition: { id: TEAM_REVIEW_LOOP_ID, ...draft() } }),
    ).toThrowError(readonly)
    expect(() => service.publish({ teamId: TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)
    expect(() => service.archive({ teamId: TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)
    expect(() => service.unarchive({ teamId: TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)

    const copy = service.saveDraft({
      definition: { ...draft(), name: { 'zh-CN': '我的审查小组' } },
    })
    expect(copy.source).toBe('user')
    expect(copy.teamId).toMatch(/^user\.team-/)
  })

  it('builds coordinator definitions from installed plugin teams', () => {
    const { service } = setupWithOfficialReviewLoop()
    const definition = service.definitionForTeam(TEAM_REVIEW_LOOP_ID)
    expect(definition?.delegation?.allowedAgents).toEqual(
      expect.arrayContaining(['agent-explorer', 'agent-reviewer']),
    )
  })

  it('未安装插件时旧 id 不可用', () => {
    const { service } = setup()
    expect(service.resolveTeam(BUILTIN_TEAM_REVIEW_LOOP_ID)).toBeUndefined()
    expect(service.list({}).teams.every((team) => team.teamId !== TEAM_REVIEW_LOOP_ID)).toBe(true)
  })
})
