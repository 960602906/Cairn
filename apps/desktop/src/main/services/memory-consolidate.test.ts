import { createMemoryStorage } from '@cairn/storage'
import { describe, expect, it, vi } from 'vitest'
import { runMemoryConsolidation } from './memory-consolidate.js'

describe('runMemoryConsolidation', () => {
  it('uses the entry session for merge events when no session is provided', () => {
    let now = 1_000
    const storage = createMemoryStorage({ now: () => now })
    storage.projects.create({ projectId: 'p1', name: 'P', path: '/work/p' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/p',
      title: 's1',
    })
    storage.memories.create({
      memoryId: 'a',
      scope: 'session',
      sessionId: 's1',
      content: '提交信息用中文',
      importance: 0.5,
    })
    now = 2_000
    storage.memories.create({
      memoryId: 'b',
      scope: 'session',
      sessionId: 's1',
      content: '提交信息用中文。',
      importance: 0.5,
    })
    const publish = vi.fn(() => [])
    const result = runMemoryConsolidation({
      memories: storage.memories,
      events: { publish },
      now: 2_000,
    })
    expect(result.merged).toBe(1)
    expect(publish).toHaveBeenCalledWith([
      expect.objectContaining({ sessionId: 's1', runId: 's1', type: 'memory.merged' }),
    ])
  })

  it('skips decay when rounding leaves importance unchanged', () => {
    let now = 1_000
    const storage = createMemoryStorage({ now: () => now })
    storage.memories.create({
      memoryId: 'd',
      scope: 'global',
      content: '接近最低权重',
      importance: 0.11,
    })
    now += 100 * 24 * 60 * 60 * 1000
    const result = runMemoryConsolidation({
      memories: storage.memories,
      events: { publish: vi.fn() },
      now,
      decayStep: 0.001,
    })
    expect(result.decayed).toBe(0)
    expect(storage.memories.get('d')?.importance).toBe(0.11)
  })
})
