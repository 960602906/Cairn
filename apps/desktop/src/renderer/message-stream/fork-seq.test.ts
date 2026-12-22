import { describe, expect, it } from 'vitest'
import { createSessionView, type AssistantMessageView, type SessionView } from '@cairn/core'
import { forkUpToSeqForTurn } from './fork-seq.js'

describe('forkUpToSeqForTurn', () => {
  it('prefers turnEndSeqs from the view', () => {
    const view: SessionView = {
      ...createSessionView('s1'),
      turnEndSeqs: { t1: 99 },
    }
    expect(forkUpToSeqForTurn(view, 'r1', 't1')).toBe(99)
  })

  it('derives seq from messages and checkpoints when turnEndSeqs is absent', () => {
    const view: SessionView = {
      ...createSessionView('s1'),
      messages: [
        {
          messageId: 'm1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 10,
          ts: 10,
          content: [{ type: 'text', text: 'ok' }],
          reasoning: undefined,
          toolCalls: [],
          model: { providerId: 'p', modelId: 'm' },
          incomplete: false,
        } satisfies AssistantMessageView,
      ],
      checkpoints: [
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
      ],
    }
    expect(forkUpToSeqForTurn(view, 'r1', 't1')).toBe(12)
  })

  it('uses message seq when turnEndSeqs is empty and checkpoints belong to other turns', () => {
    const view: SessionView = {
      ...createSessionView('s1'),
      turnEndSeqs: {},
      messages: [
        {
          messageId: 'm1',
          role: 'assistant',
          runId: 'r1',
          turnId: 't1',
          seq: 15,
          ts: 15,
          content: [{ type: 'text', text: 'ok' }],
          reasoning: undefined,
          toolCalls: [],
          model: { providerId: 'p', modelId: 'm' },
          incomplete: false,
        } satisfies AssistantMessageView,
      ],
      checkpoints: [
        {
          checkpointId: 'c-other',
          runId: 'r1',
          turnId: 'other',
          seq: 99,
          reason: 'turn_start',
          createdAt: 99,
          skippedLarge: [],
          nestedRepos: [],
          warnings: '',
        },
      ],
    }
    expect(forkUpToSeqForTurn(view, 'r1', 't1')).toBe(15)
  })

  it('returns undefined when the turn is not found', () => {
    const view = createSessionView('s1')
    expect(forkUpToSeqForTurn(view, 'r1', 'missing')).toBeUndefined()
  })
})
