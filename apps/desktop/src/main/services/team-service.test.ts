import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_CODER,
  BUILTIN_CODER_ID,
  BUILTIN_EXPLORER,
  BUILTIN_REVIEWER,
  BUILTIN_TEAM_REVIEW_LOOP_ID,
  BUILTIN_TESTER,
  TEAM_REVIEW_LOOP_ID,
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
  const service = createTeamService({
    storage,
    events,
    agents: agents as never,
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

  it('内置模板排在列表前部，标记为内置并可直接选用', () => {
    const { service } = setup()
    const { teams } = service.list({})
    expect(teams[0]?.teamId).toBe(BUILTIN_TEAM_REVIEW_LOOP_ID)
    expect(teams[0]).toMatchObject({
      source: 'builtin',
      status: 'published',
      version: 1,
      archived: false,
      hasDraft: false,
    })
    expect(service.resolveTeam(BUILTIN_TEAM_REVIEW_LOOP_ID)?.team).toMatchObject({
      teamId: BUILTIN_TEAM_REVIEW_LOOP_ID,
      version: 1,
    })
  })

  it('内置模板详情与版本可读，校验通过且没有草稿', () => {
    const { service } = setup()
    const detail = service.get({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID })
    expect(detail).toMatchObject({ source: 'builtin', archived: false })
    expect(detail.published?.id).toBe(BUILTIN_TEAM_REVIEW_LOOP_ID)
    expect(detail.draft).toBeUndefined()
    expect(detail.validation).toEqual({ ok: true, errors: [], warnings: [] })
    expect(
      service
        .versions({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID })
        .versions.map((entry) => entry.version),
    ).toEqual([1])
    expect(() => service.get({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID, version: 9 })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
  })

  it('内置模板只读：保存、发布、归档、导出都返回 team.readonly，复制副本另存为用户模板', () => {
    const { service } = setup()
    const readonly = expect.objectContaining({ code: 'team.readonly' })
    expect(() =>
      service.saveDraft({ definition: { id: BUILTIN_TEAM_REVIEW_LOOP_ID, ...draft() } }),
    ).toThrowError(readonly)
    expect(() => service.publish({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)
    expect(() => service.archive({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)
    expect(() => service.unarchive({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)
    expect(() => service.export({ teamId: BUILTIN_TEAM_REVIEW_LOOP_ID })).toThrowError(readonly)

    const copy = service.saveDraft({
      definition: { ...draft(), name: { 'zh-CN': '我的审查小组' } },
    })
    expect(copy.source).toBe('user')
    expect(copy.teamId).toMatch(/^user\.team-/)
  })

  it('导出已发布模板的纯 JSON', () => {
    const { service } = setup()
    const created = service.saveDraft({ definition: draft() })
    service.publish({ teamId: created.teamId })
    const exported = JSON.parse(service.export({ teamId: created.teamId }).json) as {
      id: string
      version: number
      name: { 'zh-CN'?: string }
    }
    expect(exported.name['zh-CN']).toBe('审查小组')
    expect(exported).toMatchObject({ id: created.teamId, version: 1 })
    expect(() => service.export({ teamId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'team.not_found' }),
    )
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
      sessions: { refreshTeam: () => undefined },
    })
    const detail = service.saveDraft({ definition: draft() })
    expect(detail.teamId).toMatch(/^user\.team-.*-[0-9a-f-]{36}$/)
    expect(storage.teams.get(detail.teamId)?.createdAt).toBeGreaterThan(0)
  })
})

describe('内置团队模板的选用', () => {
  it('definitionForTeam 把内置主控包装成团队定义', () => {
    const { service } = setup()
    const definition = service.definitionForTeam(BUILTIN_TEAM_REVIEW_LOOP_ID)
    expect(definition?.id).toBe(BUILTIN_CODER_ID)
    expect(definition?.delegation?.enabled).toBe(true)
    expect(definition?.instructions).toContain(BUILTIN_EXPLORER.id)
  })

  it('旧插件团队 id 不再可用', () => {
    const { service } = setup()
    expect(service.resolveTeam(TEAM_REVIEW_LOOP_ID)).toBeUndefined()
    expect(service.list({}).teams.every((team) => team.teamId !== TEAM_REVIEW_LOOP_ID)).toBe(true)
  })
})
