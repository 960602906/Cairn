import { describe, expect, it } from 'vitest'
import { EVENT_SCHEMA_VERSION, EventTypes, type PersistedEvent } from '@cairn/protocol'
import {
  checkpointCommitFromEvent,
  resolveForkWorktreeBaseCommit,
} from './session-fork-base-commit.js'

function ev(
  seq: number,
  type: PersistedEvent['type'],
  payload: unknown,
  turnId?: string,
): PersistedEvent {
  return {
    v: EVENT_SCHEMA_VERSION,
    sessionId: 's1',
    runId: 'r1',
    ts: seq * 100,
    seq,
    type,
    payload,
    ...(turnId ? { turnId } : {}),
  } as PersistedEvent
}

describe('resolveForkWorktreeBaseCommit (M15-05)', () => {
  it('returns undefined when the fork prefix has no checkpoints', () => {
    expect(resolveForkWorktreeBaseCommit([], [], 1)).toBeUndefined()
  })
  it('uses turn_end in prefix when it is included in the fork range', () => {
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(
        44,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'b'.repeat(40), reason: 'turn_end' },
        't1',
      ),
      ev(
        47,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'c'.repeat(40), reason: 'turn_start' },
        't2',
      ),
    ]
    const prefix = events.filter((e) => e.seq <= 44)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 44)).toBe('b'.repeat(40))
  })

  it('uses next turn_start when turn_end is missing but a later turn exists', () => {
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(
        47,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'c'.repeat(40), reason: 'turn_start' },
        't2',
      ),
    ]
    const prefix = events.filter((e) => e.seq <= 43)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 43)).toBe('c'.repeat(40))
  })

  it('falls back to last prefix checkpoint when not at turn end', () => {
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
    ]
    expect(resolveForkWorktreeBaseCommit(events, events, 6)).toBe('a'.repeat(40))
    expect(
      checkpointCommitFromEvent(ev(1, EventTypes.CHECKPOINT_CREATED, { commit: 'deadbeef' })),
    ).toBe('deadbeef')
    expect(checkpointCommitFromEvent(ev(1, EventTypes.CHECKPOINT_CREATED, {}))).toBeUndefined()
    expect(
      checkpointCommitFromEvent(
        ev(1, EventTypes.CHECKPOINT_CREATED, { checkpointId: 'x'.repeat(40) }),
      ),
    ).toBe('x'.repeat(40))
  })

  it('ignores turn_end checkpoints attached to a different turn', () => {
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(
        44,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'b'.repeat(40), reason: 'turn_end' },
        't2',
      ),
      ev(
        47,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'c'.repeat(40), reason: 'turn_start' },
        't2',
      ),
    ]
    const prefix = events.filter((e) => e.seq <= 43)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 43)).toBe('c'.repeat(40))
  })

  it('ignores turn_end resolution when upToSeq is before turn.completed', () => {
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(44, EventTypes.CHECKPOINT_CREATED, { commit: 'b'.repeat(40), reason: 'turn_end' }, 't1'),
    ]
    const prefix = events.filter((e) => e.seq <= 42)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 42)).toBe('a'.repeat(40))
  })

  it('uses the next turn_start checkpoint even when turn.started precedes it', () => {
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(45, EventTypes.TURN_STARTED, {}, 't2'),
      ev(
        50,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'c'.repeat(40), reason: 'turn_start' },
        't2',
      ),
    ]
    const prefix = events.filter((e) => e.seq <= 43)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 43)).toBe('c'.repeat(40))
  })

  it('skips turn_end checkpoints that have no resolvable commit', () => {
    const fallback = 'c'.repeat(40)
    const events = [
      ev(
        6,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'a'.repeat(40), reason: 'turn_start' },
        't1',
      ),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(44, EventTypes.CHECKPOINT_CREATED, { reason: 'turn_end', commit: '' }, 't1'),
      ev(50, EventTypes.CHECKPOINT_CREATED, { checkpointId: fallback, reason: 'turn_start' }, 't2'),
    ]
    const prefix = events.filter((e) => e.seq <= 43)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 43)).toBe(fallback)
  })

  it('returns undefined when prefix checkpoints never resolve to a commit', () => {
    const events = [
      ev(6, EventTypes.CHECKPOINT_CREATED, { reason: 'turn_start' }, 't1'),
      ev(7, EventTypes.CHECKPOINT_CREATED, { commit: '', checkpointId: '' }, 't1'),
    ]
    expect(resolveForkWorktreeBaseCommit(events, events, 7)).toBeUndefined()
    expect(
      checkpointCommitFromEvent(
        ev(1, EventTypes.CHECKPOINT_CREATED, { commit: '', checkpointId: '' }),
      ),
    ).toBeUndefined()
  })

  it('M15-05 regression: fork at turn.completed uses turn_end written after completed', () => {
    const init = 'a'.repeat(40)
    const afterTurn1 = 'b'.repeat(40)
    const events = [
      ev(6, EventTypes.CHECKPOINT_CREATED, { checkpointId: init, reason: 'turn_start' }, 't1'),
      ev(43, EventTypes.TURN_COMPLETED, { durationMs: 1 }, 't1'),
      ev(44, EventTypes.CHECKPOINT_CREATED, { checkpointId: afterTurn1, reason: 'turn_end' }, 't1'),
      ev(48, EventTypes.TURN_STARTED, {}, 't2'),
      ev(
        50,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'c'.repeat(40), reason: 'turn_start' },
        't2',
      ),
    ]
    const prefix = events.filter((e) => e.seq <= 43)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 43)).toBe(afterTurn1)
  })
})
