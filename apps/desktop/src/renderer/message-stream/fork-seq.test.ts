import { describe, expect, it } from 'vitest'
import { createSessionView } from '@cairn/core'
import { forkUpToSeqForTurn } from './fork-seq.js'

describe('forkUpToSeqForTurn', () => {
  it('prefers turnEndSeqs from the view', () => {
    const view = createSessionView('s1')
    view.turnEndSeqs = { t1: 99 }
    expect(forkUpToSeqForTurn(view, 'r1', 't1')).toBe(99)
  })

  it('derives seq from messages and checkpoints when turnEndSeqs is absent', () => {
    const view = createSessionView('s1')
    view.messages = [
      {
        messageId: 'm1',
        role: 'assistant',
        runId: 'r1',
        turnId: 't1',
        seq: 10,
        ts: 10,
        content: [{ type: 'text', text: 'ok' }],
      },
    ]
    view.checkpoints = [
      {
        checkpointId: 'c1',
        runId: 'r1',
        turnId: 't1',
        seq: 12,
        reason: 'turn_end',
        createdAt: 12,
        skippedLarge: [],
        nestedRepos: [],
        warnings: '',
      },
    ]
    expect(forkUpToSeqForTurn(view, 'r1', 't1')).toBe(12)
  })

  it('returns undefined when the turn is not found', () => {
    const view = createSessionView('s1')
    expect(forkUpToSeqForTurn(view, 'r1', 'missing')).toBeUndefined()
  })
})