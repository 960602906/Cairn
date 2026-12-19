// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDiffCommentsStore,
  DIFF_COMMENTS_MAX_AGE_MS,
  DIFF_COMMENTS_STORAGE_PREFIX,
  EMPTY_DIFF_COMMENTS,
  useDiffCardComments,
  useFileDiffComments,
  useSessionDiffComments,
} from './diff-comments-store.js'

describe('diff-comments-store', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('adds, updates, deletes, and isolates comments across sessions and files', () => {
    let clock = 10_000
    let seq = 0
    const store = createDiffCommentsStore({
      now: () => clock,
      nextId: () => `id-${++seq}`,
    })

    const c1 = store.getState().addComment({
      sessionId: 's1',
      path: 'src/a.ts',
      source: 'session-change',
      side: 'new',
      startLine: 10,
      endLine: 8,
      codeSnippet: 'const a = 1',
      body: '  请改名  ',
    })
    expect(c1).toMatchObject({
      id: 'id-1',
      startLine: 8,
      endLine: 10,
      body: '请改名',
    })

    const c2 = store.getState().addComment({
      sessionId: 's1',
      path: 'src/b.ts',
      source: 'change-set',
      changeSetId: 'cs-1',
      agentLabel: 'Worker',
      side: 'old',
      startLine: 3,
      endLine: 3,
      codeSnippet: 'old()',
      body: '保留旧逻辑',
    })
    expect(c2?.changeSetId).toBe('cs-1')

    // Referential stability: modifying file A does not change file B array reference.
    const refB = store.getState().bySession['s1']?.['src/b.ts']
    clock = 20_000
    expect(store.getState().updateComment('s1', 'src/a.ts', 'id-1', '已更新意见')).toBe(true)
    expect(store.getState().bySession['s1']?.['src/b.ts']).toBe(refB)
    expect(store.getState().bySession['s1']?.['src/a.ts']?.[0]?.body).toBe('已更新意见')
    expect(store.getState().bySession['s1']?.['src/a.ts']?.[0]?.updatedAt).toBe(20_000)

    // Session isolation
    expect(store.getState().getSessionComments('s2')).toEqual([])
    expect(store.getState().getSessionComments('s1')).toHaveLength(2)

    // Delete single comment removes empty path key and keeps remaining files
    expect(store.getState().deleteComment('s1', 'src/a.ts', 'id-1')).toBe(true)
    expect(store.getState().bySession['s1']?.['src/a.ts']).toBeUndefined()
    expect(store.getState().getSessionComments('s1')).toHaveLength(1)

    // Deleting last comment cleans up session entry and localStorage
    expect(store.getState().deleteComment('s1', 'src/b.ts', 'id-2')).toBe(true)
    expect(store.getState().bySession['s1']).toBeUndefined()
    expect(localStorage.getItem(`${DIFF_COMMENTS_STORAGE_PREFIX}s1`)).toBeNull()
  })

  it('rejects invalid inputs on add/update/delete cleanly', () => {
    const store = createDiffCommentsStore()
    expect(
      store.getState().addComment({
        sessionId: 's1',
        path: 'src/a.ts',
        source: 'session-change',
        side: 'new',
        startLine: 0,
        endLine: 1,
        codeSnippet: '',
        body: 'bad line',
      }),
    ).toBeUndefined()
    expect(
      store.getState().addComment({
        sessionId: 's1',
        path: 'src/a.ts',
        source: 'session-change',
        side: 'new',
        startLine: 1,
        endLine: 1,
        codeSnippet: '',
        body: '   ',
      }),
    ).toBeUndefined()
    expect(store.getState().updateComment('s1', 'src/a.ts', 'missing', 'x')).toBe(false)
    expect(store.getState().updateComment('s1', 'src/a.ts', 'missing', '   ')).toBe(false)
    expect(store.getState().deleteComment('s1', 'src/a.ts', 'missing')).toBe(false)
  })

  it('persists to localStorage, restores across store instances, and expires after 30 days', () => {
    const t0 = 1_000_000
    const store1 = createDiffCommentsStore({ now: () => t0 })
    store1.getState().addComment({
      sessionId: 's-persist',
      path: 'src/x.ts',
      source: 'session-change',
      side: 'new',
      startLine: 2,
      endLine: 2,
      codeSnippet: 'x()',
      body: '持久化测试',
    })

    // Fresh store within TTL restores the comment
    const store2 = createDiffCommentsStore({ now: () => t0 + DIFF_COMMENTS_MAX_AGE_MS - 1 })
    expect(store2.getState().getSessionComments('s-persist')).toHaveLength(1)

    // Fresh store past 30-day TTL drops expired draft and removes key
    const store3 = createDiffCommentsStore({ now: () => t0 + DIFF_COMMENTS_MAX_AGE_MS + 1 })
    expect(store3.getState().getSessionComments('s-persist')).toEqual([])
    expect(localStorage.getItem(`${DIFF_COMMENTS_STORAGE_PREFIX}s-persist`)).toBeNull()
  })

  it('handles corrupt localStorage payloads and storage errors gracefully', () => {
    localStorage.setItem(`${DIFF_COMMENTS_STORAGE_PREFIX}bad-json`, '{not-json')
    localStorage.setItem(`${DIFF_COMMENTS_STORAGE_PREFIX}bad-shape`, '123')
    localStorage.setItem(
      `${DIFF_COMMENTS_STORAGE_PREFIX}bad-items`,
      JSON.stringify({
        savedAt: Date.now(),
        comments: [
          null,
          { id: '', sessionId: 'bad-items' },
          { id: '1', sessionId: 'other-session' },
          { id: '2', sessionId: 'bad-items', path: '' },
          { id: '3', sessionId: 'bad-items', path: 'a.ts', source: 'invalid' },
          { id: '4', sessionId: 'bad-items', path: 'a.ts', source: 'session-change', side: 'x' },
          {
            id: '5',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 0,
            endLine: 1,
          },
          {
            id: '6',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 1,
            endLine: 1,
            codeSnippet: 123,
          },
          {
            id: '7',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 1,
            endLine: 1,
            codeSnippet: '',
            body: '   ',
          },
          {
            id: '8',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 1,
            endLine: 1,
            codeSnippet: '',
            body: 'ok',
            createdAt: 'bad',
          },
          {
            id: '9',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 1,
            endLine: 1,
            codeSnippet: '',
            body: 'ok',
            createdAt: 1,
            updatedAt: Number.NaN,
          },
          {
            id: '10',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 1,
            endLine: 1,
            codeSnippet: '',
            body: 'ok',
            createdAt: 1,
            updatedAt: 1,
            changeSetId: 123,
          },
          {
            id: '11',
            sessionId: 'bad-items',
            path: 'a.ts',
            source: 'session-change',
            side: 'new',
            startLine: 1,
            endLine: 1,
            codeSnippet: '',
            body: 'ok',
            createdAt: 1,
            updatedAt: 1,
            agentLabel: 123,
          },
        ],
      }),
    )

    const store = createDiffCommentsStore()
    expect(store.getState().getSessionComments('bad-json')).toEqual([])
    expect(store.getState().getSessionComments('bad-shape')).toEqual([])
    expect(store.getState().getSessionComments('bad-items')).toEqual([])

    // Throwing localStorage degrades to in-memory state cleanly
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied')
    })

    const memStore = createDiffCommentsStore()
    expect(
      memStore.getState().addComment({
        sessionId: 's-mem',
        path: 'a.ts',
        source: 'session-change',
        side: 'new',
        startLine: 1,
        endLine: 1,
        codeSnippet: '',
        body: '内存态可用',
      }),
    ).toBeDefined()
    expect(memStore.getState().getSessionComments('s-mem')).toHaveLength(1)
    memStore.getState().clearSessionComments('s-mem')
    expect(memStore.getState().getSessionComments('s-mem')).toEqual([])
  })

  it('supports clearFileComments, clearSessionComments, and reset', () => {
    const store = createDiffCommentsStore()
    store.getState().addComment({
      sessionId: 's1',
      path: 'a.ts',
      source: 'session-change',
      side: 'new',
      startLine: 1,
      endLine: 1,
      codeSnippet: '',
      body: 'a1',
    })
    store.getState().addComment({
      sessionId: 's1',
      path: 'a.ts',
      source: 'session-change',
      side: 'new',
      startLine: 2,
      endLine: 2,
      codeSnippet: '',
      body: 'a2',
    })
    store.getState().addComment({
      sessionId: 's1',
      path: 'b.ts',
      source: 'session-change',
      side: 'new',
      startLine: 1,
      endLine: 1,
      codeSnippet: '',
      body: 'b1',
    })

    // Deleting one of two comments on a.ts keeps the other
    const firstId = store.getState().bySession['s1']!['a.ts']![0]!.id
    expect(store.getState().deleteComment('s1', 'a.ts', firstId)).toBe(true)
    expect(store.getState().bySession['s1']?.['a.ts']).toHaveLength(1)

    // clearFileComments on missing file is a no-op
    store.getState().clearFileComments('s1', 'missing.ts')
    store.getState().clearFileComments('s1', 'a.ts')
    expect(store.getState().bySession['s1']?.['a.ts']).toBeUndefined()
    expect(store.getState().bySession['s1']?.['b.ts']).toHaveLength(1)

    // Clearing last file cleans up session
    store.getState().clearFileComments('s1', 'b.ts')
    expect(store.getState().bySession['s1']).toBeUndefined()

    // clearSessionComments on empty session is a no-op
    store.getState().clearSessionComments('s1')
    store.getState().reset()
    expect(store.getState().loadedSessions).toEqual({})
  })

  it('provides React hooks that subscribe cleanly without leaking updates across files', () => {
    const store = createDiffCommentsStore()
    const fileA = renderHook(() => useFileDiffComments('s1', 'a.ts', store))
    const fileB = renderHook(() => useFileDiffComments('s1', 'b.ts', store))
    const all = renderHook(() => useSessionDiffComments('s1', store))

    expect(fileA.result.current).toBe(EMPTY_DIFF_COMMENTS)
    expect(fileB.result.current).toBe(EMPTY_DIFF_COMMENTS)
    expect(all.result.current).toEqual([])

    act(() => {
      store.getState().addComment({
        sessionId: 's1',
        path: 'a.ts',
        source: 'session-change',
        side: 'new',
        startLine: 4,
        endLine: 4,
        codeSnippet: 'code',
        body: 'hook test',
      })
    })

    expect(fileA.result.current).toHaveLength(1)
    expect(fileB.result.current).toBe(EMPTY_DIFF_COMMENTS)
    expect(all.result.current).toHaveLength(1)
  })

  it('exposes useDiffCardComments with undefined for empty sessionId and full CRUD callbacks', () => {
    const store = createDiffCommentsStore()
    const empty = renderHook(() =>
      useDiffCardComments('', 'a.ts', { source: 'session-change' }, store),
    )
    expect(empty.result.current).toBeUndefined()

    const wired = renderHook(() =>
      useDiffCardComments(
        's1',
        'src/a.ts',
        { source: 'change-set', changeSetId: 'cs-9', agentLabel: 'Reviewer' },
        store,
      ),
    )
    expect(wired.result.current?.comments).toEqual([])

    act(() => {
      wired.result.current!.onAdd({ side: 'new', startLine: 2, endLine: 3 }, 'code', 'init')
    })
    expect(wired.result.current?.comments).toHaveLength(1)
    const id = wired.result.current!.comments[0]!.id
    expect(wired.result.current!.comments[0]).toMatchObject({
      source: 'change-set',
      changeSetId: 'cs-9',
      agentLabel: 'Reviewer',
    })

    act(() => {
      wired.result.current!.onUpdate(id, 'edited')
    })
    expect(wired.result.current?.comments[0]?.body).toBe('edited')

    act(() => {
      wired.result.current!.onDelete(id)
    })
    expect(wired.result.current?.comments).toEqual([])
  })
})
