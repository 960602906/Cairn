import type { RunLimits } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  activeMs,
  endTurn,
  exceededLimit,
  countToolResult,
  onRuntimeEvent,
  savePartial,
  shouldRetry,
  shouldRetryOverflow,
  type RunEngineRuntimeContext,
} from './run-engine-runtime-events.js'
import { REPETITION_LOOP_CODE } from './repetition-loop.js'
import {
  CONTEXT_OVERFLOW_CODE,
  type RunEngineOptions,
  type TurnContext,
} from './run-engine-support.js'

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
    session: () => ({ retry: async () => {} }) as never,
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
    repetitionLoop: false,
    wake: undefined,
    completedOk: false,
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

  it('shouldRetry refuses when the session cannot retry', () => {
    expect(
      shouldRetry(ctx({ session: () => undefined }), turn(), {
        type: 'loop.ended',
        outcome: 'failed',
        retryable: true,
        error: { code: 'network.timeout' },
      }),
    ).toBe(false)
    expect(
      shouldRetry(ctx(), turn({ retries: 99 }), {
        type: 'loop.ended',
        outcome: 'failed',
        retryable: true,
        error: { code: 'network.timeout' },
      }),
    ).toBe(false)
    expect(
      shouldRetry(ctx(), turn({ abortReason: 'user' }), {
        type: 'loop.ended',
        outcome: 'failed',
        retryable: true,
        error: { code: 'network.timeout' },
      }),
    ).toBe(false)
  })

  it('exceededLimit reports consecutive tool errors and active turn duration', () => {
    const limited = ctx({
      limits: { maxStepsPerTurn: 10, maxConsecutiveToolErrors: 2, maxTurnDurationMs: 500 },
    })
    expect(exceededLimit(limited, turn({ toolErrors: 2 }))).toBe('maxConsecutiveToolErrors')
    expect(exceededLimit(limited, turn({ startedAt: 1000 }))).toBe('maxTurnDurationMs')
  })

  it('exceededLimit reports token and cost ceilings when pricing is available', () => {
    const base = ctx()
    const limited = ctx({
      limits: { maxTokensPerTurn: 10, maxCostPerTurn: 1 },
      options: {
        ...base.options,
        model: {
          ...base.options.model,
          profile: {
            ...base.options.model.profile,
            pricing: { inputPerMillion: 1, outputPerMillion: 1 },
          },
        },
      },
    })
    expect(exceededLimit(limited, turn({ tokens: 10 }))).toBe('maxTokensPerTurn')
    expect(exceededLimit(limited, turn({ cost: 2 }))).toBe('maxCostPerTurn')
    expect(exceededLimit(ctx({ limits: { maxCostPerTurn: 1 } }), turn({ cost: 2 }))).toBeUndefined()
  })

  it('shouldRetryOverflow requires a session retry hook', () => {
    expect(
      shouldRetryOverflow(ctx({ session: () => undefined }), turn(), {
        type: 'loop.ended',
        outcome: 'failed',
        error: { code: CONTEXT_OVERFLOW_CODE },
      }),
    ).toBe(false)
  })

  it('shouldRetry allows ordinary retryable failures', () => {
    expect(
      shouldRetry(ctx(), turn(), {
        type: 'loop.ended',
        outcome: 'failed',
        retryable: true,
        error: { code: 'network.timeout' },
      }),
    ).toBe(true)
  })

  it('shouldRetryOverflow triggers once for context overflow', () => {
    const t = turn({ overflowRetries: 0 })
    expect(
      shouldRetryOverflow(ctx(), t, {
        type: 'loop.ended',
        outcome: 'failed',
        error: { code: CONTEXT_OVERFLOW_CODE },
      }),
    ).toBe(true)
    expect(
      shouldRetryOverflow(ctx(), turn({ overflowRetries: 1 }), {
        type: 'loop.ended',
        outcome: 'failed',
        error: { code: CONTEXT_OVERFLOW_CODE },
      }),
    ).toBe(false)
  })

  it('countToolResult resets or increments tool error streak', () => {
    const t = turn({ toolErrors: 2 })
    countToolResult(t, 'ok')
    expect(t.toolErrors).toBe(0)
    countToolResult(t, 'error')
    expect(t.toolErrors).toBe(1)
  })

  it('shouldRetry rejects repetition-loop failures', () => {
    const t = turn()
    expect(
      shouldRetry(ctx(), t, {
        type: 'loop.ended',
        outcome: 'failed',
        retryable: true,
        error: { code: REPETITION_LOOP_CODE },
      }),
    ).toBe(false)
    t.repetitionLoop = true
    expect(
      shouldRetry(ctx(), t, {
        type: 'loop.ended',
        outcome: 'failed',
        retryable: true,
        error: { code: 'network' },
      }),
    ).toBe(false)
  })

  it('endTurn fails non-retryable when repetitionLoop is set', () => {
    const emit = vi.fn()
    const transition = vi.fn()
    const t = turn({ repetitionLoop: true })
    endTurn(ctx({ emit, transition }), t, { type: 'loop.ended', outcome: 'failed' })
    expect(emit).toHaveBeenCalledWith('turn.failed', {
      error: { code: REPETITION_LOOP_CODE },
      retryable: false,
    })
    expect(transition).toHaveBeenCalledWith('failed')
  })

  it('onRuntimeEvent marks loop.ended repetition errors and skips retry', () => {
    const emit = vi.fn()
    const t = turn({ retries: 0 })
    const c = ctx({ emit, turn: () => t })
    onRuntimeEvent(c, {
      type: 'loop.ended',
      outcome: 'failed',
      retryable: true,
      error: { code: REPETITION_LOOP_CODE },
    })
    expect(t.repetitionLoop).toBe(true)
    expect(emit).toHaveBeenCalledWith(
      'turn.failed',
      expect.objectContaining({ retryable: false, error: { code: REPETITION_LOOP_CODE } }),
    )
  })

  it('onRuntimeEvent strips loop text when tool calls are present', () => {
    const emit = vi.fn()
    const loopText = 'Run lint again.'.repeat(30)
    const t = turn({
      step: {
        stepId: 'st',
        startedAt: 1000,
        model: { providerId: 'p', modelId: 'm' },
        text: '',
        reasoning: '',
        completed: false,
      },
    })
    const toolCalls = [{ id: 'tc1', name: 'read_file', input: { path: 'a.txt' } }]
    const c = ctx({ emit, turn: () => t })
    onRuntimeEvent(c, {
      type: 'message.completed',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: loopText }],
        toolCalls,
        ts: 1,
        model: { providerId: 'p', modelId: 'm' },
      },
    })
    expect(t.repetitionLoop).toBe(false)
    expect(emit).toHaveBeenCalledWith('message.assistant.completed', {
      messageId: 'id-1',
      content: [],
      toolCalls,
      model: { providerId: 'p', modelId: 'm' },
    })
  })

  it('onRuntimeEvent drops completed assistant text that repeats without tool calls', () => {
    const emit = vi.fn()
    const loopText = 'Run lint again.'.repeat(30)
    const t = turn({
      step: {
        stepId: 'st',
        startedAt: 1000,
        model: { providerId: 'p', modelId: 'm' },
        text: '',
        reasoning: '',
        completed: false,
      },
    })
    const c = ctx({ emit, turn: () => t })
    onRuntimeEvent(c, {
      type: 'message.completed',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: loopText }],
        ts: 1,
        model: { providerId: 'p', modelId: 'm' },
      },
    })
    expect(t.repetitionLoop).toBe(true)
    expect(emit).not.toHaveBeenCalledWith('message.assistant.completed', expect.anything())
  })

  it('onRuntimeEvent emits reasoning deltas and enforces step limits', () => {
    const emit = vi.fn()
    const abortSession = vi.fn()
    const transition = vi.fn()
    const t = turn({
      steps: 2,
      step: {
        stepId: 'st',
        startedAt: 1000,
        model: { providerId: 'p', modelId: 'm' },
        text: '',
        reasoning: '',
        completed: false,
      },
    })
    const limits: RunLimits = { maxStepsPerTurn: 2 }
    const c = ctx({
      emit,
      turn: () => t,
      abortSession,
      transition,
      limits,
      options: { ...ctx().options, limits },
    })
    onRuntimeEvent(c, {
      type: 'step.started',
      model: { providerId: 'p', modelId: 'm' },
    })
    expect(t.limitHit).toBe('maxStepsPerTurn')
    expect(abortSession).toHaveBeenCalledWith('limit')

    const active = turn({
      step: {
        stepId: 'st2',
        startedAt: 1000,
        model: { providerId: 'p', modelId: 'm' },
        text: '',
        reasoning: '',
        completed: false,
      },
    })
    const c2 = ctx({ emit, turn: () => active, limits: { maxStepsPerTurn: 5 } })
    onRuntimeEvent(c2, {
      type: 'reasoning.delta',
      text: 'think',
    })
    expect(emit).toHaveBeenCalledWith('message.reasoning.delta', {
      messageId: 'id-1',
      text: 'think',
    })
  })

  it('onRuntimeEvent moves from tooling back to thinking when a step starts', () => {
    const transition = vi.fn()
    const t = turn({ steps: 0 })
    const c = ctx({
      turn: () => t,
      state: () => 'tooling',
      transition,
      limits: { maxStepsPerTurn: 5 },
    })
    onRuntimeEvent(c, { type: 'step.started', model: { providerId: 'p', modelId: 'm' } })
    expect(transition).toHaveBeenCalledWith('thinking')
  })

  it('onRuntimeEvent schedules overflow retries on context overflow', () => {
    const emit = vi.fn()
    const t = turn()
    const c = ctx({ emit, turn: () => t })
    onRuntimeEvent(c, {
      type: 'loop.ended',
      outcome: 'failed',
      error: { code: CONTEXT_OVERFLOW_CODE },
    })
    expect(t.overflowPending).toBe(true)
    expect(t.overflowRetries).toBe(1)
    expect(t.retryPending?.type).toBe('loop.ended')
    expect(emit).not.toHaveBeenCalledWith('turn.failed', expect.anything())
  })

  it('savePartial does not persist partial text that repeats', () => {
    const emit = vi.fn()
    const loopText = 'Run lint again.'.repeat(30)
    const t = turn({
      messageId: 'msg-1',
      step: {
        stepId: 'st',
        startedAt: 1000,
        model: { providerId: 'p', modelId: 'm' },
        text: loopText,
        reasoning: '',
        completed: false,
      },
    })
    savePartial(ctx({ emit }), t)
    expect(emit).not.toHaveBeenCalled()
    expect(t.step?.completed).toBe(true)
  })
})
