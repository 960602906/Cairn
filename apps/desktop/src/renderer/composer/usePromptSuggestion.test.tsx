// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents, type SessionView } from '@cairn/core'
import { EventTypes, type EventEnvelope, type EventType } from '@cairn/protocol'
import type { RefObject } from 'react'
import { usePromptSuggestion, type UsePromptSuggestionOptions } from './usePromptSuggestion.js'
import { resetPromptSuggestionCache } from './prompt-suggestion-cache.js'

const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = {
  maxStepsPerTurn: 50,
  maxTurnDurationMs: 1_800_000,
  maxConsecutiveToolErrors: 5,
}

const content = (value: string) => [{ type: 'text' as const, text: value }]

interface ViewOptions {
  readonly turns?: number
  readonly assistants?: number
  readonly lastStatus?: 'completed' | 'failed' | 'aborted' | 'running'
  readonly plan?: boolean
}

function buildView(sessionId: string, options: ViewOptions = {}): SessionView {
  const events: EventEnvelope[] = []
  let seq = 0
  const add = (type: EventType, payload: object, turnId?: string) => {
    seq += 1
    events.push({
      v: 1,
      sessionId,
      runId: 'r1',
      ...(turnId === undefined ? {} : { turnId }),
      ts: seq,
      seq,
      type,
      payload,
    } as EventEnvelope)
  }
  add(EventTypes.SESSION_CREATED, {
    projectId: 'p1',
    projectPath: '/w',
    workspacePath: '/w',
    title: 'x',
    model,
  })
  add(EventTypes.RUN_CREATED, {
    agent: { id: 'a', version: 1 },
    model,
    mode: 'interactive',
    limits,
  })
  const turns = options.turns ?? 2
  for (let index = 0; index < turns; index += 1) {
    const turnId = `t${index + 1}`
    add(EventTypes.MESSAGE_USER, {
      messageId: `u${index}`,
      content: content(`问题${index + 1}`),
    })
    add(EventTypes.TURN_STARTED, {}, turnId)
    for (let step = 0; step < (options.assistants ?? 1); step += 1) {
      add(
        EventTypes.MESSAGE_ASSISTANT_COMPLETED,
        {
          messageId: `a${index}-${step}`,
          content: content(`回答${index + 1}-${step + 1}`),
          model,
        },
        turnId,
      )
    }
    if (index === turns - 1 && options.plan === true) {
      add(
        EventTypes.PLAN_PROPOSED,
        {
          planId: 'plan-1',
          content: {
            goal: '目标',
            files: [],
            steps: [{ id: 'step-1', title: '步骤' }],
            risks: '',
            verification: '',
            markdown: '',
          },
        },
        turnId,
      )
    }
    if (index === turns - 1) {
      const status = options.lastStatus ?? 'completed'
      if (status === 'completed') add(EventTypes.TURN_COMPLETED, { durationMs: 5 }, turnId)
      else if (status === 'failed') {
        add(EventTypes.TURN_FAILED, { error: { code: 'model.error' }, retryable: false }, turnId)
      } else if (status === 'aborted') {
        add(EventTypes.TURN_ABORTED, { reason: 'user' }, turnId)
      }
    } else {
      add(EventTypes.TURN_COMPLETED, { durationMs: 5 }, turnId)
    }
  }
  return reduceSessionEvents(createSessionView(sessionId), events)
}

function installBridge(
  handler: (params: { sessionId: string; requestId: string; turnId: string }) => unknown,
) {
  const request = vi.fn(async (method: string, params: unknown, _options?: unknown) => {
    try {
      if (method === 'session.suggestPrompt') {
        return {
          ok: true,
          result: await handler(params as { sessionId: string; requestId: string; turnId: string }),
        }
      }
      return { ok: true, result: {} }
    } catch (error) {
      return { ok: false, error: { code: error instanceof Error ? error.message : 'rpc.internal' } }
    }
  })
  vi.stubGlobal('cairn', {
    ready: async () => ({ ok: true, result: undefined }),
    request,
    on: () => () => undefined,
  })
  return request
}

const suggestCalls = (request: ReturnType<typeof installBridge>) =>
  request.mock.calls.filter(([method]) => method === 'session.suggestPrompt')

function props(overrides: Partial<UsePromptSuggestionOptions> = {}): UsePromptSuggestionOptions {
  return {
    sessionId: 's1',
    view: buildView('s1'),
    enabled: true,
    blocked: false,
    setText: vi.fn(),
    textarea: { current: null } as RefObject<HTMLTextAreaElement | null>,
    ...overrides,
  }
}

function renderSuggestion(overrides: Partial<UsePromptSuggestionOptions> = {}) {
  const setText = vi.fn()
  const initialProps = props({ setText, ...overrides })
  return {
    ...renderHook((current: UsePromptSuggestionOptions) => usePromptSuggestion(current), {
      initialProps,
    }),
    setText,
    initialProps,
  }
}

describe('usePromptSuggestion', () => {
  beforeEach(() => {
    resetPromptSuggestionCache()
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    resetPromptSuggestionCache()
  })

  it('requests after a completed turn and shows the suggestion', async () => {
    const request = installBridge(async () => ({ suggestion: '继续修复登录' }))
    const { result } = renderSuggestion()
    await waitFor(() => expect(result.current.suggestion).toBe('继续修复登录'))
    expect(suggestCalls(request)).toHaveLength(1)
    expect(suggestCalls(request)[0]?.[1]).toMatchObject({ sessionId: 's1', turnId: 't2' })
    expect(suggestCalls(request)[0]?.[2]).toEqual({ timeoutMs: 12_000 })
  })

  it('accepts into the input and clears the suggestion', async () => {
    installBridge(async () => ({ suggestion: '继续修复登录' }))
    const { result, setText } = renderSuggestion()
    await waitFor(() => expect(result.current.suggestion).toBe('继续修复登录'))
    act(() => result.current.accept())
    expect(setText).toHaveBeenCalledWith('继续修复登录')
    expect(result.current.suggestion).toBeNull()
  })

  it('dismiss cancels an in-flight request and ignores a late result', async () => {
    let resolveSuggestion!: (value: { suggestion: string }) => void
    const request = installBridge(
      () =>
        new Promise<{ suggestion: string }>((resolve) => {
          resolveSuggestion = resolve
        }),
    )
    const { result } = renderSuggestion()
    await waitFor(() => expect(suggestCalls(request)).toHaveLength(1))
    const requestId = (suggestCalls(request)[0]?.[1] as { requestId: string }).requestId
    act(() => result.current.dismiss())
    expect(request).toHaveBeenCalledWith('session.suggestPrompt.cancel', { requestId }, undefined)
    await act(async () => {
      resolveSuggestion({ suggestion: '迟到建议' })
      await Promise.resolve()
    })
    expect(result.current.suggestion).toBeNull()
  })

  it('does not request when the session view is not loaded', async () => {
    const request = installBridge(async () => ({ suggestion: '不应出现' }))
    const { result } = renderSuggestion({ view: undefined })
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(0)
    expect(result.current.suggestion).toBeNull()
  })

  it('does nothing when no main API bridge is available', async () => {
    vi.stubGlobal('cairn', undefined)
    const { result } = renderSuggestion()
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.suggestion).toBeNull()
  })

  it('shows nothing when the bridge returns no suggestion', async () => {
    const request = installBridge(async () => ({ suggestion: null }))
    const { result } = renderSuggestion()
    await waitFor(() => expect(suggestCalls(request)).toHaveLength(1))
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.suggestion).toBeNull()
  })

  it('ignores accept when no suggestion is shown', () => {
    installBridge(async () => ({ suggestion: null }))
    const { result, setText } = renderSuggestion()
    act(() => result.current.accept())
    expect(setText).not.toHaveBeenCalled()
  })

  it('keeps suggestions per session and does not leak across sessions', async () => {
    const request = installBridge(async (params) => ({
      suggestion: params.sessionId === 's1' ? '继续修复登录' : '会话二建议',
    }))
    const first = renderSuggestion()
    await waitFor(() => expect(first.result.current.suggestion).toBe('继续修复登录'))
    first.unmount()

    const second = renderSuggestion({ sessionId: 's2', view: buildView('s2') })
    expect(second.result.current.suggestion).toBeNull()
    await waitFor(() => expect(second.result.current.suggestion).toBe('会话二建议'))
    second.unmount()

    const back = renderSuggestion()
    expect(back.result.current.suggestion).toBe('继续修复登录')
    expect(
      suggestCalls(request).filter(
        ([, params]) => (params as { sessionId: string }).sessionId === 's1',
      ),
    ).toHaveLength(1)
    expect(
      suggestCalls(request).filter(
        ([, params]) => (params as { sessionId: string }).sessionId === 's2',
      ),
    ).toHaveLength(1)
  })

  it('does not show a cached suggestion on a newer completed turn after remount', async () => {
    const request = installBridge(async () => ({ suggestion: '继续修复登录' }))
    const first = renderSuggestion()
    await waitFor(() => expect(first.result.current.suggestion).toBe('继续修复登录'))
    first.unmount()

    const back = renderSuggestion({ view: buildView('s1', { turns: 3 }) })
    expect(back.result.current.suggestion).toBeNull()
    await waitFor(() =>
      expect(suggestCalls(request).some(([, p]) => (p as { turnId: string }).turnId === 't3')).toBe(
        true,
      ),
    )
  })

  it('ignores a result after unmount and retries the cancelled request on return', async () => {
    let calls = 0
    let resolveFirst!: (value: { suggestion: string }) => void
    const request = installBridge(() => {
      calls += 1
      if (calls === 1) {
        return new Promise<{ suggestion: string }>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve({ suggestion: '第二次建议' })
    })
    const first = renderSuggestion()
    await waitFor(() => expect(suggestCalls(request)).toHaveLength(1))
    first.unmount()
    expect(request).toHaveBeenCalledWith(
      'session.suggestPrompt.cancel',
      { requestId: expect.any(String) },
      undefined,
    )
    await act(async () => {
      resolveFirst({ suggestion: '迟到建议' })
      await Promise.resolve()
    })

    const back = renderSuggestion()
    await waitFor(() => expect(back.result.current.suggestion).toBe('第二次建议'))
    expect(suggestCalls(request)).toHaveLength(2)
  })

  it('does not retry a failed request after remount and shows nothing', async () => {
    const request = installBridge(async () => {
      throw new Error('model.failed')
    })
    const first = renderSuggestion()
    await waitFor(() => expect(suggestCalls(request)).toHaveLength(1))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'session.suggestPrompt.cancel',
        { requestId: expect.any(String) },
        undefined,
      ),
    )
    expect(first.result.current.suggestion).toBeNull()
    first.unmount()

    const back = renderSuggestion()
    await act(async () => {
      await Promise.resolve()
    })
    expect(back.result.current.suggestion).toBeNull()
    expect(suggestCalls(request)).toHaveLength(1)
  })

  it('does not request when disabled, blocked, or ineligible', async () => {
    const cases: readonly [string, Partial<UsePromptSuggestionOptions>][] = [
      ['disabled', { enabled: false }],
      ['blocked', { blocked: true }],
      ['one turn', { view: buildView('s-short-1', { turns: 1 }) }],
      ['no assistant replies', { view: buildView('s-short-2', { assistants: 0 }) }],
      ['failed turn', { view: buildView('s-failed', { lastStatus: 'failed' }) }],
      ['aborted turn', { view: buildView('s-aborted', { lastStatus: 'aborted' }) }],
      ['running turn', { view: buildView('s-running', { lastStatus: 'running' }) }],
      ['plan turn', { view: buildView('s-plan', { plan: true }) }],
    ]
    for (const [name, overrides] of cases) {
      const sessionId = `s-${name.replaceAll(' ', '-')}`
      const view = overrides.view ?? buildView(sessionId)
      const request = installBridge(async () => ({ suggestion: '不应出现' }))
      const { result, unmount } = renderSuggestion({ sessionId, view, ...overrides })
      await act(async () => {
        await Promise.resolve()
      })
      expect(suggestCalls(request), name).toHaveLength(0)
      expect(result.current.suggestion, name).toBeNull()
      unmount()
      vi.unstubAllGlobals()
      resetPromptSuggestionCache()
    }
  })

  it('hides a suggestion when blocked and does not retry the old turn after unblocking', async () => {
    const request = installBridge(async () => ({ suggestion: '继续修复登录' }))
    const view = buildView('s1')
    const initialProps = props({ view })
    const { result, rerender } = renderHook(
      (current: UsePromptSuggestionOptions) => usePromptSuggestion(current),
      { initialProps },
    )
    await waitFor(() => expect(result.current.suggestion).toBe('继续修复登录'))
    rerender({ ...initialProps, blocked: true })
    expect(result.current.suggestion).toBeNull()
    rerender({ ...initialProps, blocked: false })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.suggestion).toBeNull()
    expect(suggestCalls(request)).toHaveLength(1)
  })

  it('dismisses a shown suggestion when disabled and does not re-show it when re-enabled', async () => {
    const request = installBridge(async () => ({ suggestion: '继续修复登录' }))
    const view = buildView('s1')
    const initialProps = props({ view })
    const { result, rerender } = renderHook(
      (current: UsePromptSuggestionOptions) => usePromptSuggestion(current),
      { initialProps },
    )
    await waitFor(() => expect(result.current.suggestion).toBe('继续修复登录'))
    rerender({ ...initialProps, enabled: false })
    expect(result.current.suggestion).toBeNull()
    rerender({ ...initialProps, enabled: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.suggestion).toBeNull()
    expect(suggestCalls(request)).toHaveLength(1)
  })

  it('requests once per completed turn and again for a newer turn', async () => {
    const request = installBridge(async (params) => ({
      suggestion: params.turnId === 't3' ? '建议三' : '建议二',
    }))
    const initialProps = props({ view: buildView('s1', { turns: 2 }) })
    const { result, rerender } = renderHook(
      (current: UsePromptSuggestionOptions) => usePromptSuggestion(current),
      { initialProps },
    )
    await waitFor(() => expect(result.current.suggestion).toBe('建议二'))

    rerender({ ...initialProps, view: buildView('s1', { turns: 2 }) })
    await act(async () => {
      await Promise.resolve()
    })
    expect(suggestCalls(request)).toHaveLength(1)

    rerender({ ...initialProps, view: buildView('s1', { turns: 3 }) })
    await waitFor(() => expect(result.current.suggestion).toBe('建议三'))
    expect(suggestCalls(request)).toHaveLength(2)
    expect((suggestCalls(request)[1]?.[1] as { turnId: string }).turnId).toBe('t3')
  })
})
