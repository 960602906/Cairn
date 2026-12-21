import { describe, expect, it, vi } from 'vitest'
import { EventTypes, type UnsequencedEvent } from '@cairn/protocol'
import { FakeRuntime } from './fake-runtime.js'
import { RunEngine } from './run-engine.js'
import { createRunSupervisor } from './run-supervisor.js'
import type { ResolvedModel } from './runtime.js'

const model: ResolvedModel = {
  ref: { providerId: 'fake', modelId: 'm1' },
  providerKind: 'openai',
  baseUrl: 'http://localhost:0',
  profile: {
    contextWindow: 100_000,
    maxOutputTokens: 4_000,
    supportsTools: true,
    supportsParallelToolCalls: true,
    supportsReasoning: false,
  },
}

const limits = {
  maxStepsPerTurn: 10,
  maxTurnDurationMs: 60_000,
  maxConsecutiveToolErrors: 5,
}

describe('RunEngine stop hook loop (M14 H-04)', () => {
  it('continues the turn when beforeStop blocks, then finishes once allowed', async () => {
    const events: UnsequencedEvent[] = []
    const runtime = new FakeRuntime({
      turns: [
        { steps: [{ kind: 'reply', text: 'first draft' }] },
        { steps: [{ kind: 'reply', text: 'fixed after stop hook' }] },
      ],
    })
    let calls = 0
    const beforeStop = vi.fn(async () => {
      calls += 1
      return calls === 1
        ? { action: 'block' as const, reason: 'please run tests', maxBlocksPerTurn: 2 }
        : { action: 'allow' as const, maxBlocksPerTurn: 2 }
    })

    const engine = await RunEngine.create({
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      limits,
      runtime,
      model,
      beforeStop,
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    })

    await engine.prompt({ messageId: 'm1', content: [{ type: 'text', text: 'do work' }] })

    expect(beforeStop).toHaveBeenCalledTimes(2)
    const assistantTexts = events
      .filter((e) => e.type === EventTypes.MESSAGE_ASSISTANT_COMPLETED)
      .map((e) => e.payload.content.map((p) => (p.type === 'text' ? p.text : '')).join(''))
    expect(assistantTexts).toEqual(['first draft', 'fixed after stop hook'])
    expect(events.some((e) => e.type === EventTypes.TURN_COMPLETED)).toBe(true)
  })

  it('enforces maxBlocksPerTurn cap and emits hook.finished with limitReached', async () => {
    const events: UnsequencedEvent[] = []
    const runtime = new FakeRuntime({
      turns: [
        { steps: [{ kind: 'reply', text: 'draft 1' }] },
        { steps: [{ kind: 'reply', text: 'draft 2' }] },
        { steps: [{ kind: 'reply', text: 'draft 3' }] },
      ],
    })
    const beforeStop = vi.fn(async () => ({
      action: 'block' as const,
      maxBlocksPerTurn: 2,
    }))

    const engine = await RunEngine.create({
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      limits,
      runtime,
      model,
      beforeStop,
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    })

    await engine.prompt({ messageId: 'm1', content: [{ type: 'text', text: 'do work' }] })

    expect(beforeStop).toHaveBeenCalledTimes(3)
    const limitEvent = events.find(
      (e) => e.type === EventTypes.HOOK_FINISHED && e.payload.limitReached === true,
    )
    expect(limitEvent).toBeDefined()
    expect(events.some((e) => e.type === EventTypes.TURN_COMPLETED)).toBe(true)
  })

  it('falls back to completing turn when beforeStop throws and reports to onHookError', async () => {
    const events: UnsequencedEvent[] = []
    const onHookError = vi.fn()
    const runtime = new FakeRuntime({ turns: [{ steps: [{ kind: 'reply', text: 'done' }] }] })
    const engine = await RunEngine.create({
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      limits,
      runtime,
      model,
      beforeStop: async () => {
        throw new Error('stop boom')
      },
      onHookError,
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    })

    await engine.prompt({ messageId: 'm1', content: [{ type: 'text', text: 'hi' }] })
    expect(onHookError).toHaveBeenCalledOnce()
    expect(events.some((e) => e.type === EventTypes.TURN_COMPLETED)).toBe(true)
  })

  it('aborts cleanly if user aborts while stop hook is running', async () => {
    const events: UnsequencedEvent[] = []
    const controller = new AbortController()
    const runtime = new FakeRuntime({
      turns: [
        { steps: [{ kind: 'reply', text: 'draft 1' }] },
        { steps: [{ kind: 'reply', text: 'draft 2' }] },
      ],
    })
    const engineRef: { current?: RunEngine } = {}
    const engine = await RunEngine.create({
      sessionId: 's1',
      runId: 'r1',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      limits,
      runtime,
      model,
      beforeStop: async () => {
        engineRef.current?.abort('user')
        return { action: 'block', reason: 'should not continue', maxBlocksPerTurn: 2 }
      },
      signal: controller.signal,
      emit: (ev) => events.push(ev),
    })
    engineRef.current = engine

    await engine.prompt({ messageId: 'm1', content: [{ type: 'text', text: 'hi' }] })
    expect(
      events.some(
        (e) => e.type === EventTypes.TURN_ABORTED || e.type === EventTypes.TURN_COMPLETED,
      ),
    ).toBe(true)
  })

  it('forwards beforeStop through createRunSupervisor options and per-run context', async () => {
    const rootBeforeStop = vi.fn(async () => ({ action: 'allow' as const, maxBlocksPerTurn: 2 }))
    const childBeforeStop = vi.fn(async () => ({ action: 'allow' as const, maxBlocksPerTurn: 2 }))
    const runtime = new FakeRuntime({
      turns: [
        { steps: [{ kind: 'reply', text: 'root ok' }] },
        { steps: [{ kind: 'reply', text: 'child ok' }] },
      ],
    })
    const sup = createRunSupervisor({
      runtime,
      model,
      limits,
      beforeStop: rootBeforeStop,
      createRunContext: async (init) => (init.parentRunId ? { beforeStop: childBeforeStop } : {}),
      signal: new AbortController().signal,
    })
    const workspace = { kind: 'shared' as const, path: '/w' }
    const root = await sup.createRun({
      sessionId: 's1',
      runId: 'r-root',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      workspace,
    })
    await root.send({ messageId: 'm1', content: [{ type: 'text', text: 'go' }] })
    expect(rootBeforeStop).toHaveBeenCalledOnce()

    const child = await sup.createRun({
      sessionId: 's1',
      runId: 'r-child',
      parentRunId: 'r-root',
      agent: { id: 'builtin.coder', version: 1 },
      mode: 'interactive',
      workspace,
    })
    await child.send({ messageId: 'm2', content: [{ type: 'text', text: 'sub' }] })
    expect(childBeforeStop).toHaveBeenCalledOnce()
  })
})
