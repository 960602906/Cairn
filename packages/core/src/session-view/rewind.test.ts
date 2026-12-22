import { describe, expect, it } from 'vitest'
import { EVENT_SCHEMA_VERSION, EventTypes, type EventEnvelope } from '@cairn/protocol'
import { createSessionView } from '../session-view.js'
import { isRemovedTurn, rewindGoal, rewindGoals, rewindView } from './rewind.js'
import type { GoalView, SessionView } from './types.js'

function rewindEvent(
  fromSeq: number,
  reason: 'edit' | 'regenerate' = 'edit',
  ts = 2_000,
): EventEnvelope<'conversation.rewound'> {
  return {
    v: EVENT_SCHEMA_VERSION,
    sessionId: 's1',
    runId: 'r1',
    seq: 99,
    ts,
    type: EventTypes.CONVERSATION_REWOUND,
    payload: { fromSeq, reason },
  }
}

function makeGoal(overrides: Partial<GoalView> = {}): GoalView {
  return {
    goalId: 'g1',
    seq: 2,
    createdAt: 100,
    condition: 'initial',
    status: 'active',
    activeMs: 0,
    activeSince: 100,
    pauseReason: undefined,
    pauseDetail: undefined,
    endReason: undefined,
    endDetail: undefined,
    endedAt: undefined,
    endedTurnId: undefined,
    lifecycle: [
      { kind: 'paused', seq: 4, at: 300, reason: 'user', detail: 'd1' },
      { kind: 'resumed', seq: 6, at: 500 },
      { kind: 'paused', seq: 12, at: 700, reason: 'user' },
    ],
    conditionUpdates: [
      { seq: 3, condition: 'updated-early' },
      { seq: 15, condition: 'updated-late' },
    ],
    turnIds: ['t1', 't2'],
    evaluations: [
      {
        seq: 5,
        at: 400,
        turnId: 't1',
        verdict: 'not_met',
        reason: 'keep',
        evidence: [],
        model: { providerId: 'openai', modelId: 'gpt-4o' },
      },
      {
        seq: 14,
        at: 750,
        turnId: 't2',
        verdict: 'met',
        reason: 'drop',
        evidence: [],
        model: { providerId: 'openai', modelId: 'gpt-4o' },
      },
    ],
    initialMessageSeq: 3,
    ...overrides,
  }
}

describe('session-view/rewind branch coverage', () => {
  it('rewinds active, paused, and ended goals across lifecycle and edit-initial-message cases', () => {
    const active = makeGoal({ goalId: 'g-active' })
    const endedKeep = makeGoal({
      goalId: 'g-ended-keep',
      status: 'ended',
      endedTurnId: 't1',
      lifecycle: [{ kind: 'ended', seq: 5, at: 400, reason: 'met' }],
    })
    const endedLate = makeGoal({
      goalId: 'g-ended-late',
      status: 'ended',
      endedTurnId: 't2',
      initialMessageSeq: 12,
      lifecycle: [{ kind: 'ended', seq: 20, at: 900, reason: 'met' }],
    })
    const editDropped = makeGoal({
      goalId: 'g-edit-drop',
      initialMessageSeq: 10,
    })
    const seqDropped = makeGoal({
      goalId: 'g-seq-drop',
      seq: 11,
    })

    const base: SessionView = {
      ...createSessionView('s1'),
      goals: {
        'g-active': active,
        'g-ended-keep': endedKeep,
        'g-ended-late': endedLate,
        'g-edit-drop': editDropped,
        'g-seq-drop': seqDropped,
      },
      goalOrder: [
        'missing',
        'g-active',
        'g-ended-keep',
        'g-ended-late',
        'g-edit-drop',
        'g-seq-drop',
      ],
    }

    const res = rewindGoals(base, rewindEvent(10, 'edit'), new Set(['t2']))
    expect(res.goalOrder).toEqual(['g-active', 'g-ended-keep'])
    expect(res.goals['g-active']?.status).toBe('active')
    expect(res.goals['g-active']?.activeMs).toBe(200)
    expect(res.goals['g-active']?.condition).toBe('updated-early')
    expect(res.goals['g-ended-keep']?.endedTurnId).toBe('t1')

    // Ended goal whose ended lifecycle entry is after fromSeq still keeps ended entry & clears endedTurnId
    const rewoundEnded = rewindGoal(endedLate, 10, new Set(['t2']))
    expect(rewoundEnded.endedTurnId).toBeUndefined()
    expect(rewoundEnded.initialMessageSeq).toBeUndefined()
    expect(rewoundEnded.lifecycle.at(-1)?.kind).toBe('ended')

    // Active goal paused before fromSeq stays paused with activeMs computed
    const pausedOnly = rewindGoal(
      makeGoal({
        conditionUpdates: [],
        lifecycle: [{ kind: 'paused', seq: 4, at: 300, reason: 'user', detail: 'stop' }],
      }),
      10,
      new Set(),
    )
    expect(pausedOnly.status).toBe('paused')
    expect(pausedOnly.pauseDetail).toBe('stop')
    expect(pausedOnly.condition).toBe('initial')
  })

  it('rewinds runs, tools, live messages, usage, delegations, memoryProposals, compaction, and teamChanges', () => {
    const view: SessionView = {
      ...createSessionView('s1'),
      runOrder: ['missing', 'r-root', 'r-after', 'r-child-msg', 'r-child-parent'],
      runs: {
        'r-root': {
          runId: 'r-root',
          seq: 1,
          state: 'thinking',
          turn: { turnId: 't2', startedAt: 1000 },
        },
        'r-after': {
          runId: 'r-after',
          seq: 12,
          state: 'idle',
        },
        'r-child-msg': {
          runId: 'r-child-msg',
          parentRunId: 'r-root',
          state: 'idle',
        },
        'r-child-parent': {
          runId: 'r-child-parent',
          parentRunId: 'r-child-msg',
          state: 'idle',
        },
      },
      messages: [
        {
          messageId: 'm1',
          runId: 'r-root',
          turnId: 't1',
          seq: 2,
          role: 'user',
          content: [{ type: 'text', text: 'keep' }],
          ts: 100,
        },
        {
          messageId: 'm2',
          runId: 'r-child-msg',
          turnId: 't2',
          seq: 10,
          role: 'user',
          content: [{ type: 'text', text: 'drop' }],
          ts: 2100,
        },
        {
          messageId: 'm3',
          runId: 'r-root',
          seq: 11,
          role: 'assistant',
          content: [{ type: 'text', text: 'drop no turn' }],
          ts: 2200,
        },
      ],
      tools: {
        tcKeepNoTurn: {
          toolCallId: 'tcKeepNoTurn',
          runId: 'r-root',
          name: 'read_file',
          input: {},
          status: 'done',
          requestedAt: 500,
        },
        tcDropNoTurn: {
          toolCallId: 'tcDropNoTurn',
          runId: 'r-root',
          name: 'read_file',
          input: {},
          status: 'done',
          requestedAt: 2500,
        },
        tcDropTurn: {
          toolCallId: 'tcDropTurn',
          runId: 'r-root',
          turnId: 't2',
          name: 'read_file',
          input: {},
          status: 'done',
          requestedAt: 500,
        },
      },
      live: {
        lKeepNoTurn: {
          messageId: 'lKeepNoTurn',
          runId: 'r-root',
          startedAt: 500,
          text: 'ok',
        },
        lDropTurn: {
          messageId: 'lDropTurn',
          runId: 'r-root',
          turnId: 't2',
          startedAt: 500,
          text: 'drop',
        },
      },
      liveToolOutput: {
        tcKeepNoTurn: 'out',
        tcDropTurn: 'drop',
      },
      usage: { inputTokens: 30, outputTokens: 20 },
      usageByTurn: {
        t1: { inputTokens: 10, outputTokens: 5 },
        t2: { inputTokens: 20, outputTokens: 15 },
      },
      plans: [{ planId: 'p1', seq: 3, turnId: 't1', title: 'P1', steps: [], status: 'draft' }],
      taskLists: [{ listId: 'tl1', seq: 3, turnId: 't2', items: [] }],
      reviewLoops: [{ loopId: 'rl1', seq: 3, turnId: 't1', status: 'open', rounds: [] }],
      pipelineRuns: [{ pipelineId: 'pl1', seq: 3, turnId: 't1', status: 'running', stages: [] }],
      delegations: [
        {
          delegationId: 'd-keep',
          parentRunId: 'r-root',
          childRunId: 'r-ok',
          turnId: 't1',
          createdAt: 500,
          status: 'done',
        },
        {
          delegationId: 'd-noturn-drop',
          parentRunId: 'r-root',
          childRunId: 'r-ok',
          createdAt: 2500,
          status: 'done',
        },
      ],
      memoryProposals: [
        {
          proposalId: 'mp-keep',
          runId: 'r-root',
          createdAt: 500,
          content: 'keep',
          status: 'pending',
        },
        {
          proposalId: 'mp-drop',
          runId: 'r-after',
          createdAt: 500,
          content: 'drop',
          status: 'pending',
        },
      ],
      compaction: { seq: 4, at: 400, summary: 'kept' },
      toolOutputOmitted: { seq: 5, at: 500, count: 1 },
      teamChanges: [
        { seq: 3, at: 300, summary: 'keep' },
        { seq: 15, at: 2500, summary: 'drop' },
      ],
    } as unknown as SessionView

    const rewound = rewindView(view, rewindEvent(10, 'regenerate', 2000))
    expect(rewound.runOrder).toEqual(['r-root'])
    expect(rewound.runs['r-root']?.state).toBe('idle')
    expect(rewound.runs['r-root']?.turn).toBeUndefined()
    expect(Object.keys(rewound.tools)).toEqual(['tcKeepNoTurn'])
    expect(Object.keys(rewound.live)).toEqual(['lKeepNoTurn'])
    expect(Object.keys(rewound.liveToolOutput)).toEqual(['tcKeepNoTurn'])
    expect(rewound.usageByTurn).toEqual({ t1: { inputTokens: 10, outputTokens: 5 } })
    expect(rewound.taskLists).toEqual([])
    expect(rewound.delegations).toHaveLength(1)
    expect(rewound.memoryProposals).toHaveLength(1)
    expect(rewound.compaction?.seq).toBe(4)
    expect(rewound.toolOutputOmitted?.seq).toBe(5)
    expect(rewound.teamChanges).toHaveLength(1)

    expect(isRemovedTurn(undefined, new Set(['t1']))).toBe(false)
    expect(isRemovedTurn('t1', new Set(['t1']))).toBe(true)

    // Cover idle run unchanged, compaction/toolOutputOmitted/teamChanges dropped when >= fromSeq
    const viewDropMeta: SessionView = {
      ...createSessionView('s1'),
      runOrder: ['r-idle'],
      runs: {
        'r-idle': { runId: 'r-idle', seq: 1, state: 'idle' },
      },
      compaction: { seq: 12, at: 500, summary: 'drop' },
      toolOutputOmitted: { seq: 12, at: 500, count: 1 },
      teamChanges: [{ seq: 12, at: 500, summary: 'drop' }],
    } as unknown as SessionView
    const rewoundDrop = rewindView(viewDropMeta, rewindEvent(10, 'edit', 2000))
    expect(rewoundDrop.runs['r-idle']?.state).toBe('idle')
    expect(rewoundDrop.compaction).toBeUndefined()
    expect(rewoundDrop.toolOutputOmitted).toBeUndefined()
    expect(rewoundDrop.teamChanges).toBeUndefined()
  })
})
