import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import { createSessionEventService } from './event-service.js'
import { createMemoryStorage } from '@cairn/storage'
import { publishPendingTaskItemsAfterRootInterrupt } from './session-manager-task-list-pause.js'

const header = (sessionId: string, runId: string) => ({
  v: 1 as const,
  sessionId,
  runId,
  ts: 1,
})

describe('publishPendingTaskItemsAfterRootInterrupt', () => {
  it('publishes pending rollbacks after a root turn abort', () => {
    const storage = createMemoryStorage()
    const sessionId = 's1'
    storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
    storage.sessions.create({ sessionId, projectId: 'p1', workspacePath: '/work', title: '' })
    const service = createSessionEventService({ storage })
    const published: EventEnvelope[] = []
    service.subscribe((_id, batch) => published.push(...batch))

    let view = createSessionView(sessionId)
    for (const event of service.publish([
      {
        ...header(sessionId, 'r1'),
        type: 'tasklist.created',
        payload: {
          listId: 'tl1',
          title: '甲',
          source: 'ad_hoc',
          items: [
            { itemId: 'a', title: '一' },
            { itemId: 'b', title: '二' },
          ],
        },
      },
      {
        ...header(sessionId, 'r1'),
        type: 'tasklist.item.updated',
        payload: { listId: 'tl1', itemId: 'b', status: 'in_progress' },
      },
    ])) {
      view = reduceSessionEvents(view, [event])
    }
    published.length = 0

    const publishing = {
      current: false,
      setCurrent(value: boolean) {
        publishing.current = value
      },
    }
    publishPendingTaskItemsAfterRootInterrupt(service, () => view, header, publishing, sessionId, [
      {
        v: 1,
        sessionId,
        runId: 'r1',
        turnId: 't1',
        seq: 3,
        ts: 3,
        type: 'turn.aborted',
        payload: { reason: 'user' },
      } as EventEnvelope,
    ])
    expect(published).toMatchObject([
      { type: 'tasklist.item.updated', payload: { listId: 'tl1', itemId: 'b', status: 'pending' } },
    ])
    for (const event of published) view = reduceSessionEvents(view, [event])
    expect(view.taskLists[0]?.items.find((item) => item.itemId === 'b')?.status).toBe('pending')
  })

  it('ignores child-run aborts', () => {
    const publish = vi.fn()
    const publishing = {
      current: false,
      setCurrent(value: boolean) {
        publishing.current = value
      },
    }
    publishPendingTaskItemsAfterRootInterrupt(
      { publish } as never,
      () => createSessionView('s1'),
      header,
      publishing,
      's1',
      [
        {
          v: 1,
          sessionId: 's1',
          runId: 'child',
          parentRunId: 'r1',
          seq: 1,
          ts: 1,
          type: 'turn.aborted',
          payload: { reason: 'user' },
        } as EventEnvelope,
      ],
    )
    expect(publish).not.toHaveBeenCalled()
  })
})
