import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { EventEnvelope } from '@cairn/protocol'
import { createMemoryStorage, openSqliteStorage } from '@cairn/storage'
import { describe, expect, it, vi } from 'vitest'
import { createSessionEventService } from './event-service.js'
import {
  extractRunStates,
  readSessionListHead,
  readSessionListHeads,
} from './session-manager-list-head.js'

const ev = (
  sessionId: string,
  seq: number,
  type: string,
  payload: object,
  runId = 'r1',
  parentRunId?: string,
): EventEnvelope =>
  ({
    v: 1,
    sessionId,
    seq,
    ts: seq,
    runId,
    ...(parentRunId === undefined ? {} : { parentRunId }),
    type,
    payload,
  }) as EventEnvelope

function setup() {
  const storage = createMemoryStorage()
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
  for (const sessionId of ['s1', 's2']) {
    storage.sessions.create({
      sessionId,
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: sessionId,
    })
  }
  const events = createSessionEventService({ storage })
  events.publish([
    ev('s1', 1, 'session.crashed', { error: { code: 'unknown' } }),
    ev('s1', 2, 'turn.started', {}),
    ev('s1', 3, 'run.created', {}, 'root'),
    ev('s1', 4, 'run.state.changed', { to: 'running' }, 'root'),
    ev('s1', 5, 'run.state.changed', { to: 'failed' }, 'root'),
    ev('s2', 1, 'session.team.changed', {
      team: { teamId: 'team-1', templateId: 'template-1' },
    }),
  ] as never[])
  return { events }
}

describe('readSessionListHeads', () => {
  it('matches per-session heads and uses the batch read when available', () => {
    const { events } = setup()
    const sessions = [
      { sessionId: 's1', archived: false },
      { sessionId: 's2', archived: false },
    ]
    const batch = vi.spyOn(events, 'readSessionListHeads')

    const actual = readSessionListHeads(events, sessions)
    const expected = new Map(
      sessions.map((session) => [
        session.sessionId,
        readSessionListHead(events, session.sessionId, session.archived),
      ]),
    )

    expect(actual).toEqual(expected)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(actual.get('s1')?.crash).toBe(false)
    expect(actual.get('s2')?.team).toMatchObject({ teamId: 'team-1' })
  })

  it('falls back to per-session reads when batch is unavailable', () => {
    const { events } = setup()
    const { readSessionListHeads: _heads, readTypesForSessions: _batch, ...withoutBatch } = events
    const perSession = vi.spyOn(withoutBatch, 'readTypes')
    const sessions = [{ sessionId: 's1', archived: false }]

    const actual = readSessionListHeads(withoutBatch as typeof events, sessions)

    expect(perSession).toHaveBeenCalledTimes(1)
    expect(actual.get('s1')).toEqual(readSessionListHead(events, 's1', false))
  })

  it('falls back when the batch read throws', () => {
    const { events } = setup()
    const batch = vi.spyOn(events, 'readSessionListHeads').mockImplementation(() => {
      throw new Error('malformed json')
    })
    const sessions = [
      { sessionId: 's1', archived: false },
      { sessionId: 's2', archived: false },
    ]

    const actual = readSessionListHeads(events, sessions)

    expect(actual.get('s1')?.crash).toBe(false)
    expect(actual.get('s2')?.team).toMatchObject({ teamId: 'team-1' })
    batch.mockRestore()
  })

  it('matches sqlite batch heads for crash reset and run state', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-list-head-'))
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn.db') })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
      for (const sessionId of ['s1', 's2']) {
        storage.sessions.create({
          sessionId,
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: sessionId,
        })
      }
      const events = createSessionEventService({ storage })
      const run = {
        agent: { id: 'builtin.coder', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt' },
        mode: 'interactive',
        limits: {},
      }
      const team = {
        teamId: 'team-1',
        name: { 'zh-CN': '团队' },
        version: 1,
        pattern: 'review-loop',
      }
      events.publish([
        ev('s1', 1, 'session.crashed', { error: { code: 'unknown' } }),
        ev('s1', 2, 'turn.started', {}),
        ev('s1', 3, 'run.created', run, 'root'),
        ev('s1', 4, 'run.state.changed', { from: 'idle', to: 'thinking' }, 'root'),
        ev('s1', 5, 'run.created', run, 'child', 'root'),
        ev('s1', 6, 'run.state.changed', { from: 'idle', to: 'thinking' }, 'child'),
        ev('s1', 7, 'session.team.changed', { team }),
      ] as never[])
      const sessions = [
        { sessionId: 's1', archived: false },
        { sessionId: 's2', archived: false },
      ]

      const actual = readSessionListHeads(events, sessions)
      const expected = new Map(
        sessions.map((session) => [
          session.sessionId,
          readSessionListHead(events, session.sessionId, session.archived),
        ]),
      )

      expect(actual).toEqual(expected)
      expect(actual.get('s1')).toMatchObject({
        crash: false,
        rootState: 'thinking',
        team: { teamId: 'team-1' },
      })
      expect(actual.get('s2')).toEqual({
        archived: false,
        crash: false,
        rootState: undefined,
        team: undefined,
        planPending: false,
      })
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('tracks a proposed plan until it is approved or rejected', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-list-head-'))
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn.db') })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
      storage.sessions.create({
        sessionId: 's1',
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: 's1',
      })
      const events = createSessionEventService({ storage })
      const plan = {
        goal: '做点什么',
        files: [],
        steps: [{ id: 'step1', title: '第一步' }],
        risks: '',
        verification: '',
        markdown: '',
      }
      events.publish([
        ev('s1', 1, 'plan.proposed', { planId: 'p1', content: plan }),
        ev('s1', 2, 'plan.approved', { planId: 'p1' }),
        ev('s1', 3, 'plan.proposed', { planId: 'p2', content: plan }),
      ] as never[])
      expect(readSessionListHead(events, 's1', false).planPending).toBe(true)
      events.publish([ev('s1', 4, 'plan.rejected', { planId: 'p2' })] as never[])
      expect(
        readSessionListHeads(events, [{ sessionId: 's1', archived: false }]).get('s1')?.planPending,
      ).toBe(false)
      events.publish([ev('s1', 5, 'plan.proposed', { planId: 'p3', content: plan })] as never[])
      expect(
        readSessionListHeads(events, [{ sessionId: 's1', archived: false }]).get('s1')?.planPending,
      ).toBe(true)
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('clears team binding and disposes root runs through the batch path', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-list-head-'))
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn.db') })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
      storage.sessions.create({
        sessionId: 's1',
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: 's1',
      })
      const events = createSessionEventService({ storage })
      const run = {
        agent: { id: 'builtin.coder', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt' },
        mode: 'interactive',
        limits: {},
      }
      const team = {
        teamId: 'team-1',
        name: { 'zh-CN': '团队' },
        version: 1,
        pattern: 'review-loop' as const,
      }
      events.publish([
        ev('s1', 1, 'session.team.changed', { team }),
        ev('s1', 2, 'session.team.changed', {}),
        ev('s1', 3, 'run.created', run, 'root'),
        ev('s1', 4, 'run.state.changed', { from: 'idle', to: 'thinking' }, 'root'),
        ev('s1', 5, 'run.disposed', {}, 'root'),
      ] as never[])
      const heads = readSessionListHeads(events, [{ sessionId: 's1', archived: false }])
      expect(heads.get('s1')).toMatchObject({
        team: undefined,
        rootState: 'disposed',
      })
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns empty heads for sessions without list events in batch order', () => {
    const { events } = setup()
    const heads = readSessionListHeads(events, [
      { sessionId: 'missing', archived: true },
      { sessionId: 's1', archived: false },
      { sessionId: 's2', archived: false },
    ])
    expect(heads.get('missing')).toEqual({
      archived: true,
      crash: false,
      rootState: undefined,
      team: undefined,
      planPending: false,
    })
    expect(heads.get('s2')?.team).toMatchObject({ teamId: 'team-1' })
  })
})

describe('readSessionListHead', () => {
  it('disposes a root run when events are read per session', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-list-head-'))
    const storage = openSqliteStorage({ file: path.join(dir, 'cairn.db') })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
      storage.sessions.create({
        sessionId: 's1',
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: 's1',
      })
      const events = createSessionEventService({ storage })
      const run = {
        agent: { id: 'builtin.coder', version: 1 },
        model: { providerId: 'openai', modelId: 'gpt' },
        mode: 'interactive',
        limits: {},
      }
      events.publish([
        ev('s1', 1, 'run.created', run, 'root'),
        ev('s1', 2, 'run.disposed', {}, 'root'),
      ] as never[])
      expect(readSessionListHead(events, 's1', false).rootState).toBe('disposed')
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('extractRunStates', () => {
  it('ignores illegal transitions and records disposal', () => {
    const states = extractRunStates([
      { type: 'run.created', runId: 'r1', payload: {} },
      {
        type: 'run.state.changed',
        runId: 'r1',
        payload: { from: 'idle', to: 'thinking' },
      },
      {
        type: 'run.state.changed',
        runId: 'r1',
        payload: { from: 'thinking', to: 'idle' },
      },
      { type: 'run.disposed', runId: 'r1', payload: {} },
    ] as never[])
    expect(states).toEqual([{ state: 'disposed' }])
  })
})
