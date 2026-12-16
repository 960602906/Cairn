import { BUILTIN_CODER } from '@cairn/core'
import type { HostModelConfig, ModelRef, UnsequencedEvent } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { describe, expect, it, vi } from 'vitest'
import { createSessionEventService } from './event-service.js'
import { memoryExtractTurnInput } from './memory-extract.js'
import { createMemoryExtractService } from './memory-extract-service.js'
import type { RememberParams } from './memory-service.js'

const sessionModel = { providerId: 'local', modelId: 'main' }
const agent = { id: BUILTIN_CODER.id, version: 1 }

const configOf = (model: ModelRef): HostModelConfig => ({
  kind: 'openai',
  baseUrl: 'http://127.0.0.1/v1',
  profile: {
    id: model.modelId,
    contextWindow: 8_000,
    maxOutputTokens: 1_000,
    supportsTools: true,
    supportsParallelToolCalls: false,
    supportsReasoning: false,
  },
})

function setup(
  options: {
    readonly generateFromChat?: boolean
    readonly allowSensitiveMemory?: boolean
    readonly configured?: boolean
    readonly mode?: 'interactive' | 'unattended'
    readonly write?: 'never' | 'propose' | 'auto'
    readonly scopes?: readonly ('session' | 'project' | 'global')[]
    readonly shouldSkip?: (sessionId: string) => boolean
    readonly failResult?: boolean
    readonly throwError?: boolean
    readonly pause?: Promise<void>
    readonly text?: string
    readonly definitionMissing?: boolean
    readonly noSecrets?: boolean
    readonly rememberThrowsOnce?: boolean
    readonly defaultClock?: boolean
    readonly missingSession?: boolean
    readonly noComplete?: boolean
    readonly noOnError?: boolean
    readonly pauseResolve?: Promise<void>
    readonly cooldownMs?: number
    readonly minTurnsBetweenExtracts?: number
    readonly minUserTextLength?: number
    readonly now?: () => number
  } = {},
) {
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: '/work',
    title: '修复',
    model: sessionModel,
  })
  const events = createSessionEventService({ storage })
  const requests: { system?: string; content: string }[] = []
  const complete = async (request: {
    readonly systemPrompt?: string
    readonly messages: readonly { readonly content: string }[]
  }) => {
    requests.push({
      ...(request.systemPrompt === undefined ? {} : { system: request.systemPrompt }),
      content: request.messages.map((message) => message.content).join('\n'),
    })
    if (options.pause) await options.pause
    if (options.throwError) throw new Error('boom')
    if (options.failResult) {
      return { ok: false as const, error: { code: 'model.failed' }, retryable: false }
    }
    return {
      ok: true as const,
      text: options.text ?? JSON.stringify([{ scope: 'project', content: '提交信息用中文' }]),
      usage: { inputTokens: 10, outputTokens: 5 },
    }
  }
  const remember = vi.fn((_input: RememberParams) => {
    if (options.rememberThrowsOnce && remember.mock.calls.length === 1) {
      throw new Error('memory.scope_not_allowed')
    }
    return { memoryId: 'm1', status: 'proposed' as const }
  })
  const onError = vi.fn()
  const storagePort = options.missingSession
    ? ({
        memories: storage.memories,
        sessions: { get: () => undefined },
      } as unknown as typeof storage)
    : storage
  const service = createMemoryExtractService({
    events,
    storage: storagePort,
    settings: {
      get: () => ({
        locale: 'zh-CN',
        providers: [],
        ...(options.generateFromChat === false ? { generateFromChat: false } : {}),
        ...(options.allowSensitiveMemory === true ? { allowSensitiveMemory: true } : {}),
      }),
      hostModelConfig: (model) => (options.configured === false ? undefined : configOf(model)),
      credentialRef: () => (options.pauseResolve === undefined ? undefined : 'ref'),
    },
    credentials: {
      resolve: async () => {
        if (options.pauseResolve) await options.pauseResolve
        return undefined
      },
    },
    memories: { remember },
    definition: () =>
      options.definitionMissing
        ? undefined
        : {
            ...BUILTIN_CODER,
            memory: {
              scopes: [...(options.scopes ?? ['session', 'project', 'global'])],
              write: options.write ?? 'propose',
            },
          },
    ...(options.noComplete ? {} : { complete }),
    ...(options.noSecrets ? {} : { secrets: () => ['known-secret-123'] }),
    ...(options.defaultClock ? {} : { now: options.now ?? (() => 99) }),
    ...(options.cooldownMs === undefined ? {} : { cooldownMs: options.cooldownMs }),
    ...(options.minTurnsBetweenExtracts === undefined
      ? {}
      : { minTurnsBetweenExtracts: options.minTurnsBetweenExtracts }),
    ...(options.minUserTextLength === undefined
      ? {}
      : { minUserTextLength: options.minUserTextLength }),
    ...(options.noOnError ? {} : { onError }),
    ...(options.shouldSkip === undefined ? {} : { shouldSkip: options.shouldSkip }),
  })
  return {
    events,
    requests,
    remember,
    onError,
    service,
    storage,
    requestsCount: () => requests.length,
  }
}

const opened = (): UnsequencedEvent => ({
  v: 1,
  sessionId: 's1',
  runId: 'r1',
  ts: 1,
  type: 'session.created',
  payload: {
    projectId: 'p1',
    projectPath: '/work',
    workspacePath: '/work',
    title: '修复',
    model: sessionModel,
  },
})

const runCreated = (mode: 'interactive' | 'unattended' = 'interactive'): UnsequencedEvent => ({
  v: 1,
  sessionId: 's1',
  runId: 'r1',
  ts: 1,
  type: 'run.created',
  payload: { agent, model: sessionModel, mode, limits: {} },
})

function turn(
  id = 't1',
  user = '请在回复里告诉我：这个项目提交信息用中文。',
  assistant = '好的，提交信息用中文。',
): UnsequencedEvent[] {
  return [
    {
      v: 1,
      sessionId: 's1',
      runId: 'r1',
      turnId: id,
      ts: 2,
      type: 'message.user',
      payload: { messageId: `u-${id}`, content: [{ type: 'text', text: user }] },
    },
    {
      v: 1,
      sessionId: 's1',
      runId: 'r1',
      turnId: id,
      ts: 3,
      type: 'message.assistant.completed',
      payload: {
        messageId: `a-${id}`,
        content: [{ type: 'text', text: assistant }],
        model: sessionModel,
      },
    },
    {
      v: 1,
      sessionId: 's1',
      runId: 'r1',
      turnId: id,
      ts: 4,
      type: 'turn.completed',
      payload: { durationMs: 5 },
    },
  ]
}

const publish = (events: ReturnType<typeof setup>['events'], batch: readonly UnsequencedEvent[]) =>
  events.publish(batch)

const waitRemember = (remember: ReturnType<typeof setup>['remember']) =>
  vi.waitFor(() => expect(remember).toHaveBeenCalled())

describe('createMemoryExtractService（M10-02）', () => {
  it('只读取最近一轮，不重放整场会话', async () => {
    const { events, requestsCount, service } = setup()
    const readAfter = vi.spyOn(events, 'readAfter')
    const readTurn = vi.spyOn(events, 'readTurn')
    publish(events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(requestsCount()).toBe(1))
    expect(readAfter).not.toHaveBeenCalled()
    expect(readTurn).toHaveBeenCalled()
    service.stop()
  })

  it('同一个 run 的第二轮仍然提取（run.created 早于上一轮结束）', async () => {
    const { events, requests, requestsCount, service } = setup({ cooldownMs: 0 })
    publish(events, [opened(), runCreated(), ...turn('t1')])
    await vi.waitFor(() => expect(requestsCount()).toBe(1))
    publish(events, turn('t2', '第二轮事实：发布前跑 e2e'))
    await vi.waitFor(() => expect(requestsCount()).toBe(2))
    expect(requests[1]?.content).toContain('第二轮事实：发布前跑 e2e')
    service.stop()
  })

  it('生成期间完成的轮次不会丢失，当前轮结束后继续处理最新一轮', async () => {
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    const { events, requests, requestsCount, service } = setup({ pause, cooldownMs: 0 })
    publish(events, [opened(), runCreated(), ...turn('t1')])
    await vi.waitFor(() => expect(requestsCount()).toBe(1))
    publish(events, turn('t2', '第二轮事实：不要动 API'))
    release()
    await vi.waitFor(() => expect(requestsCount()).toBe(2))
    expect(requests[1]?.content).toContain('第二轮事实：不要动 API')
    service.stop()
  })

  it('计划轮（含 propose_plan）不提取记忆', async () => {
    const { events, remember, requestsCount, service } = setup()
    const planTurn = turn('plan')
    publish(events, [
      opened(),
      runCreated(),
      planTurn[0]!,
      planTurn[1]!,
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 'plan',
        ts: 3.5,
        type: 'tool.requested',
        payload: {
          toolCallId: 'plan-1',
          name: 'propose_plan',
          input: { goal: '读代码' },
        },
      },
      planTurn[2]!,
    ])
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(remember).not.toHaveBeenCalled()
    expect(requestsCount()).toBe(0)
    service.stop()
  })

  it('模型返回空数组时不调用 remember', async () => {
    const h = setup({ text: '[]' })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(h.remember).not.toHaveBeenCalled()
    h.service.stop()
  })

  it('根轮次结束后提取并提议，记录 extract 来源与用量', async () => {
    const { events, requests, remember, service } = setup()
    publish(events, [opened(), runCreated(), ...turn()])
    await waitRemember(remember)
    expect(requests[0]?.system).toContain('You extract durable memory')
    expect(requests[0]?.content).toContain('请在回复里告诉我：这个项目提交信息用中文。')
    expect(requests[0]?.content).toContain('好的，提交信息用中文。')
    expect(remember).toHaveBeenCalledWith({
      sessionId: 's1',
      runId: 'r1',
      agent,
      scope: 'project',
      content: '提交信息用中文',
      mode: 'interactive',
      source: 'extract',
    })
    const usage = events.readAfter('s1', 0).filter((event) => event.type === 'usage.reported')
    expect(usage).toHaveLength(1)
    expect(usage[0]?.payload).toMatchObject({
      model: sessionModel,
      auxiliary: true,
      usage: { inputTokens: 10, outputTokens: 5 },
    })
    service.stop()
  })

  it('设置关闭、后台会话或无人值守运行时不提取', async () => {
    const off = setup({ generateFromChat: false })
    publish(off.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(off.remember).not.toHaveBeenCalled()
    off.service.stop()

    const skipped = setup({ shouldSkip: () => true })
    publish(skipped.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(skipped.remember).not.toHaveBeenCalled()
    skipped.service.stop()

    const unattended = setup({ mode: 'unattended' })
    publish(unattended.events, [opened(), runCreated('unattended'), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(unattended.remember).not.toHaveBeenCalled()
    unattended.service.stop()
  })

  it('没有提供方配置、Agent 不能写或范围为空时跳过', async () => {
    for (const options of [
      { configured: false },
      { write: 'never' as const },
      { scopes: [] as const },
    ]) {
      const h = setup(options)
      publish(h.events, [opened(), runCreated(), ...turn()])
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(h.requestsCount()).toBe(0)
      expect(h.remember).not.toHaveBeenCalled()
      h.service.stop()
    }
  })

  it('模型失败或抛错时只写 onError，不落库', async () => {
    const failed = setup({ failResult: true })
    publish(failed.events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(failed.onError).toHaveBeenCalled())
    expect(failed.remember).not.toHaveBeenCalled()
    expect(failed.requestsCount()).toBe(1)
    failed.service.stop()

    const thrown = setup({ throwError: true })
    publish(thrown.events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(thrown.onError).toHaveBeenCalled())
    expect(thrown.remember).not.toHaveBeenCalled()
    thrown.service.stop()
  })

  it('Agent 没有定义或会话缺失时跳过', async () => {
    for (const options of [{ definitionMissing: true }, { missingSession: true }] as const) {
      const h = setup(options)
      publish(h.events, [opened(), runCreated(), ...turn()])
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(h.requestsCount()).toBe(0)
      expect(h.remember).not.toHaveBeenCalled()
      h.service.stop()
    }
  })

  it('单条被拒绝时继续处理其余候选并记录错误', async () => {
    const text = JSON.stringify([
      { scope: 'project', content: '约定一：提交信息用中文' },
      { scope: 'project', content: '约定二：先跑单测' },
    ])
    const h = setup({ text, rememberThrowsOnce: true })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(h.remember).toHaveBeenCalledTimes(2))
    expect(h.onError).toHaveBeenCalledTimes(1)
    h.service.stop()
  })

  it('进行中停止后不再落库', async () => {
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    const h = setup({ pause, cooldownMs: 0 })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    h.service.stop()
    release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.remember).not.toHaveBeenCalled()
  })

  it('没有已知密钥与默认时钟时也能提取', async () => {
    const h = setup({ noSecrets: true, defaultClock: true })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await waitRemember(h.remember)
    expect(h.remember).toHaveBeenCalledTimes(1)
    h.service.stop()
  })

  it('未注入补全时创建服务不报错', () => {
    const h = setup({ noComplete: true, generateFromChat: false })
    expect(h.service).toBeTruthy()
    h.service.stop()
  })

  it('没有错误回调时失败也不抛', async () => {
    const h = setup({ noOnError: true, failResult: true })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(h.requestsCount()).toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.remember).not.toHaveBeenCalled()
    h.service.stop()
  })

  it('模型解析中停止后不再调用模型', async () => {
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    const h = setup({ pauseResolve: pause })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    h.service.stop()
    release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.requestsCount()).toBe(0)
  })

  it('停止后模型报错也不调用错误回调', async () => {
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    const h = setup({ pause, throwError: true })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    h.service.stop()
    release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.onError).not.toHaveBeenCalled()
  })

  it('秘密一律丢弃，敏感属性按设置放行', async () => {
    const text = JSON.stringify([
      { scope: 'project', content: 'token 是 sk-0123456789abcdef0123456789abcdef' },
      { scope: 'project', content: '密钥是 known-secret-123' },
      { scope: 'project', content: '联系邮箱 dev@example.com' },
      { scope: 'project', content: '提交信息用中文' },
    ])
    const h = setup({ text })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await waitRemember(h.remember)
    expect(h.remember).toHaveBeenCalledTimes(1)
    expect(h.remember).toHaveBeenCalledWith(expect.objectContaining({ content: '提交信息用中文' }))
    h.service.stop()

    const allowed = setup({ text, allowSensitiveMemory: true })
    publish(allowed.events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(allowed.remember).toHaveBeenCalledTimes(2))
    expect(allowed.remember).toHaveBeenCalledWith(
      expect.objectContaining({ content: '联系邮箱 dev@example.com' }),
    )
    allowed.service.stop()
  })

  it('每轮最多 3 条，并与已有记忆去重', async () => {
    const text = JSON.stringify([
      { scope: 'project', content: '约定一：提交信息用中文' },
      { scope: 'project', content: '约定二：先跑单测' },
      { scope: 'project', content: '约定三：回复用中文' },
      { scope: 'project', content: '约定四：不要自动提交' },
    ])
    const h = setup({ text })
    h.storage.memories.propose({
      memoryId: 'existing',
      scope: 'project',
      projectId: 'p1',
      content: '约定二：先跑单测',
    })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await vi.waitFor(() => expect(h.remember).toHaveBeenCalledTimes(3))
    expect(h.remember.mock.calls.map(([params]) => params.content)).toEqual([
      '约定一：提交信息用中文',
      '约定三：回复用中文',
      '约定四：不要自动提交',
    ])
    h.service.stop()
  })

  it('近重复提取带 memoryId 时走 remember 更正提案', async () => {
    const text = JSON.stringify([{ scope: 'project', content: '约定二：先跑单测并看覆盖率' }])
    const h = setup({ text })
    h.storage.memories.create({
      memoryId: 'existing',
      scope: 'project',
      projectId: 'p1',
      content: '约定二：先跑单测',
    })
    publish(h.events, [opened(), runCreated(), ...turn()])
    await waitRemember(h.remember)
    expect(h.remember).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '约定二：先跑单测并看覆盖率',
        correctsMemoryId: 'existing',
        proposalKind: 'correct',
      }),
    )
    h.service.stop()
  })

  it('stop 之后新完成的轮次不会再调度提取', async () => {
    const h = setup()
    h.service.stop()
    publish(h.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(h.remember).not.toHaveBeenCalled()
  })

  it('同一会话同时只跑一次，stop 后不再调用', async () => {
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    const h = setup({ pause, cooldownMs: 0 })
    publish(h.events, [opened(), runCreated(), ...turn('t1')])
    publish(h.events, [opened(), runCreated(), ...turn('t2')])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.requestsCount()).toBe(1)
    release()
    await waitRemember(h.remember)
    h.service.stop()

    const stopped = setup()
    stopped.service.stop()
    publish(stopped.events, [opened(), runCreated(), ...turn()])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(stopped.requestsCount()).toBe(0)
  })

  it('生成期间排队的每一轮都会被依次处理', async () => {
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    const h = setup({ pause, cooldownMs: 0 })
    publish(h.events, [opened(), runCreated(), ...turn('t1')])
    await vi.waitFor(() => expect(h.requestsCount()).toBe(1))
    publish(h.events, turn('t2', '第二轮事实：不要动 API'))
    publish(h.events, turn('t3', '第三轮事实：先跑单测'))
    release()
    await vi.waitFor(() => expect(h.requestsCount()).toBe(3))
    expect(h.requests[2]?.content).toContain('第三轮事实：先跑单测')
    h.service.stop()
  })

  it('短输入寒暄与冷却期内的连续轮次会被节流跳过', async () => {
    let clock = 1_000
    const { events, requestsCount, service } = setup({
      now: () => clock,
      cooldownMs: 60_000,
      minTurnsBetweenExtracts: 3,
      minUserTextLength: 10,
    })
    // 短确认消息直接跳过
    publish(events, [opened(), runCreated(), ...turn('t0', '好的')])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(requestsCount()).toBe(0)

    // 首次有效轮次正常提取
    publish(events, turn('t1', '这个项目统一用 pnpm 管理依赖'))
    await vi.waitFor(() => expect(requestsCount()).toBe(1))

    // 冷却期内第 1、2 轮被跳过，第 3 轮恢复提取
    clock += 10_000
    publish(events, turn('t2', '第二轮普通问答内容足够长'))
    publish(events, turn('t3', '第三轮普通问答内容足够长'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(requestsCount()).toBe(1)

    publish(events, turn('t4', '第四轮内容达到间隔轮次阈值'))
    await vi.waitFor(() => expect(requestsCount()).toBe(2))

    // 超过冷却时间后直接恢复
    clock += 60_000
    publish(events, turn('t5', '第五轮超过冷却时间直接提取'))
    await vi.waitFor(() => expect(requestsCount()).toBe(3))
    service.stop()
  })

  it('仅允许 session 范围时跳过自动提取（不提取本会话碎片）', async () => {
    const { events, requestsCount, service } = setup({ scopes: ['session'] })
    publish(events, [opened(), runCreated(), ...turn('t1', '当前只改这个文件即可')])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(requestsCount()).toBe(0)
    service.stop()
  })
})

describe('memoryExtractTurnInput（M10-02）', () => {
  it('取最近一个根轮次并保留运行信息', () => {
    const input = memoryExtractTurnInput([
      opened(),
      runCreated(),
      ...turn('t1', '第一轮', '回复一'),
      ...turn('t2', '第二轮', '回复二'),
    ] as never)
    expect(input).toMatchObject({
      runId: 'r1',
      turnId: 't2',
      userText: '第二轮',
      assistantText: '回复二',
      mode: 'interactive',
      agent,
    })
  })

  it('用户消息在 turn.started 之前、没有 turnId 时也能取到', () => {
    const events = [
      opened(),
      runCreated(),
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 2,
        type: 'message.user',
        payload: { messageId: 'u', content: [{ type: 'text', text: '用户文字' }] },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 3,
        type: 'message.assistant.completed',
        payload: {
          messageId: 'a',
          content: [{ type: 'text', text: '回复' }],
          model: sessionModel,
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 4,
        type: 'turn.completed',
        payload: { durationMs: 1 },
      },
    ]
    expect(memoryExtractTurnInput(events as never)).toMatchObject({
      userText: '用户文字',
      assistantText: '回复',
    })
  })

  it('忽略委派子运行、未完成回复与缺失用户文字', () => {
    const child = (event: UnsequencedEvent): UnsequencedEvent => ({
      ...event,
      parentRunId: 'r1',
      runId: 'child',
    })
    const childEvents = [
      opened(),
      runCreated(),
      child(runCreated()),
      child({
        v: 1,
        sessionId: 's1',
        runId: 'child',
        turnId: 'ct',
        ts: 2,
        type: 'message.user',
        payload: { messageId: 'cu', content: [{ type: 'text', text: '子任务' }] },
      }),
      child({
        v: 1,
        sessionId: 's1',
        runId: 'child',
        turnId: 'ct',
        ts: 3,
        type: 'turn.completed',
        payload: { durationMs: 1 },
      }),
      ...turn('t1'),
    ]
    expect(memoryExtractTurnInput(childEvents as never)?.turnId).toBe('t1')

    const incomplete = [
      opened(),
      runCreated(),
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 2,
        type: 'message.user',
        payload: { messageId: 'u', content: [{ type: 'text', text: '用户文字' }] },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 3,
        type: 'message.assistant.completed',
        payload: {
          messageId: 'a',
          content: [{ type: 'text', text: '半截' }],
          model: sessionModel,
          incomplete: true,
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 4,
        type: 'turn.completed',
        payload: { durationMs: 1 },
      },
    ]
    expect(memoryExtractTurnInput(incomplete as never)).toMatchObject({
      userText: '用户文字',
      assistantText: '',
    })

    expect(
      memoryExtractTurnInput([
        opened(),
        runCreated(),
        ...turn('t1', '').filter((event) => event.type !== 'message.user'),
      ] as never),
    ).toBeUndefined()
    // 没有 run.created 时不知道是哪个运行，不提取。
    expect(
      memoryExtractTurnInput(
        [opened(), ...turn('t1')].filter((event) => event.type !== 'run.created') as never,
      ),
    ).toBeUndefined()
    // 没有 turnId 的完成事件无法与用户消息配对。
    expect(
      memoryExtractTurnInput([
        opened(),
        runCreated(),
        {
          v: 1,
          sessionId: 's1',
          runId: 'r1',
          ts: 2,
          type: 'message.user',
          payload: { messageId: 'u', content: [{ type: 'text', text: '用户文字' }] },
        },
        {
          v: 1,
          sessionId: 's1',
          runId: 'r1',
          ts: 3,
          type: 'message.assistant.completed',
          payload: {
            messageId: 'a',
            content: [{ type: 'text', text: '回复' }],
            model: sessionModel,
          },
        },
        {
          v: 1,
          sessionId: 's1',
          runId: 'r1',
          ts: 4,
          type: 'turn.completed',
          payload: { durationMs: 1 },
        },
      ] as never),
    ).toBeUndefined()
    expect(memoryExtractTurnInput([])).toBeUndefined()
  })

  it('跳过非文本内容块', () => {
    const events = [
      opened(),
      runCreated(),
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 2,
        type: 'message.user',
        payload: {
          messageId: 'u',
          content: [
            { type: 'text', text: '文字' },
            { type: 'image', mediaType: 'image/png', data: 'abc' },
          ],
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 3,
        type: 'message.assistant.completed',
        payload: {
          messageId: 'a',
          content: [{ type: 'text', text: '回复' }],
          model: sessionModel,
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        turnId: 't1',
        ts: 4,
        type: 'turn.completed',
        payload: { durationMs: 1 },
      },
    ]
    expect(memoryExtractTurnInput(events as never)).toMatchObject({
      userText: '文字',
      assistantText: '回复',
    })
  })
})
