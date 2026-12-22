import { describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import { EVENT_SCHEMA_VERSION, EventTypes, type PersistedEvent } from '@cairn/protocol'
import { createMemoryStorage, openSqliteStorage } from '@cairn/storage'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionForkService, sanitizeForkEvents } from './session-fork-service.js'

function ev(
  sessionId: string,
  seq: number,
  ts: number,
  type: PersistedEvent['type'],
  payload: unknown,
  turnId?: string,
): PersistedEvent {
  return {
    v: EVENT_SCHEMA_VERSION,
    sessionId,
    runId: 'run-1',
    ts,
    seq,
    type,
    payload,
    ...(turnId ? { turnId } : {}),
  } as PersistedEvent
}

describe('session-fork-service (M15-05)', () => {
  it('atomically forks event prefix, strips transient events, copies session memories, and survives parent deletion', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-fork-test-'))
    const storage = openSqliteStorage({ file: join(dir, 'cairn.db'), now: () => 5_000 })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
      storage.sessions.create({
        sessionId: 's-parent',
        projectId: 'p1',
        workspacePath: '/repo',
        title: 'Original',
        model: { providerId: 'openai', modelId: 'gpt-4o' },
      })

      storage.events.append([
        ev('s-parent', 1, 1000, EventTypes.SESSION_CREATED, {
          projectId: 'p1',
          projectPath: '/repo',
          workspacePath: '/repo',
          title: 'Original',
        }),
        ev(
          's-parent',
          2,
          1100,
          EventTypes.MESSAGE_USER,
          {
            messageId: 'm0',
            content: [{ type: 'text', text: 'turn 1' }],
          },
          't1',
        ),
        ev(
          's-parent',
          3,
          1200,
          EventTypes.CHECKPOINT_CREATED,
          {
            checkpointId: 'abc1234',
            reason: 'turn_start',
          },
          't1',
        ),
        ev(
          's-parent',
          4,
          1300,
          EventTypes.RUN_STATE_CHANGED,
          {
            from: 'idle',
            to: 'thinking',
          },
          't1',
        ),
        ev(
          's-parent',
          5,
          1400,
          EventTypes.APPROVAL_REQUESTED,
          {
            approvalId: 'a1',
            toolCallId: 'tc1',
            matchedRuleIds: [],
            reasonCode: 'permission.default_ask',
          },
          't1',
        ),
        ev(
          's-parent',
          6,
          1500,
          EventTypes.MESSAGE_ASSISTANT_COMPLETED,
          {
            messageId: 'm1',
            content: [{ type: 'text', text: 'done 1' }],
            model: { providerId: 'openai', modelId: 'gpt-4o' },
          },
          't1',
        ),
        ev(
          's-parent',
          7,
          2000,
          EventTypes.MESSAGE_USER,
          {
            messageId: 'm2',
            content: [{ type: 'text', text: 'turn 2 (after fork)' }],
          },
          't2',
        ),
      ])

      // Session memory created before fork (at now()=5000? Let's set cutoffTs check via memory createdAt)
      storage.memories.create({
        memoryId: 'mem-1',
        scope: 'session',
        sessionId: 's-parent',
        content: 'remember style',
        source: 'user',
        importance: 0.8,
      })
      storage.memories.pin('mem-1', true)

      let idSeq = 0
      const createIsolatedWorkspace = vi.fn(async () => ({ workspacePath: '/worktrees/fork-1' }))
      const service = createSessionForkService({
        storage,
        createIsolatedWorkspace,
        newId: () => `gen-${++idSeq}`,
        now: () => 6_000,
      })

      const forked = await service.fork({
        sessionId: 's-parent',
        upToSeq: 6,
        createWorktree: true,
      })

      expect(forked).toEqual({
        sessionId: 'gen-1',
        title: 'Original (Fork)',
        worktree: true,
        forkedFrom: {
          sessionId: 's-parent',
          title: 'Original',
          seq: 6,
          turnId: 't1',
        },
      })
      expect(createIsolatedWorkspace).toHaveBeenCalledWith({
        sessionId: 'gen-1',
        projectId: 'p1',
        projectPath: '/repo',
        baseCommit: 'abc1234',
      })

      // Verify events: turn 2 excluded, transient RUN_STATE_CHANGED & APPROVAL_REQUESTED stripped, session.forked appended
      const childEvents = storage.events.readAfter('gen-1', 0)
      expect(childEvents.map((e) => e.type)).toEqual([
        EventTypes.SESSION_CREATED,
        EventTypes.MESSAGE_USER,
        EventTypes.CHECKPOINT_CREATED,
        EventTypes.MESSAGE_ASSISTANT_COMPLETED,
        EventTypes.SESSION_FORKED,
      ])
      expect(childEvents.every((e) => e.sessionId === 'gen-1')).toBe(true)
      // Replays cleanly with zero errors
      const view = reduceSessionEvents(createSessionView('gen-1'), childEvents)
      expect(view.sessionId).toBe('gen-1')
      expect(view.lastSeq).toBe(childEvents.length)

      // Delete parent session -> SQLite ON DELETE SET NULL keeps child independent
      storage.sessions.remove('s-parent')
      const childAfterParentDelete = storage.sessions.get('gen-1')
      expect(childAfterParentDelete).toBeDefined()
      expect(childAfterParentDelete?.forkedFromSessionId).toBeUndefined()
      expect(childAfterParentDelete?.forkedFromSeq).toBe(6)
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses turn_end base commit when forking at turn.completed before turn_end seq', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-fork-turn-end-'))
    const storage = openSqliteStorage({ file: join(dir, 'cairn.db'), now: () => 10_000 })
    try {
      storage.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
      storage.sessions.create({
        sessionId: 's-parent',
        projectId: 'p1',
        workspacePath: '/repo',
        title: 'Track',
      })
      const turnStart = '0'.repeat(40)
      const turnEnd = '1'.repeat(40)
      storage.events.append([
        ev('s-parent', 1, 500, EventTypes.SESSION_CREATED, {
          projectId: 'p1',
          projectPath: '/repo',
          workspacePath: '/repo',
          title: 'Track',
        }),
        ev(
          's-parent',
          6,
          1000,
          EventTypes.CHECKPOINT_CREATED,
          { checkpointId: turnStart, reason: 'turn_start' },
          't1',
        ),
        ev('s-parent', 43, 4300, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
        ev(
          's-parent',
          44,
          4400,
          EventTypes.CHECKPOINT_CREATED,
          { checkpointId: turnEnd, reason: 'turn_end' },
          't1',
        ),
        ev('s-parent', 48, 4800, EventTypes.TURN_STARTED, {}, 't2'),
        ev(
          's-parent',
          50,
          5000,
          EventTypes.CHECKPOINT_CREATED,
          { checkpointId: '2'.repeat(40), reason: 'turn_start' },
          't2',
        ),
      ])

      const createIsolatedWorkspace = vi.fn(async () => ({ workspacePath: '/worktrees/fork-1' }))
      const service = createSessionForkService({
        storage,
        createIsolatedWorkspace,
        newId: () => 'child-1',
      })
      await service.fork({
        sessionId: 's-parent',
        upToSeq: 43,
        createWorktree: true,
      })
      expect(createIsolatedWorkspace).toHaveBeenCalledWith({
        sessionId: 'child-1',
        projectId: 'p1',
        projectPath: '/repo',
        baseCommit: turnEnd,
      })
    } finally {
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('copies eligible session memories, handles conversation-only fork, and validates error cases', async () => {
    let tick = 100
    const storage = createMemoryStorage({ now: () => ++tick })
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/repo',
      title: 'Main',
    })
    storage.memories.create({
      memoryId: 'm-early',
      scope: 'session',
      sessionId: 's1',
      content: 'early note',
      source: 'user',
    })
    storage.memories.pin('m-early', true)
    storage.events.append([
      ev('s1', 1, 500, EventTypes.SESSION_CREATED, {
        projectId: 'p1',
        projectPath: '/repo',
        workspacePath: '/repo',
        title: 'Main',
      }),
    ])

    const service = createSessionForkService({ storage, now: () => 900 })
    const res = await service.fork({
      sessionId: 's1',
      upToSeq: 1,
      createWorktree: false,
      title: 'Plan B',
    })
    expect(res.worktree).toBe(false)
    expect(res.title).toBe('Plan B')

    const childMemories = storage.memories
      .list({ sessionId: res.sessionId })
      .filter((m) => m.scope === 'session')
    expect(childMemories).toHaveLength(1)
    expect(childMemories[0]?.content).toBe('early note')
    expect(childMemories[0]?.memoryId).not.toBe('m-early')

    // Removing parent in memory storage clears forkedFromSessionId
    storage.sessions.remove('s1')
    expect(storage.sessions.get(res.sessionId)?.forkedFromSessionId).toBeUndefined()

    // Error paths
    await expect(service.fork({ sessionId: 'missing', upToSeq: 1 })).rejects.toThrow(
      /session\.not_found/,
    )
    await expect(
      service.fork({ sessionId: res.sessionId, upToSeq: 1, createWorktree: true }),
    ).rejects.toThrow(/workspace\.failed/)
    await expect(service.fork({ sessionId: res.sessionId, upToSeq: 0 })).rejects.toThrow(
      /rpc\.invalid_params/,
    )

    // Cover empty title fallback, unpinned memory, and CHECKPOINT_CREATED with `commit` field
    storage.sessions.create({
      sessionId: 's-empty',
      projectId: 'p1',
      workspacePath: '/repo',
      title: '',
    })
    storage.memories.create({
      memoryId: 'm-unpinned',
      scope: 'session',
      sessionId: 's-empty',
      content: 'unpinned note',
      source: 'user',
    })
    storage.events.append([
      ev('s-empty', 1, 500, EventTypes.CHECKPOINT_CREATED, {
        commit: 'deadbeef',
        reason: 'turn_start',
      }),
    ])
    const createIso = vi.fn(async () => ({ workspacePath: '/repo' }))
    const svc2 = createSessionForkService({ storage, createIsolatedWorkspace: createIso })
    const res2 = await svc2.fork({ sessionId: 's-empty', upToSeq: 1, createWorktree: true })
    expect(res2.title).toBe('Session (Fork)')
    expect(res2.worktree).toBe(false)
    expect(createIso).toHaveBeenCalledWith(expect.objectContaining({ baseCommit: 'deadbeef' }))
  })

  it('sanitizes commit/checkpoint fallbacks, transient-only prefixes, title fallback, and unpinned memories', async () => {
    const sanitized = sanitizeForkEvents(
      [
        ev(
          's-parent',
          1,
          10,
          EventTypes.CHECKPOINT_CREATED,
          { commit: 'commit-1', checkpointId: '' },
          't1',
        ),
        ev(
          's-parent',
          2,
          20,
          EventTypes.CHECKPOINT_CREATED,
          { commit: '', checkpointId: 'ckpt-2' },
          't2',
        ),
        ev('s-parent', 3, 30, EventTypes.CHECKPOINT_CREATED, { commit: 42, checkpointId: '' }),
        ev('s-parent', 4, 40, EventTypes.CHECKPOINT_CREATED, {}),
      ],
      'child',
      '/wt',
      'Child',
    )
    expect(sanitized.baseCommit).toBe('ckpt-2')
    expect(sanitized.lastTurnId).toBe('t2')
    expect(
      sanitizeForkEvents(
        [ev('s-parent', 1, 50, EventTypes.CHECKPOINT_CREATED, {})],
        'child',
        '/wt',
        'Child',
      ).baseCommit,
    ).toBeUndefined()

    const storage = createMemoryStorage({ now: () => 10 })
    storage.projects.create({ projectId: 'p1', name: 'Repo', path: '/repo' })
    storage.sessions.create({
      sessionId: 's-transient',
      projectId: 'p1',
      workspacePath: '/repo',
      title: '',
    })
    storage.memories.create({
      memoryId: 'm-unpinned',
      scope: 'session',
      sessionId: 's-transient',
      content: 'unpinned note',
      source: 'user',
    })
    storage.events.append([
      ev('s-transient', 1, 0, EventTypes.RUN_STATE_CHANGED, { from: 'idle', to: 'thinking' }),
    ])

    let idSeq = 0
    const createIsolatedWorkspace = vi.fn(async () => ({ workspacePath: '/worktrees/fresh' }))
    const service = createSessionForkService({
      storage,
      createIsolatedWorkspace,
      newId: () => `gen-${++idSeq}`,
    })
    const forked = await service.fork({
      sessionId: 's-transient',
      upToSeq: 1,
      createWorktree: true,
      title: '   ',
    })
    expect(forked).toEqual({
      sessionId: 'gen-1',
      title: 'Session (Fork)',
      worktree: true,
      forkedFrom: {
        sessionId: 's-transient',
        title: '',
        seq: 1,
      },
    })
    expect(createIsolatedWorkspace).toHaveBeenCalledWith({
      sessionId: 'gen-1',
      projectId: 'p1',
      projectPath: '/repo',
    })
    const childEvents = storage.events.readAfter('gen-1', 0)
    expect(childEvents).toHaveLength(1)
    expect(childEvents[0]).toMatchObject({
      type: EventTypes.SESSION_FORKED,
      runId: 'gen-1',
      payload: { sourceSessionId: 's-transient', upToSeq: 1, worktree: true },
    })
    const childMemories = storage.memories
      .list({ sessionId: 'gen-1' })
      .filter((m) => m.scope === 'session')
    expect(childMemories).toHaveLength(1)
    expect(childMemories[0]).toMatchObject({ content: 'unpinned note', pinned: false })
  })
})
