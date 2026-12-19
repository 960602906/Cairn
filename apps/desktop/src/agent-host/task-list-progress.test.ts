import { describe, expect, it, vi } from 'vitest'
import type { ActiveTaskList, EventPayload, EventType, UnsequencedEvent } from '@cairn/protocol'
import { createTaskListProgress } from './task-list-progress.js'

const ev = <T extends EventType>(type: T, payload: EventPayload<T>): UnsequencedEvent =>
  ({ v: 1, sessionId: 's1', runId: 'r1', ts: 1, type, payload }) as UnsequencedEvent

const list = (
  listId: string,
  statuses: readonly ('pending' | 'in_progress' | 'done' | 'skipped')[],
  source: 'ad_hoc' | 'plan' = 'ad_hoc',
  planId?: string,
): ActiveTaskList => ({
  listId,
  title: listId,
  source,
  ...(planId ? { planId } : {}),
  items: statuses.map((status, index) => ({ itemId: `i${index}`, title: `item ${index}`, status })),
})

function setup(options: {
  lists?: readonly ActiveTaskList[]
  planId?: string
  emitEvent?: (type: string, payload: unknown) => void
}) {
  const emitEvent = vi.fn(options.emitEvent ?? (() => {}))
  const progress = createTaskListProgress({
    run: () => ({ emitEvent }),
    activePlan: () =>
      options.planId === undefined
        ? undefined
        : {
            planId: options.planId,
            goal: 'Ship it',
            steps: [{ id: 'i0', title: 'one' }],
          },
  })
  progress.replace(options.lists ?? [])
  return { progress, emitEvent }
}

const start = (toolCallId: string, name: string) => [
  ev('tool.requested', { toolCallId, name, input: {} }),
  ev('tool.started', { toolCallId }),
]

describe('task list progress', () => {
  it('keeps a mirror: create ignores duplicates, revise keeps status and note', () => {
    const { progress } = setup({})
    progress.create(list('tl1', ['pending']))
    progress.update('tl1', 'i0', 'in_progress', 'working')
    progress.create(list('tl1', ['pending']))
    expect(progress.all()).toHaveLength(1)

    progress.revise('tl1', [
      { itemId: 'i0', title: 'renamed' },
      { itemId: 'i1', title: 'new' },
    ])
    expect(progress.all()[0]?.items).toEqual([
      { itemId: 'i0', title: 'renamed', status: 'in_progress', note: 'working' },
      { itemId: 'i1', title: 'new', status: 'pending' },
    ])
  })

  it('allows only one in-progress item per list', () => {
    const { progress } = setup({ lists: [list('tl1', ['in_progress', 'pending'])] })
    progress.update('tl1', 'i1', 'in_progress', undefined)
    expect(progress.all()[0]?.items.map((item) => item.status)).toEqual(['pending', 'in_progress'])

    progress.update('tl1', 'i1', 'done', undefined)
    expect(progress.all()[0]?.items.map((item) => item.status)).toEqual(['pending', 'done'])
  })

  it('marks the first pending item in progress when a work tool starts', () => {
    const { progress, emitEvent } = setup({ lists: [list('tl1', ['done', 'pending'])] })
    progress.handleEvent(ev('tool.requested', { toolCallId: 'c1', name: 'run_command', input: {} }))
    expect(emitEvent).not.toHaveBeenCalled()
    // 请求本身不触发，真正开始执行才推进。
    progress.handleEvent(ev('tool.started', { toolCallId: 'c1' }))
    expect(emitEvent).toHaveBeenCalledWith('tasklist.item.updated', {
      listId: 'tl1',
      itemId: 'i1',
      status: 'in_progress',
    })
    expect(progress.all()[0]?.items[1]?.status).toBe('in_progress')

    // 已有进行中项时不重复标记。
    progress.handleEvent(ev('tool.requested', { toolCallId: 'c2', name: 'echo', input: {} }))
    progress.handleEvent(ev('tool.started', { toolCallId: 'c2' }))
    expect(emitEvent).toHaveBeenCalledTimes(1)
  })

  it('does not advance for list, plan, question or memory tools', () => {
    for (const name of [
      'create_task_list',
      'update_task_item',
      'update_plan_step',
      'revise_plan_steps',
      'propose_plan',
      'ask_user',
      'remember',
      'forget',
      'update_memory',
      'recall',
    ]) {
      const { progress, emitEvent } = setup({ lists: [list('tl1', ['pending'])] })
      for (const event of start('c1', name)) progress.handleEvent(event)
      expect(emitEvent, name).not.toHaveBeenCalled()
    }
  })

  it('prefers the active plan list, then the newest unfinished ad-hoc list', () => {
    const planCase = setup({
      planId: 'pl1',
      lists: [list('plan-pl1', ['pending'], 'plan', 'pl1'), list('tl2', ['pending'])],
    })
    planCase.progress.handleEvent(
      ev('tool.requested', { toolCallId: 'c1', name: 'echo', input: {} }),
    )
    planCase.progress.handleEvent(ev('tool.started', { toolCallId: 'c1' }))
    expect(planCase.emitEvent).toHaveBeenCalledWith('tasklist.item.updated', {
      listId: 'plan-pl1',
      itemId: 'i0',
      status: 'in_progress',
    })

    const adHoc = setup({
      lists: [list('old', ['pending']), list('done', ['done']), list('new', ['pending'])],
    })
    adHoc.progress.handleEvent(ev('tool.requested', { toolCallId: 'c1', name: 'echo', input: {} }))
    adHoc.progress.handleEvent(ev('tool.started', { toolCallId: 'c1' }))
    expect(adHoc.emitEvent).toHaveBeenCalledWith('tasklist.item.updated', {
      listId: 'new',
      itemId: 'i0',
      status: 'in_progress',
    })
  })

  it('does nothing without a run, a list, or pending items', () => {
    const progress = createTaskListProgress({ run: () => undefined, activePlan: () => undefined })
    progress.replace([list('tl1', ['pending'])])
    for (const event of start('c1', 'echo')) progress.handleEvent(event)

    const empty = setup({ lists: [list('tl1', ['done', 'skipped'])] })
    for (const event of start('c1', 'echo')) empty.progress.handleEvent(event)
    expect(empty.emitEvent).not.toHaveBeenCalled()

    const none = setup({ lists: [] })
    for (const event of start('c1', 'echo')) none.progress.handleEvent(event)
    expect(none.emitEvent).not.toHaveBeenCalled()
  })

  it('forgets requested tools on completion and between turns', () => {
    const { progress, emitEvent } = setup({ lists: [list('tl1', ['pending', 'pending'])] })
    progress.handleEvent(ev('tool.requested', { toolCallId: 'c1', name: 'echo', input: {} }))
    progress.handleEvent(ev('tool.cancelled', { toolCallId: 'c1', reason: 'user' }))
    progress.handleEvent(ev('tool.started', { toolCallId: 'c1' }))
    expect(emitEvent).not.toHaveBeenCalled()

    progress.handleEvent(ev('tool.requested', { toolCallId: 'c2', name: 'echo', input: {} }))
    progress.handleEvent(ev('turn.completed', { durationMs: 1 }))
    progress.handleEvent(ev('tool.started', { toolCallId: 'c2' }))
    expect(emitEvent).not.toHaveBeenCalled()
  })
})
