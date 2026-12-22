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

  it('stops at turn_started before a later turn_start checkpoint', () => {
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
        47,
        EventTypes.CHECKPOINT_CREATED,
        { checkpointId: 'c'.repeat(40), reason: 'turn_start' },
        't2',
      ),
    ]
    const prefix = events.filter((e) => e.seq <= 43)
    expect(resolveForkWorktreeBaseCommit(prefix, events, 43)).toBe('a'.repeat(40))
  })
})
