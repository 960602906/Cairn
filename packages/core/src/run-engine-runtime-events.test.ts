import type { RunLimits } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  activeMs,
  endTurn,
  exceededLimit,
  type RunEngineRuntimeContext,
} from './run-engine-runtime-events.js'
import { type RunEngineOptions, type TurnContext } from './run-engine-support.js'

function ctx(overrides: Partial<RunEngineRuntimeContext> = {}): RunEngineRuntimeContext {
  const limits: RunLimits = { maxStepsPerTurn: 2, maxTurnDurationMs: 1000 }
  const base: RunEngineRuntimeContext = {
    options: {
      sessionId: 's',
      runId: 'r',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      limits,
      runtime: {} as RunEngineOptions['runtime'],
      model: {
        ref: { providerId: 'p', modelId: 'm' },
        providerKind: 'openai',
        baseUrl: 'http://localhost',
        profile: {
          contextWindow: 8192,
          maxOutputTokens: 1024,
          supportsTools: true,
          supportsParallelToolCalls: true,
          supportsReasoning: true,
        },
      },
      signal: new AbortController().signal,
      emit: vi.fn(),
    },
    limits,
    state: () => 'thinking',
    turn: () => undefined,
    session: () => undefined,
    now: () => 2000,
    createId: () => 'id-1',
    emit: vi.fn(),
    transition: vi.fn(),
    abortSession: vi.fn(),
  }
  return { ...base, ...overrides }
}

function turn(partial: Partial<TurnContext> = {}): TurnContext {
  return {
    turnId: 't1',
    startedAt: 1000,
    steps: 2,
    step: undefined,
    messageId: undefined,
    abortReason: undefined,
    limitHit: undefined,
    toolErrors: 0,
    tokens: 0,
    cost: 0,
    approvalMs: 0,
    approvalSince: undefined,
    ended: false,
    retries: 0,
    overflowRetries: 0,
    overflowPending: false,
    retryPending: undefined,
    wake: undefined,
    ...partial,
  }
}

describe('run-engine-runtime-events', () => {
  it('exceededLimit detects max steps', () => {
    expect(exceededLimit(ctx(), turn({ steps: 2 }))).toBe('maxStepsPerTurn')
  })

  it('activeMs subtracts completed approval time', () => {
    const c = ctx({ now: () => 2000 })
    expect(activeMs(c, turn({ startedAt: 1000, approvalMs: 500, approvalSince: undefined }))).toBe(
      500,
    )
  })

  it('endTurn emits turn.completed on success', () => {
    const emit = vi.fn()
    const transition = vi.fn()
    const t = turn()
    endTurn(ctx({ emit, transition }), t, { type: 'loop.ended', outcome: 'completed' })
    expect(t.ended).toBe(true)
    expect(emit).toHaveBeenCalledWith(
      'turn.completed',
      expect.objectContaining({ durationMs: 1000 }),
    )
    expect(transition).toHaveBeenCalledWith('completed')
  })
})
