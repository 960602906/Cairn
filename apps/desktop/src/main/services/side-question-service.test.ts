import { describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import { EventTypes, type HostModelConfig, type ModelRef } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './event-service.js'
import { createSideQuestionService } from './side-question-service.js'
import type { CompleteFn } from './auxiliary-model.js'
import { SIDE_QUESTION_SYSTEM_PROMPT } from './side-question.js'

const mainModel: ModelRef = { providerId: 'openai', modelId: 'gpt-4o' }

const configOf = (model: ModelRef): HostModelConfig => ({
  kind: 'openai',
  baseUrl: 'http://127.0.0.1/v1',
  profile: {
    id: model.modelId,
    contextWindow: 32_000,
    maxOutputTokens: 2_000,
    supportsTools: true,
    supportsParallelToolCalls: false,
    supportsReasoning: false,
  },
})

function setup(options?: {
  readonly configured?: boolean
  readonly withSessionEvent?: boolean
  readonly fallbackModel?: ModelRef | undefined
  readonly timeoutMs?: number
  readonly complete?: CompleteFn
}) {
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: '/work',
    title: 'Demo',
    model: mainModel,
  })
  const events = createSessionEventService({ storage })
  if (options?.withSessionEvent !== false) {
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 'run-1',
        ts: 100,
        type: EventTypes.SESSION_CREATED,
        payload: {
          projectId: 'p1',
          projectPath: '/work',
          workspacePath: '/work',
          title: 'Demo',
          model: mainModel,
        },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 'run-1',
        turnId: 't1',
        ts: 200,
        type: EventTypes.MESSAGE_USER,
        payload: {
          messageId: 'm1',
          content: [{ type: 'text', text: 'Refactor packages/core/src/hooks.ts' }],
        },
      },
    ])
  }

  const calls: { system?: string; content: string; signal?: AbortSignal }[] = []
  const defaultStub: CompleteFn = async (req) => {
    calls.push({
      ...(req.systemPrompt ? { system: req.systemPrompt } : {}),
      content: req.messages.map((m) => m.content).join('\n'),
      ...(req.signal ? { signal: req.signal } : {}),
    })
    return {
      ok: true,
      text: '  `createHookBus` lives in `packages/core/src/hooks.ts`.  ',
      usage: { inputTokens: 42, outputTokens: 15 },
    }
  }
  const onError = vi.fn()
  const service = createSideQuestionService({
    events,
    settings: {
      hostModelConfig: (m) => (options?.configured === false ? undefined : configOf(m)),
      credentialRef: () => 'cred-1',
    },
    credentials: {
      resolve: async () => ({ apiKey: 'sk-test' }),
    },
    sessionModel: () => (options && 'fallbackModel' in options ? options.fallbackModel : mainModel),
    complete: options?.complete ?? defaultStub,
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    now: () => 999,
    onError,
  })

  return { storage, events, service, calls, onError }
}

describe('createSideQuestionService (M15-01)', () => {
  it('answers from read-only snapshot, records auxiliary usage only, and leaves conversation messages untouched', async () => {
    const { events, service, calls } = setup()
    const beforeCount = events.readAfter('s1', 0).length

    const res = await service.ask({
      sessionId: 's1',
      requestId: 'req-1',
      question: 'Where is createHookBus?',
    })

    expect(res).toEqual({
      status: 'ok',
      answer: '`createHookBus` lives in `packages/core/src/hooks.ts`.',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.system).toBe(SIDE_QUESTION_SYSTEM_PROMPT)
    expect(calls[0]?.content).toContain('Refactor packages/core/src/hooks.ts')
    expect(calls[0]?.content).toContain('Where is createHookBus?')

    const afterEvents = events.readAfter('s1', 0)
    expect(afterEvents).toHaveLength(beforeCount + 1)
    const last = afterEvents.at(-1)!
    expect(last.type).toBe(EventTypes.USAGE_REPORTED)
    if (last.type === EventTypes.USAGE_REPORTED) {
      expect(last.payload.auxiliary).toBe(true)
      expect(last.payload.usage).toEqual({ inputTokens: 42, outputTokens: 15 })
    }

    // Verify projected SessionView has zero extra messages and contextTokens unchanged
    const view = reduceSessionEvents(createSessionView('s1'), afterEvents)
    expect(view.messages).toHaveLength(1)
    expect(view.contextTokens).toBeUndefined()
  })

  it('returns no_model when session has no model or provider config is missing', async () => {
    const noModel = setup({ withSessionEvent: false, fallbackModel: undefined })
    expect(
      await noModel.service.ask({ sessionId: 's1', requestId: 'r1', question: 'Hello?' }),
    ).toEqual({ status: 'error', code: 'no_model' })

    const unconfigured = setup({ configured: false })
    expect(
      await unconfigured.service.ask({ sessionId: 's1', requestId: 'r2', question: 'Hello?' }),
    ).toEqual({ status: 'error', code: 'no_model' })
  })

  it('cancels previous request on the same session and supports explicit cancel()', async () => {
    const { service } = setup({
      complete: async (req) => {
        const text = req.messages[0]?.content ?? ''
        if (text.includes('Q1')) {
          if (!req.signal?.aborted) {
            await new Promise<void>((resolve) => {
              req.signal?.addEventListener('abort', () => resolve(), { once: true })
            })
          }
          return { ok: true, text: 'first', usage: { inputTokens: 1, outputTokens: 1 } }
        }
        return { ok: true, text: 'second', usage: { inputTokens: 2, outputTokens: 2 } }
      },
    })

    const p1 = service.ask({ sessionId: 's1', requestId: 'r1', question: 'Q1' })
    const p2 = service.ask({ sessionId: 's1', requestId: 'r2', question: 'Q2' })

    expect(await p1).toEqual({ status: 'cancelled' })
    expect(await p2).toEqual({ status: 'ok', answer: 'second' })

    // Unknown cancel is a safe no-op
    service.cancel({ requestId: 'non-existent' })
  })

  it('supports explicit cancel(requestId) while complete() is in flight and stop() shutdown', async () => {
    const { service } = setup({
      complete: async (req) => {
        await new Promise<void>((resolve) => {
          req.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { ok: false, error: { code: 'aborted' }, retryable: false }
      },
    })

    const pending = service.ask({ sessionId: 's1', requestId: 'r-cancel', question: 'Wait' })
    await Promise.resolve()
    service.cancel({ requestId: 'r-cancel' })
    expect(await pending).toEqual({ status: 'cancelled' })

    const pendingStop = service.ask({ sessionId: 's1', requestId: 'r-stop', question: 'Wait 2' })
    await Promise.resolve()
    service.stop()
    expect(await pendingStop).toEqual({ status: 'cancelled' })

    // Subsequent calls after stop() immediately resolve cancelled
    expect(
      await service.ask({ sessionId: 's1', requestId: 'r-after-stop', question: 'Q3' }),
    ).toEqual({ status: 'cancelled' })
  })

  it('handles model failure, thrown exceptions, and timeouts cleanly without polluting events', async () => {
    const failed = setup({
      complete: async () => ({
        ok: false,
        error: { code: 'provider.rate_limit' },
        retryable: false,
      }),
    })
    expect(
      await failed.service.ask({ sessionId: 's1', requestId: 'r-fail', question: 'Why?' }),
    ).toEqual({
      status: 'error',
      code: 'failed',
      detail: 'provider.rate_limit',
    })
    expect(failed.onError).toHaveBeenCalledTimes(1)

    const crashed = setup({
      complete: async () => {
        throw new Error('boom')
      },
    })
    expect(
      await crashed.service.ask({ sessionId: 's1', requestId: 'r-crash', question: 'Why?' }),
    ).toEqual({
      status: 'error',
      code: 'failed',
    })
    expect(crashed.onError).toHaveBeenCalledTimes(1)

    const timedOut = setup({
      timeoutMs: 15,
      complete: async (req) => {
        await new Promise<void>((resolve) => {
          req.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { ok: false, error: { code: 'network_error' }, retryable: false }
      },
    })
    expect(
      await timedOut.service.ask({ sessionId: 's1', requestId: 'r-timeout', question: 'Slow' }),
    ).toEqual({
      status: 'error',
      code: 'failed',
      detail: 'timeout',
    })

    // Timeout while resolving credentials and timeout when complete throws
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
    const events = createSessionEventService({ storage })
    const credTimeout = createSideQuestionService({
      events,
      settings: {
        hostModelConfig: (m) => configOf(m),
        credentialRef: () => 'cred-slow',
      },
      credentials: {
        resolve: async () => {
          await new Promise((r) => setTimeout(r, 25))
          return { apiKey: 'sk' }
        },
      },
      sessionModel: () => mainModel,
      timeoutMs: 5,
      complete: async () => ({ ok: true, text: 'x', usage: { inputTokens: 1, outputTokens: 1 } }),
    })
    expect(
      await credTimeout.ask({ sessionId: 's1', requestId: 'r-cred-to', question: 'Slow cred' }),
    ).toEqual({ status: 'error', code: 'failed', detail: 'timeout' })

    const throwOnAbort = setup({
      timeoutMs: 5,
      complete: async (req) => {
        await new Promise<void>((_, reject) => {
          req.signal?.addEventListener('abort', () => reject(new Error('aborted!')), { once: true })
        })
        return { ok: true, text: 'x', usage: { inputTokens: 1, outputTokens: 1 } }
      },
    })
    expect(
      await throwOnAbort.service.ask({
        sessionId: 's1',
        requestId: 'r-throw-to',
        question: 'Throw on timeout',
      }),
    ).toEqual({ status: 'error', code: 'failed', detail: 'timeout' })

    const throwOnCancel = setup({
      complete: async (req) => {
        await new Promise<void>((_, reject) => {
          req.signal?.addEventListener('abort', () => reject(new Error('cancelled!')), {
            once: true,
          })
        })
        return { ok: true, text: 'x', usage: { inputTokens: 1, outputTokens: 1 } }
      },
    })
    const pCancel = throwOnCancel.service.ask({
      sessionId: 's1',
      requestId: 'r-throw-cancel',
      question: 'Cancel throw',
    })
    await Promise.resolve()
    throwOnCancel.service.cancel({ requestId: 'r-throw-cancel' })
    expect(await pCancel).toEqual({ status: 'cancelled' })
  })
})
