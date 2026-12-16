import { BUILTIN_CODER, memoryContentFingerprint } from '@cairn/core'
import type { AgentDefinition, UnsequencedEvent } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { describe, expect, it } from 'vitest'
import { createMemoryService, MemoryErrorCode } from './memory-service.js'

const agent = { id: BUILTIN_CODER.id, version: 1 }

function setup(
  options: {
    readonly memory?: Partial<AgentDefinition['memory']>
    readonly autoWriteEnabled?: boolean
    readonly definition?: AgentDefinition | 'missing'
    readonly defaultIds?: boolean
    readonly clock?: number
  } = {},
) {
  const storage = createMemoryStorage(
    options.clock === undefined ? {} : { now: () => options.clock! },
  )
  storage.projects.create({ projectId: 'p1', name: 'A', path: '/work/a' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: '/work/a',
    title: 'A1',
  })
  const definition =
    options.definition === 'missing'
      ? undefined
      : options.definition !== undefined
        ? options.definition
        : { ...BUILTIN_CODER, memory: { ...BUILTIN_CODER.memory, ...options.memory } }
  const published: UnsequencedEvent[] = []
  let nextId = 0
  const service = createMemoryService({
    storage,
    events: {
      publish: (events) => {
        published.push(...events)
        return []
      },
    },
    definition: () => definition,
    autoWriteEnabled: () => options.autoWriteEnabled === true,
    ...(options.defaultIds ? {} : { createId: () => `mem-${++nextId}`, now: () => 456 }),
  })
  return { service, storage, published, definition }
}

const errorCode = (fn: () => unknown): string | undefined => {
  try {
    fn()
    return undefined
  } catch (error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : `unexpected:${String(error)}`
  }
}

describe('createMemoryService：写入（M7-03）', () => {
  it('propose：落库为待确认，记录来源并发布 memory.proposed', () => {
    const { service, storage, published } = setup()
    expect(
      service.remember({
        sessionId: 's1',
        runId: 'r1',
        agent,
        scope: 'project',
        content: '  提交信息用中文  ',
      }),
    ).toEqual({ memoryId: 'mem-1', status: 'proposed' })
    expect(storage.memories.get('mem-1')).toMatchObject({
      memoryId: 'mem-1',
      scope: 'project',
      projectId: 'p1',
      content: '提交信息用中文',
      status: 'proposed',
      sourceRunId: 'r1',
      sourceAgentId: BUILTIN_CODER.id,
    })
    expect(published).toEqual([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 456,
        type: 'memory.proposed',
        payload: {
          memoryId: 'mem-1',
          scope: 'project',
          content: '提交信息用中文',
          sourceAgentId: BUILTIN_CODER.id,
          silent: true,
        },
      },
    ])
  })

  it('session 范围的记忆归属当前会话', () => {
    const { service, storage } = setup()
    service.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'session', content: 'x' })
    expect(storage.memories.get('mem-1')).toMatchObject({ scope: 'session', sessionId: 's1' })
  })

  it('auto：Agent 配置为 auto 且设置允许时直接生效', () => {
    const { service, storage, published } = setup({
      memory: { write: 'auto' },
      autoWriteEnabled: true,
    })
    expect(
      service.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'session', content: 'x' }),
    ).toEqual({ memoryId: 'mem-1', status: 'active' })
    expect(storage.memories.get('mem-1')?.status).toBe('active')
    expect(published.map((event) => event.type)).toEqual(['memory.accepted'])
    expect(published[0]?.payload).toMatchObject({ origin: 'auto' })
  })

  it('auto 但设置未开启时退回提议', () => {
    const { service, storage, published } = setup({ memory: { write: 'auto' } })
    expect(
      service.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'session', content: 'x' })
        .status,
    ).toBe('proposed')
    expect(storage.memories.get('mem-1')?.status).toBe('proposed')
    expect(published.map((event) => event.type)).toEqual(['memory.proposed'])
  })

  it('Agent 未配置记忆或写入为 never 时拒绝，不落库', () => {
    const { storage, published } = setup({ memory: { write: 'never' } })
    const never = setup({ memory: { write: 'never' } }).service
    expect(
      errorCode(() =>
        never.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'session', content: 'x' }),
      ),
    ).toBe(MemoryErrorCode.Disabled)
    const missing = setup({ definition: 'missing' }).service
    expect(
      errorCode(() =>
        missing.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'session', content: 'x' }),
      ),
    ).toBe(MemoryErrorCode.Disabled)
    expect(storage.memories.list({ sessionId: 's1', projectId: 'p1' })).toEqual([])
    expect(published).toEqual([])
  })

  it('范围不在 Agent 的 scopes 里时拒绝', () => {
    const { service } = setup({ memory: { scopes: ['session'] } })
    expect(
      errorCode(() =>
        service.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'global', content: 'x' }),
      ),
    ).toBe(MemoryErrorCode.ScopeNotAllowed)
  })

  it('会话不存在时报 storage.not_found', () => {
    const { service } = setup()
    expect(
      errorCode(() =>
        service.remember({ sessionId: 's9', runId: 'r1', agent, scope: 'session', content: 'x' }),
      ),
    ).toBe('storage.not_found')
  })

  it('自动提取可记录来源（M10-02）', () => {
    const { service, storage } = setup()
    service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '提交信息用中文',
      source: 'extract',
    })
    expect(storage.memories.get('mem-1')).toMatchObject({ source: 'extract' })
  })

  it('无人值守运行不能 propose，只有 auto 全开启才能写（M10-02）', () => {
    const { service, storage, published } = setup()
    expect(
      errorCode(() =>
        service.remember({
          sessionId: 's1',
          runId: 'r1',
          agent,
          scope: 'project',
          content: 'x',
          mode: 'unattended',
        }),
      ),
    ).toBe(MemoryErrorCode.Unattended)
    expect(storage.memories.list({ sessionId: 's1', projectId: 'p1' })).toEqual([])
    expect(published).toEqual([])

    const auto = setup({ memory: { write: 'auto' }, autoWriteEnabled: true })
    expect(
      auto.service.remember({
        sessionId: 's1',
        runId: 'r1',
        agent,
        scope: 'project',
        content: 'x',
        mode: 'unattended',
        source: 'extract',
      }),
    ).toEqual({ memoryId: 'mem-1', status: 'active' })
    expect(auto.storage.memories.get('mem-1')).toMatchObject({
      status: 'active',
      source: 'extract',
    })
  })
})

describe('createMemoryService：确认与忽略（M7-03）', () => {
  const propose = (options: Parameters<typeof setup>[0] = {}) => {
    const harness = setup(options)
    harness.service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '提交信息用中文',
    })
    harness.published.length = 0
    return harness
  }

  it('确认后条目生效，事件属于提议它的那一轮', () => {
    const { service, storage, published } = propose()
    expect(service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'accept' })).toEqual({})
    expect(storage.memories.get('mem-1')?.status).toBe('active')
    expect(published).toEqual([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 456,
        type: 'memory.accepted',
        payload: {
          memoryId: 'mem-1',
          scope: 'project',
          content: '提交信息用中文',
          origin: 'propose',
        },
      },
    ])
  })

  it('没有来源运行时的旧提议用会话 id 记事件', () => {
    const { service, storage, published } = setup()
    storage.memories.propose({ memoryId: 'g1', scope: 'global', content: '全局偏好' })
    published.length = 0
    service.respond({ sessionId: 's1', memoryId: 'g1', action: 'accept' })
    expect(published[0]).toMatchObject({ runId: 's1', type: 'memory.accepted' })
    expect(storage.memories.get('g1')?.status).toBe('active')
  })

  it('管理界面没有会话时仍能确认遗留提议，只是不发事件', () => {
    const { service, storage, published } = setup()
    storage.memories.propose({ memoryId: 'g2', scope: 'global', content: '全局偏好' })
    published.length = 0
    expect(service.respond({ memoryId: 'g2', action: 'accept' })).toEqual({})
    expect(storage.memories.get('g2')?.status).toBe('active')
    expect(published).toEqual([])
  })

  it('管理界面没有会话时忽略遗留提议也不发事件', () => {
    const { service, storage, published } = setup()
    storage.memories.propose({ memoryId: 'g3', scope: 'global', content: '全局偏好' })
    published.length = 0
    expect(service.respond({ memoryId: 'g3', action: 'reject' })).toEqual({})
    expect(storage.memories.get('g3')).toBeUndefined()
    expect(published).toEqual([])
  })

  it('忽略没有来源运行的旧提议时用会话 id 记事件', () => {
    const { service, storage, published } = setup()
    storage.memories.propose({ memoryId: 'g4', scope: 'global', content: '全局偏好' })
    published.length = 0
    expect(service.respond({ sessionId: 's1', memoryId: 'g4', action: 'reject' })).toEqual({})
    expect(storage.memories.get('g4')).toBeUndefined()
    expect(published[0]).toMatchObject({ runId: 's1', type: 'memory.rejected' })
  })

  it('忽略后删除条目并发布 memory.rejected', () => {
    const { service, storage, published } = propose()
    expect(service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'reject' })).toEqual({})
    expect(storage.memories.get('mem-1')).toBeUndefined()
    expect(published.map((event) => event.type)).toEqual(['memory.rejected'])
  })

  it('重复确认是界面重复提交，不报错也不再写事件', () => {
    const { service, published } = propose()
    service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'accept' })
    published.length = 0
    expect(service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'accept' })).toEqual({})
    expect(published).toEqual([])
  })

  it('已经生效的条目不能再忽略', () => {
    const { service } = propose()
    service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'accept' })
    expect(
      errorCode(() => service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'reject' })),
    ).toBe(MemoryErrorCode.AlreadyHandled)
  })

  it('条目不存在时报 memory.not_found', () => {
    const { service } = setup()
    expect(
      errorCode(() => service.respond({ sessionId: 's1', memoryId: 'missing', action: 'accept' })),
    ).toBe(MemoryErrorCode.NotFound)
  })
})

describe('createMemoryService：管理界面（M7-04）', () => {
  const seed = () => {
    const harness = setup()
    harness.storage.memories.propose({ memoryId: 'g1', scope: 'global', content: '全局偏好' })
    harness.storage.memories.confirm('g1')
    harness.service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '项目约定',
    })
    return harness
  }

  it('列出全部范围，可按范围与状态筛选', () => {
    const { service } = seed()
    expect(service.list().entries.map((entry) => entry.memoryId)).toEqual(['mem-1', 'g1'])
    expect(service.list({ scope: 'global' }).entries.map((entry) => entry.memoryId)).toEqual(['g1'])
    expect(service.list({ status: 'proposed' }).entries.map((entry) => entry.memoryId)).toEqual([
      'mem-1',
    ])
  })

  it('编辑正文并更新更新时间', () => {
    const { service, storage } = seed()
    const { entry } = service.update({ memoryId: 'mem-1', content: '  新的约定  ' })
    expect(entry).toMatchObject({ memoryId: 'mem-1', content: '  新的约定  ' })
    expect(storage.memories.get('mem-1')?.content).toBe('  新的约定  ')
  })

  it('编辑不存在或空内容时报错', () => {
    const { service } = seed()
    expect(errorCode(() => service.update({ memoryId: 'missing', content: 'x' }))).toBe(
      MemoryErrorCode.NotFound,
    )
    expect(errorCode(() => service.update({ memoryId: 'mem-1', content: '   ' }))).toBe(
      'storage.invalid_record',
    )
  })

  it('删除会话范围的条目，并把事件记进那个会话', () => {
    const { service, storage, published } = seed()
    service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'session',
      content: '会话约定',
    })
    published.length = 0
    expect(service.remove({ memoryId: 'mem-2' })).toEqual({})
    expect(storage.memories.get('mem-2')).toBeUndefined()
    expect(published).toEqual([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 456,
        type: 'memory.deleted',
        payload: { memoryId: 'mem-2', scope: 'session' },
      },
    ])
  })

  it('删除没有来源运行的会话记忆时用会话 id 记事件', () => {
    const { service, storage, published } = setup()
    storage.memories.propose({
      memoryId: 'old-session',
      scope: 'session',
      sessionId: 's1',
      content: '旧会话记忆',
    })
    published.length = 0
    service.remove({ memoryId: 'old-session' })
    expect(published[0]).toMatchObject({
      runId: 's1',
      type: 'memory.deleted',
      payload: { memoryId: 'old-session', scope: 'session' },
    })
  })

  it('从某个会话删除项目条目时按给出的会话记事件', () => {
    const { service, published } = seed()
    published.length = 0
    service.remove({ memoryId: 'mem-1', sessionId: 's1' })
    expect(published[0]).toMatchObject({
      sessionId: 's1',
      type: 'memory.deleted',
      payload: { memoryId: 'mem-1', scope: 'project' },
    })
  })

  it('没有会话上下文时，项目与全局条目只改存储', () => {
    const { service, published } = seed()
    published.length = 0
    service.remove({ memoryId: 'g1' })
    service.remove({ memoryId: 'mem-1' })
    expect(published).toEqual([])
  })

  it('删除不存在的条目时报 memory.not_found', () => {
    const { service } = seed()
    expect(errorCode(() => service.remove({ memoryId: 'missing' }))).toBe(MemoryErrorCode.NotFound)
  })
})

describe('createMemoryService：创建、钉选、遗忘与更正（M10-01）', () => {
  const allScopes = {
    memory: { scopes: ['session', 'project', 'global'] as AgentDefinition['memory']['scopes'] },
  }
  const autoWriteScopes = {
    memory: {
      scopes: ['session', 'project', 'global'] as AgentDefinition['memory']['scopes'],
      write: 'auto' as const,
    },
    autoWriteEnabled: true,
  }

  it('用户直接创建生效条目，归属按范围校验', () => {
    const { service, storage } = setup()
    const { entry } = service.create({
      scope: 'project',
      projectId: 'p1',
      content: '  约定  ',
      importance: 0.8,
    })
    expect(entry).toMatchObject({
      scope: 'project',
      projectId: 'p1',
      content: '约定',
      status: 'active',
      source: 'user',
      importance: 0.8,
      pinned: false,
      useCount: 0,
    })
    expect(storage.memories.get(entry.memoryId)).toBeDefined()
    expect(service.create({ scope: 'global', content: '全局' }).entry).toMatchObject({
      scope: 'global',
      status: 'active',
    })
    expect(
      service.create({ scope: 'session', sessionId: 's1', content: '会话' }).entry,
    ).toMatchObject({ scope: 'session', sessionId: 's1' })
  })

  it('创建时缺少归属、归属不存在时报错', () => {
    const { service } = setup()
    expect(errorCode(() => service.create({ scope: 'session', content: 'x' }))).toBe(
      MemoryErrorCode.InvalidOwner,
    )
    expect(
      errorCode(() => service.create({ scope: 'session', sessionId: 's9', content: 'x' })),
    ).toBe('storage.not_found')
    expect(errorCode(() => service.create({ scope: 'project', content: 'x' }))).toBe(
      MemoryErrorCode.InvalidOwner,
    )
    expect(
      errorCode(() => service.create({ scope: 'project', projectId: 'p9', content: 'x' })),
    ).toBe('storage.not_found')
  })

  it('钉选与取消钉选；条目不存在时报 memory.not_found', () => {
    const { service } = setup()
    const { entry } = service.create({ scope: 'global', content: 'x' })
    expect(service.pin({ memoryId: entry.memoryId, pinned: true }).entry.pinned).toBe(true)
    expect(service.pin({ memoryId: entry.memoryId, pinned: false }).entry.pinned).toBe(false)
    expect(errorCode(() => service.pin({ memoryId: 'missing', pinned: true }))).toBe(
      MemoryErrorCode.NotFound,
    )
  })

  it('未注入 id 与时钟时使用默认实现', () => {
    const { service } = setup({ defaultIds: true })
    const before = Date.now()
    const { entry } = service.create({ scope: 'global', content: '默认实现' })
    expect(entry.memoryId).toMatch(/^[0-9a-f-]{36}$/)
    expect(entry.createdAt).toBeGreaterThanOrEqual(before)
    expect(entry.updatedAt).toBe(entry.createdAt)
  })

  it('按 id 遗忘：硬删除并发布 memory.deleted', () => {
    const { service, storage, published } = setup(autoWriteScopes)
    const { entry } = service.create({ scope: 'global', content: '全局' })
    published.length = 0
    expect(
      service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: entry.memoryId }),
    ).toEqual({ memoryId: entry.memoryId })
    expect(storage.memories.get(entry.memoryId)).toBeUndefined()
    expect(published).toEqual([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 456,
        type: 'memory.deleted',
        payload: { memoryId: entry.memoryId, scope: 'global' },
      },
    ])
  })

  it('遗忘时校验策略、范围与归属', () => {
    const never = setup({ memory: { write: 'never' } })
    never.storage.memories.create({ memoryId: 'g1', scope: 'global', content: 'x' })
    expect(
      errorCode(() =>
        never.service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: 'g1' }),
      ),
    ).toBe(MemoryErrorCode.Disabled)

    const limited = setup({ memory: { scopes: ['project'] } })
    limited.storage.memories.create({ memoryId: 'g1', scope: 'global', content: 'x' })
    expect(
      errorCode(() =>
        limited.service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: 'g1' }),
      ),
    ).toBe(MemoryErrorCode.ScopeNotAllowed)

    const { service } = setup(allScopes)
    expect(
      errorCode(() => service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: 'nope' })),
    ).toBe(MemoryErrorCode.NotFound)
  })

  it('跨项目的条目按不存在处理', () => {
    const { service, storage } = setup(allScopes)
    storage.projects.create({ projectId: 'p2', name: 'B', path: '/work/b' })
    storage.sessions.create({
      sessionId: 's2',
      projectId: 'p2',
      workspacePath: '/work/b',
      title: 'B1',
    })
    storage.memories.create({
      memoryId: 'other',
      scope: 'project',
      projectId: 'p2',
      content: '别处的约定',
    })
    expect(
      errorCode(() => service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: 'other' })),
    ).toBe(MemoryErrorCode.NotFound)
    expect(
      errorCode(() =>
        service.correct({
          sessionId: 's1',
          runId: 'r1',
          agent,
          memoryId: 'other',
          content: 'x',
        }),
      ),
    ).toBe(MemoryErrorCode.NotFound)
  })

  it('跨会话的会话记忆按不存在处理', () => {
    const { service, storage } = setup(allScopes)
    storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: '/work',
      title: 'A2',
    })
    storage.memories.create({
      memoryId: 'other-session',
      scope: 'session',
      sessionId: 's2',
      content: '别的会话',
    })
    expect(
      errorCode(() =>
        service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: 'other-session' }),
      ),
    ).toBe(MemoryErrorCode.NotFound)
  })

  it('更正：新建同归属条目并取代旧条，旧条不再注入', () => {
    const { service, storage, published } = setup(autoWriteScopes)
    const { entry } = service.create({
      scope: 'project',
      projectId: 'p1',
      content: '旧约定',
      importance: 0.9,
    })
    published.length = 0
    const corrected = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent,
      memoryId: entry.memoryId,
      content: '  新约定  ',
    })
    expect(corrected).toMatchObject({ supersededBy: entry.memoryId, status: 'active' })
    expect(corrected.memoryId).not.toBe(entry.memoryId)
    expect(storage.memories.get(corrected.memoryId)).toMatchObject({
      scope: 'project',
      projectId: 'p1',
      content: '新约定',
      status: 'active',
      importance: 0.9,
      source: 'remember',
    })
    expect(storage.memories.get(entry.memoryId)?.supersededBy).toBe(corrected.memoryId)
    expect(
      storage.memories.list({ sessionId: 's1', projectId: 'p1' }).map((item) => item.memoryId),
    ).not.toContain(entry.memoryId)
    expect(published).toEqual([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 456,
        type: 'memory.accepted',
        payload: {
          memoryId: corrected.memoryId,
          scope: 'project',
          content: '新约定',
          origin: 'correct',
        },
      },
    ])
  })

  it('更正全局条目时不需要归属字段', () => {
    const { service, storage } = setup(allScopes)
    const { entry } = service.create({ scope: 'global', content: '全局旧约定' })
    const corrected = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent,
      memoryId: entry.memoryId,
      content: '全局新约定',
    })
    const row = storage.memories.get(corrected.memoryId)!
    expect(row).toMatchObject({ scope: 'global', content: '全局新约定' })
    expect('projectId' in row).toBe(false)
    expect('sessionId' in row).toBe(false)
  })

  it('更正会话范围条目时保留会话归属', () => {
    const { service, storage } = setup(allScopes)
    const { entry } = service.create({ scope: 'session', sessionId: 's1', content: '会话旧约定' })
    const corrected = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent,
      memoryId: entry.memoryId,
      content: '会话新约定',
    })
    expect(storage.memories.get(corrected.memoryId)).toMatchObject({
      scope: 'session',
      sessionId: 's1',
      content: '会话新约定',
    })
  })

  it('Agent 未配置记忆时遗忘与更正都拒绝', () => {
    const { service, storage } = setup({ definition: 'missing' })
    storage.memories.create({ memoryId: 'g1', scope: 'global', content: 'x' })
    expect(
      errorCode(() => service.forget({ sessionId: 's1', runId: 'r1', agent, memoryId: 'g1' })),
    ).toBe(MemoryErrorCode.Disabled)
    expect(
      errorCode(() =>
        service.correct({
          sessionId: 's1',
          runId: 'r1',
          agent,
          memoryId: 'g1',
          content: 'y',
        }),
      ),
    ).toBe(MemoryErrorCode.Disabled)
  })

  it('auto 更正全局记忆时写入新条目并取代旧条目', () => {
    const { service, storage } = setup(autoWriteScopes)
    storage.memories.create({ memoryId: 'g-old', scope: 'global', content: '旧全局说明' })
    const corrected = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent,
      memoryId: 'g-old',
      content: '新全局说明',
    })
    expect(storage.memories.get('g-old')?.supersededBy).toBe(corrected.memoryId)
    expect(storage.memories.get(corrected.memoryId)?.scope).toBe('global')
  })

  it('更正完成状态时会取代同主题仍描述下一步的其它活跃记忆', () => {
    const { service, storage } = setup(autoWriteScopes)
    const progress = [
      { memoryId: 'p1', content: 'M11-01 完成，下一步 M11-06 与 storage.ts。' },
      { memoryId: 'p2', content: '下一步：M11-02 虚拟滚动，然后拆分 storage.ts。' },
      { memoryId: 'p3', content: 'M11 收尾检查尚未完成。' },
      { memoryId: 'keep', content: '无关：提交信息用中文。' },
    ]
    for (const note of progress) {
      storage.memories.create({
        memoryId: note.memoryId,
        scope: 'project',
        projectId: 'p1',
        content: note.content,
      })
    }
    const corrected = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent,
      memoryId: 'p2',
      content: 'M11 已全线完成，0.2.1 已发布。',
    })
    expect(storage.memories.get('p2')?.supersededBy).toBe(corrected.memoryId)
    expect(storage.memories.get('p1')?.supersededBy).toBe(corrected.memoryId)
    expect(storage.memories.get('p3')?.supersededBy).toBe(corrected.memoryId)
    expect(storage.memories.get('keep')?.supersededBy).toBeUndefined()
  })

  it('auto remember 更正目标不存在时仍写入新条目', () => {
    const { service, storage } = setup(autoWriteScopes)
    const created = service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '新的进度说明',
      correctsMemoryId: 'missing-id',
      proposalKind: 'correct',
    })
    expect(created.status).toBe('active')
    expect(storage.memories.get(created.memoryId)?.content).toBe('新的进度说明')
    expect(storage.memories.get('missing-id')).toBeUndefined()
  })

  it('auto remember 带 correct 提案时立即取代并清理同主题陈旧条目', () => {
    const { service, storage, published } = setup(autoWriteScopes)
    const target = storage.memories.create({
      memoryId: 't1',
      scope: 'project',
      projectId: 'p1',
      content: '下一步：拆分 storage.ts',
    })
    storage.memories.create({
      memoryId: 'stale',
      scope: 'project',
      projectId: 'p1',
      content: 'M11 还剩 storage.ts 待拆分，下一步写测试。',
    })
    const corrected = service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: 'M11 已完成，storage.ts 已拆分。',
      correctsMemoryId: target.memoryId,
      proposalKind: 'correct',
    })
    expect(corrected.status).toBe('active')
    expect(storage.memories.get(target.memoryId)?.supersededBy).toBe(corrected.memoryId)
    expect(storage.memories.get('stale')?.supersededBy).toBe(corrected.memoryId)
    expect(published.filter((event) => event.type === 'memory.merged').length).toBeGreaterThan(0)
  })

  it('propose：forget 写入待确认的删除提议，接受后才删除目标', () => {
    const proposeAgent = {
      id: BUILTIN_CODER.id,
      version: 1,
    }
    const { service, storage, published } = setup({
      memory: { write: 'propose', scopes: ['global', 'project', 'session'] },
    })
    const entry = storage.memories.create({
      memoryId: 'g-forget',
      scope: 'global',
      content: '待删除的全局记忆',
    })
    const proposed = service.forget({
      sessionId: 's1',
      runId: 'r1',
      agent: proposeAgent,
      memoryId: entry.memoryId,
    })
    expect(storage.memories.get(entry.memoryId)?.status).toBe('active')
    expect(storage.memories.get(proposed.memoryId)).toMatchObject({
      proposalKind: 'forget',
      correctsMemoryId: entry.memoryId,
      status: 'proposed',
    })
    expect(published.at(-1)).toMatchObject({ type: 'memory.proposed' })
    service.respond({ sessionId: 's1', memoryId: proposed.memoryId, action: 'accept' })
    expect(storage.memories.get(entry.memoryId)).toBeUndefined()
  })

  it('接受未预取代的 correct 提议时仍取代目标', () => {
    const { service, storage } = setup({
      memory: { write: 'propose', scopes: ['global', 'project', 'session'] },
    })
    storage.memories.create({
      memoryId: 'legacy',
      scope: 'project',
      projectId: 'p1',
      content: '旧说明',
    })
    storage.memories.propose({
      memoryId: 'legacy-corr',
      scope: 'project',
      projectId: 'p1',
      content: '新说明',
      correctsMemoryId: 'legacy',
      proposalKind: 'correct',
    })
    service.respond({ sessionId: 's1', memoryId: 'legacy-corr', action: 'accept' })
    expect(storage.memories.get('legacy')?.supersededBy).toBe('legacy-corr')
    expect(storage.memories.get('legacy-corr')?.status).toBe('active')
  })

  it('接受 correct 提议时目标已不存在仍确认新内容', () => {
    const { service, storage } = setup()
    storage.memories.propose({
      memoryId: 'cp',
      scope: 'global',
      content: '新内容',
      correctsMemoryId: 'missing',
      proposalKind: 'correct',
    })
    service.respond({ sessionId: 's1', memoryId: 'cp', action: 'accept' })
    expect(storage.memories.get('cp')?.status).toBe('active')
    expect(storage.memories.get('missing')).toBeUndefined()
  })

  it('接受 forget 提议时目标已不存在则只删除提议', () => {
    const { service, storage } = setup({
      memory: { write: 'propose', scopes: ['global', 'project', 'session'] },
    })
    storage.memories.propose({
      memoryId: 'fp',
      scope: 'global',
      content: 'gone',
      correctsMemoryId: 'gone',
      proposalKind: 'forget',
    })
    service.respond({ sessionId: 's1', memoryId: 'fp', action: 'accept' })
    expect(storage.memories.get('fp')).toBeUndefined()
  })

  it('propose：correct 立即取代原条目但仍待确认；接受后变为 active', () => {
    const proposeAgent = {
      id: BUILTIN_CODER.id,
      version: 1,
    }
    const { service, storage } = setup({
      memory: { write: 'propose', scopes: ['global', 'project', 'session'] },
    })
    const entry = storage.memories.create({
      memoryId: 'g-correct',
      scope: 'project',
      projectId: 'p1',
      content: '旧进度说明',
    })
    const proposed = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent: proposeAgent,
      memoryId: entry.memoryId,
      content: '新进度说明',
    })
    expect(proposed.status).toBe('proposed')
    expect(storage.memories.get(entry.memoryId)?.supersededBy).toBe(proposed.memoryId)
    expect(storage.memories.get(proposed.memoryId)?.status).toBe('proposed')
    service.respond({ sessionId: 's1', memoryId: proposed.memoryId, action: 'accept' })
    expect(storage.memories.get(proposed.memoryId)?.status).toBe('active')
    expect(storage.memories.get(proposed.memoryId)?.content).toBe('新进度说明')
  })

  it('propose：correct 立即取代关联的陈旧进度条目', () => {
    const proposeAgent = { id: BUILTIN_CODER.id, version: 1 }
    const { service, storage } = setup({
      memory: { write: 'propose', scopes: ['global', 'project', 'session'] },
    })
    storage.memories.create({
      memoryId: 'm-old-1',
      scope: 'project',
      projectId: 'p1',
      content: 'M11-01 已合并，下一步是 M11-06 虚拟滚动与 storage.ts 拆分。',
    })
    const target = storage.memories.create({
      memoryId: 'm-old-2',
      scope: 'project',
      projectId: 'p1',
      content: '下一步：M11-02 message-list 虚拟滚动，然后拆分 storage.ts。',
    })
    const proposed = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent: proposeAgent,
      memoryId: target.memoryId,
      content: 'M11 已全线完成。',
    })
    expect(proposed.status).toBe('proposed')
    expect(storage.memories.get('m-old-1')?.supersededBy).toBe(proposed.memoryId)
    expect(storage.memories.get('m-old-2')?.supersededBy).toBe(proposed.memoryId)
  })

  it('拒绝 correct 提议时恢复被取代的旧条目', () => {
    const proposeAgent = { id: BUILTIN_CODER.id, version: 1 }
    const { service, storage } = setup({
      memory: { write: 'propose', scopes: ['global', 'project', 'session'] },
    })
    storage.memories.create({
      memoryId: 'stale',
      scope: 'project',
      projectId: 'p1',
      content: '下一步：继续拆分 storage.ts',
    })
    const entry = storage.memories.create({
      memoryId: 'old',
      scope: 'project',
      projectId: 'p1',
      content: '旧进度：M11-02 虚拟滚动',
    })
    const proposed = service.correct({
      sessionId: 's1',
      runId: 'r1',
      agent: proposeAgent,
      memoryId: entry.memoryId,
      content: 'M11 已全线完成',
    })
    expect(storage.memories.get(entry.memoryId)?.supersededBy).toBe(proposed.memoryId)
    storage.memories.supersede('stale', proposed.memoryId)
    service.respond({ sessionId: 's1', memoryId: proposed.memoryId, action: 'reject' })
    expect(storage.memories.get(entry.memoryId)?.supersededBy).toBeUndefined()
    expect(storage.memories.get('stale')?.supersededBy).toBeUndefined()
    expect(storage.memories.get(proposed.memoryId)).toBeUndefined()
  })

  it('拒绝提议后记 tombstone，相同内容不能再 propose', () => {
    const { service, storage } = setup()
    const content = '重复拒绝测试：提交标题用动词开头'
    service.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'global', content })
    service.respond({ sessionId: 's1', memoryId: 'mem-1', action: 'reject' })
    expect(
      storage.memories.isRejected({
        scope: 'global',
        contentHash: memoryContentFingerprint(content),
      }),
    ).toBe(true)
    expect(
      errorCode(() =>
        service.remember({ sessionId: 's1', runId: 'r1', agent, scope: 'global', content }),
      ),
    ).toBe(MemoryErrorCode.RejectedDuplicate)
  })

  it('只能更正已生效的条目', () => {
    const { service } = setup(allScopes)
    const proposed = service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '待确认',
    })
    expect(
      errorCode(() =>
        service.correct({
          sessionId: 's1',
          runId: 'r1',
          agent,
          memoryId: proposed.memoryId,
          content: 'x',
        }),
      ),
    ).toBe(MemoryErrorCode.NotActive)
  })
})

describe('createMemoryService：空闲巩固（M10-04）', () => {
  it('合并同范围同归属的近重复条目，保留钉选与较高重要性', () => {
    const { service, storage, published } = setup()
    const keeper = service.create({
      scope: 'project',
      projectId: 'p1',
      content: '提交信息用中文',
      importance: 0.4,
    }).entry
    service.pin({ memoryId: keeper.memoryId, pinned: true })
    const duplicate = service.create({
      scope: 'project',
      projectId: 'p1',
      content: '提交信息用中文。',
      importance: 0.8,
    }).entry
    storage.projects.create({ projectId: 'p2', name: 'B', path: '/work/b' })
    storage.memories.create({
      memoryId: 'other-project',
      scope: 'project',
      projectId: 'p2',
      content: '提交信息用中文！',
    })

    const result = service.consolidate({ sessionId: 's1' })
    expect(result.merged).toBe(1)
    expect(storage.memories.get(duplicate.memoryId)?.supersededBy).toBe(keeper.memoryId)
    expect(storage.memories.get(keeper.memoryId)).toMatchObject({
      pinned: true,
      importance: 0.8,
    })
    // 跨项目不合并。
    expect(storage.memories.get('other-project')?.supersededBy).toBeUndefined()
    expect(published.filter((event) => event.type === 'memory.merged')).toHaveLength(1)
  })

  it('长期未用且低分的非钉选条目降权，钉选与最近使用的条目不受影响', () => {
    let clock = 1_000_000
    const storage = createMemoryStorage({ now: () => clock })
    storage.projects.create({ projectId: 'p1', name: 'A', path: '/work/a' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/a',
      title: 'A1',
    })
    const published: UnsequencedEvent[] = []
    const service = createMemoryService({
      storage,
      events: {
        publish: (events) => {
          published.push(...events)
          return []
        },
      },
      definition: () => ({ ...BUILTIN_CODER, memory: BUILTIN_CODER.memory }),
      autoWriteEnabled: () => false,
      createId: () => `mem-${clock++}`,
      now: () => clock,
    })
    const old = service.create({
      scope: 'global',
      content: '很长时间没用到的约定',
      importance: 0.3,
    }).entry
    const pinned = service.create({
      scope: 'global',
      content: '钉选的旧约定',
      importance: 0.3,
    }).entry
    service.pin({ memoryId: pinned.memoryId, pinned: true })
    const used = service.create({
      scope: 'global',
      content: '最近用过的约定',
      importance: 0.3,
    }).entry
    clock += 120 * 24 * 60 * 60 * 1000
    storage.memories.touchUsage([used.memoryId], clock)

    const result = service.consolidate({
      sessionId: 's1',
      idleBeforeMs: 90 * 24 * 60 * 60 * 1000,
      decayStep: 0.1,
    })

    expect(result.decayed).toBe(1)
    expect(storage.memories.get(old.memoryId)?.importance).toBe(0.2)
    expect(storage.memories.get(pinned.memoryId)?.importance).toBe(0.3)
    expect(storage.memories.get(used.memoryId)?.importance).toBe(0.3)
    expect(storage.memories.get(old.memoryId)?.updatedAt).toBe(old.updatedAt)
  })

  it('不再对已是最低权重的空闲条目重复衰减', () => {
    let clock = 2_000_000
    const storage = createMemoryStorage({ now: () => clock })
    storage.projects.create({ projectId: 'p1', name: 'A', path: '/work/a' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/a',
      title: 'A1',
    })
    const service = createMemoryService({
      storage,
      events: { publish: () => [] },
      definition: () => ({ ...BUILTIN_CODER, memory: BUILTIN_CODER.memory }),
      autoWriteEnabled: () => false,
      createId: () => 'mem-floor',
      now: () => clock,
    })
    const atFloor = service.create({
      scope: 'global',
      content: '已在最低权重',
      importance: 0.1,
    }).entry
    clock += 120 * 24 * 60 * 60 * 1000
    expect(
      service.consolidate({
        sessionId: 's1',
        idleBeforeMs: 90 * 24 * 60 * 60 * 1000,
        decayStep: 0.05,
      }).decayed,
    ).toBe(0)
    expect(storage.memories.get(atFloor.memoryId)?.importance).toBe(0.1)
  })

  it('合并时把钉选状态折进同分保留条目', () => {
    const { service, storage } = setup()
    const keeper = service.create({ scope: 'global', content: '同分约定', importance: 0.5 }).entry
    const duplicate = service.create({
      scope: 'global',
      content: '同分约定。',
      importance: 0.5,
    }).entry
    service.pin({ memoryId: duplicate.memoryId, pinned: true })
    expect(service.consolidate({ sessionId: 's1' }).merged).toBe(1)
    const stillActive = [keeper, duplicate]
      .map((entry) => storage.memories.get(entry.memoryId))
      .filter((entry) => entry?.supersededBy === undefined)
    expect(stillActive).toHaveLength(1)
    expect(stillActive[0]?.pinned).toBe(true)
  })

  it('合并全局近重复时不发 memory.merged（无会话可归属）', () => {
    const { service, published } = setup()
    service.create({ scope: 'global', content: '全局约定', importance: 0.4 })
    service.create({ scope: 'global', content: '全局约定。', importance: 0.4 })
    published.length = 0
    service.consolidate({})
    expect(published.filter((event) => event.type === 'memory.merged')).toHaveLength(0)
  })
})

describe('createMemoryService：按需回忆（M10-03）', () => {
  it('按查询检索、隔离范围并累计使用次数', () => {
    const { service, storage } = setup()
    const global = service.create({ scope: 'global', content: '提交信息用中文' }).entry
    service.create({ scope: 'project', projectId: 'p1', content: '先跑 pnpm test' })
    storage.projects.create({ projectId: 'p2', name: 'B', path: '/work/b' })
    storage.sessions.create({
      sessionId: 's2',
      projectId: 'p2',
      workspacePath: '/work/b',
      title: 'B1',
    })
    storage.memories.create({
      memoryId: 'other',
      scope: 'project',
      projectId: 'p2',
      content: '其他项目的中文约定',
    })

    const recalled = service.recall({ sessionId: 's1', agent, query: '中文' })
    expect(recalled.entries.map((entry) => entry.memoryId)).toEqual([global.memoryId])
    expect(storage.memories.get(global.memoryId)).toMatchObject({
      useCount: 1,
      lastUsedAt: 456,
    })

    expect(service.recall({ sessionId: 's1', agent, query: 'pnpm' }).entries).toHaveLength(1)
    expect(service.recall({ sessionId: 's1', agent, query: '中文' }).entries).toHaveLength(1)
    expect(storage.memories.get(global.memoryId)?.useCount).toBe(2)
  })

  it('recall 支持无空格中文问句检索', () => {
    const { service } = setup()
    const entry = service.create({
      scope: 'project',
      projectId: 'p1',
      content: '虚拟仓鼠「月桂叶饼干」平时吃种子混合粮',
    }).entry
    const recalled = service.recall({
      sessionId: 's1',
      agent,
      query: '虚拟仓鼠平时吃什么',
    })
    expect(recalled.entries.map((row) => row.memoryId)).toEqual([entry.memoryId])
  })

  it('支持自定义 recall limit 并在 Agent 未声明范围时拒绝', () => {
    const { service } = setup()
    service.create({ scope: 'global', content: 'alpha beta gamma' })
    expect(
      service.recall({ sessionId: 's1', agent, query: 'alpha', limit: 1 }).entries,
    ).toHaveLength(1)

    const emptyScopes = setup({ memory: { scopes: [], write: 'propose' } })
    expect(
      errorCode(() => emptyScopes.service.recall({ sessionId: 's1', agent, query: 'alpha' })),
    ).toBe(MemoryErrorCode.Disabled)
  })

  it('按 Agent 声明收窄范围，未配置或会话不存在时拒绝', () => {
    const limited = setup({ memory: { scopes: ['session'] } })
    limited.service.create({ scope: 'global', content: '全局中文约定' })
    expect(limited.service.recall({ sessionId: 's1', agent, query: '中文' })).toEqual({
      entries: [],
    })

    const missing = setup({ definition: 'missing' })
    expect(errorCode(() => missing.service.recall({ sessionId: 's1', agent, query: 'x' }))).toBe(
      MemoryErrorCode.Disabled,
    )

    const normal = setup()
    expect(errorCode(() => normal.service.recall({ sessionId: 'nope', agent, query: 'x' }))).toBe(
      'storage.not_found',
    )
  })

  it('后台提取：project 新增记忆直接生效，global 与更正静默进入待审批', () => {
    const { service, storage, published } = setup({
      memory: { write: 'propose', scopes: ['session', 'project', 'global'] },
    })

    const projectEntry = service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '项目约定：提交前跑 pnpm lint',
      source: 'extract',
    })
    expect(projectEntry.status).toBe('active')
    expect(storage.memories.get(projectEntry.memoryId)?.status).toBe('active')
    expect(published.at(-1)).toMatchObject({
      type: 'memory.accepted',
      payload: { memoryId: projectEntry.memoryId, origin: 'auto' },
    })

    const globalEntry = service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'global',
      content: '全局偏好：注释用中文',
      source: 'extract',
    })
    expect(globalEntry.status).toBe('proposed')
    expect(published.at(-1)).toMatchObject({
      type: 'memory.proposed',
      payload: { memoryId: globalEntry.memoryId, silent: true },
    })

    const corrected = service.remember({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '项目约定：提交前跑 pnpm test:unit',
      source: 'extract',
      correctsMemoryId: projectEntry.memoryId,
    })
    expect(corrected.status).toBe('proposed')
    expect(published.at(-1)).toMatchObject({
      type: 'memory.proposed',
      payload: { memoryId: corrected.memoryId, silent: true },
    })
  })
})
