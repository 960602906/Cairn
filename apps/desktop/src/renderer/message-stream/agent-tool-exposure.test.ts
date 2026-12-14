import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it } from 'vitest'
import { agentExposesModelTools, agentExposesModelToolsForRun } from './agent-tool-exposure.js'

const ev = (seq: number, type: string, payload: object): EventEnvelope =>
  ({
    v: 1,
    sessionId: 's1',
    runId: 'r1',
    turnId: 't1',
    ts: seq,
    seq,
    type,
    payload,
  }) as EventEnvelope

describe('agent-tool-exposure', () => {
  it('defaults to tools exposed when the run is missing or has no agent ref', () => {
    expect(agentExposesModelToolsForRun(undefined)).toBe(true)
    const session = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'builtin.coder', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt-test' },
        mode: 'interactive',
        limits: { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 },
      }),
    ])
    const withoutAgent = {
      ...session,
      runs: { ...session.runs, r1: { ...session.runs.r1!, agent: undefined } },
    } as unknown as typeof session
    expect(agentExposesModelTools(withoutAgent, 'r1')).toBe(true)
    expect(agentExposesModelToolsForRun(withoutAgent.runs.r1)).toBe(true)
  })

  it('treats unknown custom agents as tool-capable for streaming classification', () => {
    const session = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
      ev(2, 'run.created', {
        agent: { id: 'user.unknown-agent', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt-test' },
        mode: 'interactive',
        limits: { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 },
      }),
    ])
    expect(agentExposesModelTools(session, 'r1')).toBe(true)
  })

  it('defaults to tools exposed when the run id is absent from the session view', () => {
    const session = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'session.created', {
        projectId: 'p1',
        projectPath: '/w',
        workspacePath: '/w',
        title: 'x',
      }),
    ])
    expect(agentExposesModelTools(session, 'r1')).toBe(true)
  })
})
