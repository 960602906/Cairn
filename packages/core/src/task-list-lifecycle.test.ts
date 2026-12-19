import { describe, expect, it } from 'vitest'
import { createSessionView, reduceSessionEvents, taskListPauseInProgressUpdates } from './index.js'
import type { EventEnvelope } from '@cairn/protocol'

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

describe('taskListPauseInProgressUpdates', () => {
  it('collects every in_progress item on active lists', () => {
    const view = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [
          { itemId: 'a', title: '一' },
          { itemId: 'b', title: '二' },
        ],
      }),
      ev(2, 'tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'done' }),
      ev(3, 'tasklist.item.updated', { listId: 'tl1', itemId: 'b', status: 'in_progress' }),
    ])
    expect(taskListPauseInProgressUpdates(view)).toEqual([{ listId: 'tl1', itemId: 'b' }])
  })

  it('ignores closed lists', () => {
    const view = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'tasklist.created', {
        listId: 'tl1',
        title: '甲',
        source: 'ad_hoc',
        items: [{ itemId: 'a', title: '一' }],
      }),
      ev(2, 'tasklist.item.updated', { listId: 'tl1', itemId: 'a', status: 'in_progress' }),
      ev(3, 'tasklist.closed', { listId: 'tl1' }),
    ])
    expect(taskListPauseInProgressUpdates(view)).toEqual([])
  })
})
