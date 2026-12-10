import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, encodeSessionView, SESSION_VIEW_VERSION } from '@cairn/core'
import type { SessionViewSnapshotStore } from '@cairn/storage'
import { createSessionViewSnapshotCache } from './session-view-snapshot-cache.js'

const store = () => {
  const records = new Map<
    string,
    { sessionId: string; seq: number; version: number; payload: string; createdAt: number }
  >()
  const api: SessionViewSnapshotStore = {
    get: vi.fn((sessionId: string) => records.get(sessionId)),
    save: vi.fn((input) => {
      const record = { ...input, createdAt: 1 }
      records.set(input.sessionId, record)
      return record
    }),
    delete: vi.fn((sessionId: string) => {
      records.delete(sessionId)
    }),
  }
  return { api, records }
}

afterEach(() => vi.useRealTimers())

describe('session view snapshot cache', () => {
  it('writes only when idle, with a live view and 200 new events', () => {
    vi.useFakeTimers()
    const { api } = store()
    const views = new Map<string, ReturnType<typeof createSessionView>>()
    const busy = new Set<string>()
    const cache = createSessionViewSnapshotCache({
      storage: { sessionViewSnapshots: api },
      views,
      isBusy: (sessionId) => busy.has(sessionId),
    })
    cache.schedule('missing')
    vi.advanceTimersByTime(1_000)
    expect(api.save).not.toHaveBeenCalled()

    const short = createSessionView('s1')
    views.set('s1', { ...short, lastSeq: 10 })
    cache.schedule('s1')
    vi.advanceTimersByTime(1_000)
    expect(api.save).not.toHaveBeenCalled()

    const long = { ...createSessionView('s1'), lastSeq: 250 }
    views.set('s1', long)
    busy.add('s1')
    cache.schedule('s1')
    vi.advanceTimersByTime(1_000)
    expect(api.save).not.toHaveBeenCalled()

    busy.delete('s1')
    cache.schedule('s1')
    vi.advanceTimersByTime(1_000)
    expect(api.save).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', seq: 250, version: SESSION_VIEW_VERSION }),
    )
  })

  it('loads valid snapshots and deletes broken ones', () => {
    const { api, records } = store()
    const views = new Map<string, ReturnType<typeof createSessionView>>()
    const onError = vi.fn()
    const cache = createSessionViewSnapshotCache({
      storage: { sessionViewSnapshots: api },
      views,
      isBusy: () => false,
      onError,
    })
    const view = { ...createSessionView('s1'), lastSeq: 3 }
    records.set('s1', {
      sessionId: 's1',
      seq: 3,
      version: SESSION_VIEW_VERSION,
      payload: encodeSessionView(view),
      createdAt: 1,
    })
    expect(cache.load('s1')).toEqual(view)

    records.set('s1', { ...records.get('s1')!, payload: '{' })
    expect(cache.load('s1')).toBeUndefined()
    expect(api.delete).toHaveBeenCalledWith('s1')
    expect(onError).not.toHaveBeenCalled()
  })

  it('keeps working when the store throws', () => {
    const onError = vi.fn()
    const api: SessionViewSnapshotStore = {
      get: vi.fn(() => {
        throw new Error('read')
      }),
      save: vi.fn(() => {
        throw new Error('write')
      }),
      delete: vi.fn(() => {
        throw new Error('delete')
      }),
    }
    const views = new Map<string, ReturnType<typeof createSessionView>>()
    views.set('s1', { ...createSessionView('s1'), lastSeq: 300 })
    const cache = createSessionViewSnapshotCache({
      storage: { sessionViewSnapshots: api },
      views,
      isBusy: () => false,
      onError,
    })
    expect(cache.load('s1')).toBeUndefined()
    cache.invalidate('s1')
    expect(onError).toHaveBeenCalled()
    // 读取失败后 previousSeq 视为 0，仍尝试写入（写入失败也只报告）。
    vi.useFakeTimers()
    cache.schedule('s1')
    vi.advanceTimersByTime(1_000)
    expect(onError).toHaveBeenCalledTimes(4)
  })
})
