import { describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { HostModelConfig, ModelRef, UnsequencedEvent } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './event-service.js'
import { createPromptSuggestionService, type CompleteFn } from './prompt-suggestion-service.js'
import { PROMPT_SUGGESTION_SYSTEM_PROMPT } from './prompt-suggestion.js'

const sessionModel: ModelRef = { providerId: 'local', modelId: 'main' }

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

function setup(options?: {
  readonly configured?: (model: ModelRef) => boolean
  readonly settingOff?: boolean
  readonly timeoutMs?: number
}) {
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: '/work',
    title: '',
    model: sessionModel,
  })
  const events = createSessionEventService({ storage })
  const requests: {
    model: ModelRef
    content: string
    system?: string
    signal?: AbortSignal
  }[] = []
  let complete: CompleteFn = async (request) => {
    requests.push({
      model: request.model.ref,
      content: request.messages.map((message) => message.content).join('\n'),
      ...(request.systemPrompt ? { system: request.systemPrompt } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    })
    return { ok: true, text: '继续修复登录', usage: { inputTokens: 3, outputTokens: 2 } }
  }
  const onError = vi.fn()
  const service = createPromptSuggestionService({
    events,
    settings: {
      get: () => ({
        locale: 'zh-CN',
        providers: [],
        ...(options?.settingOff === true ? { promptSuggestions: false } : {}),
      }),
      hostModelConfig: (model) =>
        options?.configured && !options.configured(model) ? undefined : configOf(model),
      credentialRef: () => undefined,
    },
    credentials: { resolve: async () => undefined },
    complete: (request) => complete(request),
    now: () => 50,
    timeoutMs: options?.timeoutMs ?? 1_000,
    onError,
  })
  return {
    storage,
    events,
    requests,
    onError,
    service,
    setComplete(next: CompleteFn) {
      complete = next
    },
  }
}

function publish(events: ReturnType<typeof setup>['events'], batch: readonly UnsequencedEvent[]) {
  events.publish(batch)
}

function opened(model: ModelRef | null = sessionModel): UnsequencedEvent {
  return {
    v: 1,
    sessionId: 's1',
    runId: 'r1',
    ts: 1,
    type: 'session.created',
    payload: {
      projectId: 'p1',
      projectPath: '/work',
      workspacePath: '/work',
      title: '',
      ...(model ? { model } : {}),
    },
  }
}

function turn(
  id: string,
  user = '帮我修复登录',
  assistant = '已定位问题。',
  options: {
    readonly assistants?: readonly string[]
    readonly terminal?: 'completed' | 'failed' | 'aborted'
    readonly plan?: boolean
  } = {},
): UnsequencedEvent[] {
  const assistants = options.assistants ?? [assistant]
  const batch: UnsequencedEvent[] = [
    { v: 1, sessionId: 's1', runId: 'r1', ts: 2, turnId: id, type: 'turn.started', payload: {} },
    {
      v: 1,
      sessionId: 's1',
      runId: 'r1',
      ts: 3,
      turnId: id,
      type: 'message.user',
      payload: { messageId: `u-${id}`, content: [{ type: 'text', text: user }] },
    },
    ...assistants.map((text, index): UnsequencedEvent => ({
      v: 1,
      sessionId: 's1',
      runId: 'r1',
      ts: 4,
      turnId: id,
      type: 'message.assistant.completed',
      payload: {
        messageId: `a-${id}-${index}`,
        content: [{ type: 'text', text }],
        model: sessionModel,
      },
    })),
    ...(options.plan === true
      ? [
          {
            v: 1,
            sessionId: 's1',
            runId: 'r1',
            ts: 5,
            turnId: id,
            type: 'plan.proposed',
            payload: {},
          } as unknown as UnsequencedEvent,
        ]
      : []),
    options.terminal === 'failed'
      ? {
          v: 1,
          sessionId: 's1',
          runId: 'r1',
          ts: 6,
          turnId: id,
          type: 'turn.failed',
          payload: { error: { code: 'model.error' }, retryable: false },
        }
      : options.terminal === 'aborted'
        ? {
            v: 1,
            sessionId: 's1',
            runId: 'r1',
            ts: 6,
            turnId: id,
            type: 'turn.aborted',
            payload: { reason: 'user' },
          }
        : {
            v: 1,
            sessionId: 's1',
            runId: 'r1',
            ts: 6,
            turnId: id,
            type: 'turn.completed',
            payload: { durationMs: 8 },
          },
  ]
  return batch
}

const twoTurns = (): UnsequencedEvent[] => [opened(), ...turn('t1'), ...turn('t2')]

const usages = (events: ReturnType<typeof setup>['events']) =>
  events.readAfter('s1', 0).filter((event) => event.type === 'usage.reported')

describe('createPromptSuggestionService', () => {
  it('returns a normalized suggestion and records auxiliary usage only', async () => {
    const { events, requests, service, onError } = setup()
    publish(events, twoTurns())
    const before = events.readAfter('s1', 0).map((event) => event.type)
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: '继续修复登录' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      model: sessionModel,
      system: PROMPT_SUGGESTION_SYSTEM_PROMPT,
    })
    expect(requests[0]?.content).toContain('帮我修复登录')
    expect(requests[0]?.content).toContain('已定位问题。')
    const after = events.readAfter('s1', 0)
    expect(after.map((event) => event.type)).toEqual([...before, 'usage.reported'])
    expect(usages(events)).toEqual([
      expect.objectContaining({
        runId: 'r1',
        turnId: 't2',
        payload: {
          model: sessionModel,
          usage: { inputTokens: 3, outputTokens: 2 },
          auxiliary: true,
        },
      }),
    ])
    expect(onError).not.toHaveBeenCalled()
  })

  it('records auxiliary usage but returns null when the output is filtered out', async () => {
    const { events, service, setComplete } = setup()
    setComplete(async () => ({
      ok: true,
      text: '谢谢',
      usage: { inputTokens: 1, outputTokens: 1 },
    }))
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(usages(events)).toHaveLength(1)
  })

  it('keeps the context window unchanged while counting auxiliary usage', async () => {
    const { events, service } = setup()
    publish(events, [
      ...twoTurns(),
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 90,
        type: 'usage.reported',
        payload: { model: sessionModel, usage: { inputTokens: 10, outputTokens: 5 } },
      },
    ])
    const before = reduceSessionEvents(createSessionView('s1'), events.readAfter('s1', 0))
    expect(before.contextTokens).toBe(15)
    await service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' })
    const after = reduceSessionEvents(createSessionView('s1'), events.readAfter('s1', 0))
    expect(after.contextTokens).toBe(15)
    expect(after.usage.inputTokens).toBe(13)
    expect(after.usage.outputTokens).toBe(7)
  })

  it('does nothing when prompt suggestions are turned off', async () => {
    const { events, requests, service, onError } = setup({ settingOff: true })
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(requests).toHaveLength(0)
    expect(usages(events)).toEqual([])
    expect(onError).not.toHaveBeenCalled()
  })

  it('does not call the model when the requested turn is not the latest completed turn', async () => {
    const { events, requests, service } = setup()
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't1' }),
    ).resolves.toEqual({ suggestion: null })
    expect(requests).toHaveLength(0)
  })

  it('skips failed, aborted, plan and too-short conversations quietly', async () => {
    const failed = setup()
    publish(failed.events, [
      opened(),
      ...turn('t1'),
      ...turn('t2', '问题二', '回答', { terminal: 'failed' }),
    ])
    await expect(
      failed.service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(failed.requests).toHaveLength(0)
    expect(failed.onError).not.toHaveBeenCalled()

    const aborted = setup()
    publish(aborted.events, [
      opened(),
      ...turn('t1'),
      ...turn('t2', '问题二', '回答', { terminal: 'aborted' }),
    ])
    await expect(
      aborted.service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(aborted.requests).toHaveLength(0)

    const planned = setup()
    publish(planned.events, [
      opened(),
      ...turn('t1'),
      ...turn('t2', '问题二', '回答', { plan: true }),
    ])
    await expect(
      planned.service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(planned.requests).toHaveLength(0)

    const short = setup()
    publish(short.events, [opened(), ...turn('t1')])
    await expect(
      short.service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't1' }),
    ).resolves.toEqual({ suggestion: null })
    expect(short.requests).toHaveLength(0)
  })

  it('logs a failed completion and returns null without recording usage', async () => {
    const { events, onError, service, setComplete } = setup()
    setComplete(async () => ({
      ok: false,
      error: { code: 'model.rate_limited' },
      retryable: true,
    }))
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(onError).toHaveBeenCalledOnce()
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe('model.rate_limited')
    expect(usages(events)).toEqual([])
  })

  it('logs a thrown completion error and returns null quietly', async () => {
    const { events, onError, service, setComplete } = setup()
    setComplete(async () => {
      throw new Error('boom')
    })
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(onError).toHaveBeenCalledOnce()
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe('boom')
  })

  it('skips quietly when the session model has no provider config or model', async () => {
    const unconfigured = setup({ configured: () => false })
    publish(unconfigured.events, twoTurns())
    await expect(
      unconfigured.service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(unconfigured.requests).toHaveLength(0)
    expect(unconfigured.onError).not.toHaveBeenCalled()

    const noModel = setup()
    publish(noModel.events, [opened(null), ...turn('t1'), ...turn('t2')])
    await expect(
      noModel.service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(noModel.requests).toHaveLength(0)
    expect(noModel.onError).not.toHaveBeenCalled()
  })

  it('returns null when the setting is turned off while the completion runs', async () => {
    const { events } = setup()
    let off = false
    const service = createPromptSuggestionService({
      events,
      settings: {
        get: () => ({
          locale: 'zh-CN',
          providers: [],
          ...(off ? { promptSuggestions: false } : {}),
        }),
        hostModelConfig: configOf,
        credentialRef: () => undefined,
      },
      credentials: { resolve: async () => undefined },
      complete: async () => {
        off = true
        return { ok: true, text: '迟到建议', usage: { inputTokens: 1, outputTokens: 1 } }
      },
      now: () => 50,
    })
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(usages(events)).toHaveLength(1)
  })

  it('cancels an unknown request and stops without in-flight requests as no-ops', () => {
    const { events, onError, service } = setup()
    service.cancel({ requestId: 'unknown' })
    service.stop()
    expect(onError).not.toHaveBeenCalled()
    expect(usages(events)).toEqual([])
  })

  it('cancels an in-flight request and ignores a late result', async () => {
    const { events, onError, service, setComplete } = setup()
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    let signal: AbortSignal | undefined
    setComplete(
      (request) =>
        new Promise((resolve) => {
          signal = request.signal
          const finish = () =>
            resolve({
              ok: true,
              text: '迟到建议',
              usage: { inputTokens: 9, outputTokens: 9 },
            })
          if (request.signal?.aborted === true) finish()
          else request.signal?.addEventListener('abort', finish)
          started()
        }),
    )
    publish(events, twoTurns())
    const pending = service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' })
    await running
    service.cancel({ requestId: 'r1' })
    expect(signal?.aborted).toBe(true)
    await expect(pending).resolves.toEqual({ suggestion: null })
    expect(usages(events)).toEqual([])
    expect(onError).not.toHaveBeenCalled()
  })

  it('times out quietly', async () => {
    const { events, onError, service, setComplete } = setup({ timeoutMs: 10 })
    setComplete(
      (request) =>
        new Promise((resolve) => {
          request.signal?.addEventListener('abort', () =>
            resolve({ ok: false, error: { code: 'aborted' }, retryable: false }),
          )
        }),
    )
    publish(events, twoTurns())
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(usages(events)).toEqual([])
    expect(onError).not.toHaveBeenCalled()
  })

  it('replaces the previous in-flight request for the same session', async () => {
    const { events, service, setComplete } = setup()
    let firstStarted!: () => void
    const firstRunning = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let calls = 0
    setComplete((request) => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => {
          const finish = () =>
            resolve({
              ok: true,
              text: '旧建议',
              usage: { inputTokens: 1, outputTokens: 1 },
            })
          if (request.signal?.aborted === true) finish()
          else request.signal?.addEventListener('abort', finish)
          firstStarted()
        })
      }
      return Promise.resolve({
        ok: true,
        text: '新建议',
        usage: { inputTokens: 2, outputTokens: 2 },
      })
    })
    publish(events, twoTurns())
    const first = service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' })
    await firstRunning
    const second = await service.suggest({ sessionId: 's1', requestId: 'r2', turnId: 't2' })
    expect(second).toEqual({ suggestion: '新建议' })
    await expect(first).resolves.toEqual({ suggestion: null })
    expect(usages(events)).toHaveLength(1)
  })

  it('stops all requests and rejects later suggestions after stop', async () => {
    const { events, service, setComplete } = setup()
    let calls = 0
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    setComplete(
      (request) =>
        new Promise((resolve) => {
          calls += 1
          const finish = () => resolve({ ok: false, error: { code: 'aborted' }, retryable: false })
          if (request.signal?.aborted === true) finish()
          else request.signal?.addEventListener('abort', finish)
          started()
        }),
    )
    publish(events, twoTurns())
    const pending = service.suggest({ sessionId: 's1', requestId: 'r1', turnId: 't2' })
    await running
    service.stop()
    await expect(pending).resolves.toEqual({ suggestion: null })
    await expect(
      service.suggest({ sessionId: 's1', requestId: 'r2', turnId: 't2' }),
    ).resolves.toEqual({ suggestion: null })
    expect(calls).toBe(1)
  })
})
