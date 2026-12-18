import { describe, expect, it, vi } from 'vitest'
import {
  RpcError,
  type EventEnvelope,
  type SessionMessage,
  type SessionSummary,
} from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { unreadMessageCount } from './messages-slice.js'

const message = (overrides: Partial<SessionMessage> = {}): SessionMessage => ({
  messageId: 'msg-1',
  fromSessionId: 's1',
  toSessionId: 's2',
  kind: 'request',
  title: '帮我修一下',
  content: '请修复 src/a.ts',
  status: 'unread',
  createdAt: 100,
  ...overrides,
})

function fakeApi(handlers: Record<string, (params: never) => unknown> = {}) {
  const listeners = new Set<(data: { sessionId: string; events: EventEnvelope[] }) => void>()
  const calls: [string, unknown][] = []
  const api = {
    ready: () => Promise.resolve(),
    request: vi.fn(async (method: string, params: unknown) => {
      calls.push([method, params])
      const handler = handlers[method]
      if (!handler) return {}
      return handler(params as never)
    }),
    on: (name: string, listener: (data: never) => void) => {
      if (name === 'session.events') {
        listeners.add(
          listener as unknown as (data: { sessionId: string; events: EventEnvelope[] }) => void,
        )
      }
      return () => undefined
    },
  } as unknown as MainApi
  return {
    api,
    calls,
    emit: (sessionId: string, events: EventEnvelope[]) =>
      listeners.forEach((listener) => listener({ sessionId, events })),
    listenerCount: () => listeners.size,
  }
}

describe('session store: cross-session messages (ADR-0067)', () => {
  it('loads inbox and sent lists and caches them by session', async () => {
    const incoming = message({ toSessionId: 's1', fromSessionId: 's2' })
    const outgoing = message({ messageId: 'msg-2', fromSessionId: 's1', toSessionId: 's2' })
    const { api, calls } = fakeApi({
      'session.message.list': () => ({ inbox: [incoming], sent: [outgoing] }),
    })
    const store = createSessionStore(api)
    const result = await store.getState().listMessages('s1', { status: 'unread', limit: 5 })
    expect(result).toEqual({ inbox: [incoming], sent: [outgoing] })
    expect(calls).toContainEqual([
      'session.message.list',
      { sessionId: 's1', status: 'unread', limit: 5 },
    ])
    expect(store.getState().messages['s1']).toEqual({ inbox: [incoming], sent: [outgoing] })
    expect(store.getState().error).toBeUndefined()
    store.getState().dispose()
  })

  it('returns undefined without a global error when listing fails', async () => {
    const { api } = fakeApi({
      'session.message.list': () => {
        throw new RpcError('rpc.internal')
      },
    })
    const store = createSessionStore(api)
    await expect(store.getState().listMessages('s1')).resolves.toBeUndefined()
    expect(store.getState().error).toBeUndefined()
    store.getState().dispose()
  })

  it('tolerates a response without arrays from older or stub APIs', async () => {
    const { api } = fakeApi({ 'session.message.list': () => ({}) })
    const store = createSessionStore(api)
    await expect(store.getState().listMessages('s1')).resolves.toEqual({ inbox: [], sent: [] })
    expect(unreadMessageCount({ s1: { inbox: undefined as never, sent: [] } }, 's1')).toBe(0)
    store.getState().dispose()
  })

  it('sends a trimmed message and prepends it to the sent list', async () => {
    const sent = message({ messageId: 'msg-new', fromSessionId: 's1', toSessionId: 's2' })
    const older = message({ messageId: 'msg-old', fromSessionId: 's1', toSessionId: 's2' })
    const { api, calls } = fakeApi({
      'session.message.list': () => ({ inbox: [], sent: [older] }),
      'session.message.send': () => ({ message: sent }),
    })
    const store = createSessionStore(api)
    await store.getState().listMessages('s1')
    const outcome = await store.getState().sendMessage({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      title: '  帮我修一下  ',
      content: '  请修复 src/a.ts  ',
      replyToMessageId: 'msg-0',
    })
    expect(outcome).toEqual({ ok: true, result: sent })
    expect(calls).toContainEqual([
      'session.message.send',
      {
        fromSessionId: 's1',
        toSessionId: 's2',
        kind: 'request',
        title: '帮我修一下',
        content: '请修复 src/a.ts',
        replyToMessageId: 'msg-0',
      },
    ])
    expect(store.getState().messages['s1']?.sent.map((item) => item.messageId)).toEqual([
      'msg-new',
      'msg-old',
    ])
    store.getState().dispose()
  })

  it('omits blank titles and returns failure outcomes without touching the global error', async () => {
    const sent = message({ messageId: 'msg-new' })
    const { api, calls } = fakeApi({
      'session.message.send': (params: { toSessionId: string }) => {
        if (params.toSessionId === 's9') throw new RpcError('session_message.cross_project')
        return { message: sent }
      },
    })
    const store = createSessionStore(api)
    const failure = await store.getState().sendMessage({
      fromSessionId: 's1',
      toSessionId: 's9',
      kind: 'note',
      title: '   ',
      content: '你好',
    })
    expect(failure).toMatchObject({ ok: false, error: { code: 'session_message.cross_project' } })
    expect(store.getState().error).toBeUndefined()

    await store.getState().sendMessage({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'note',
      title: '   ',
      content: '你好',
    })
    expect(calls.at(-1)).toEqual([
      'session.message.send',
      { fromSessionId: 's1', toSessionId: 's2', kind: 'note', content: '你好' },
    ])
    await store.getState().sendMessage({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'note',
      content: '没有标题',
    })
    expect(calls.at(-1)).toEqual([
      'session.message.send',
      { fromSessionId: 's1', toSessionId: 's2', kind: 'note', content: '没有标题' },
    ])
    expect(store.getState().messages['s1']?.sent).toHaveLength(2)
    store.getState().dispose()
  })

  it('marks a message read and updates the cached inbox', async () => {
    const unread = message({ toSessionId: 's1', fromSessionId: 's2' })
    const other = message({ messageId: 'msg-2', toSessionId: 's1', fromSessionId: 's3' })
    const read = { ...unread, status: 'read' as const, readAt: 200 }
    const { api, calls } = fakeApi({
      'session.message.list': () => ({ inbox: [unread, other], sent: [] }),
      'session.message.read': () => ({ message: read }),
    })
    const store = createSessionStore(api)
    await store.getState().listMessages('s1')
    await expect(store.getState().markMessageRead('s1', 'msg-1')).resolves.toBe(true)
    expect(calls).toContainEqual(['session.message.read', { sessionId: 's1', messageId: 'msg-1' }])
    expect(store.getState().messages['s1']?.inbox).toEqual([read, other])

    // 未知会话（还没有缓存）与失败都返回 false / 不崩溃。
    await expect(store.getState().markMessageRead('s-missing', 'msg-1')).resolves.toBe(true)
    const failing = fakeApi({
      'session.message.read': () => {
        throw new RpcError('session_message.not_found')
      },
    }).api
    const failingStore = createSessionStore(failing)
    await expect(failingStore.getState().markMessageRead('s1', 'msg-1')).resolves.toBe(false)
    failingStore.getState().dispose()
    store.getState().dispose()
  })

  it('toggles auto-handling through the API and updates the cached session summary', async () => {
    const summary = (sessionId: string): SessionSummary => ({
      sessionId,
      title: sessionId,
      projectPath: '/work',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    })
    const { api, calls } = fakeApi({
      'session.list': () => ({ sessions: [summary('s1'), summary('s2')] }),
      'session.setAutoHandleInbox': () => ({}),
    })
    const store = createSessionStore(api)
    await store.getState().refreshSessions()
    await expect(store.getState().setAutoHandleInbox('s1', true)).resolves.toBe(true)
    expect(calls).toContainEqual(['session.setAutoHandleInbox', { sessionId: 's1', enabled: true }])
    expect(store.getState().sessions.find((item) => item.sessionId === 's1')?.autoHandleInbox).toBe(
      true,
    )
    expect(
      store.getState().sessions.find((item) => item.sessionId === 's2')?.autoHandleInbox,
    ).toBeUndefined()
    await store.getState().setAutoHandleInbox('s1', false)
    expect(store.getState().sessions.find((item) => item.sessionId === 's1')?.autoHandleInbox).toBe(
      false,
    )
    store.getState().dispose()

    const failing = fakeApi({
      'session.setAutoHandleInbox': () => {
        throw new RpcError('storage.not_found')
      },
    }).api
    const failingStore = createSessionStore(failing)
    await expect(failingStore.getState().setAutoHandleInbox('s1', true)).resolves.toBe(false)
    failingStore.getState().dispose()
  })

  it('counts unread messages and refreshes on session.message.* events', async () => {
    const unread = message({ toSessionId: 's1', fromSessionId: 's2' })
    const read = { ...unread, messageId: 'msg-2', status: 'read' as const, readAt: 5 }
    const { api, emit, listenerCount } = fakeApi({
      'session.message.list': () => ({ inbox: [unread, read], sent: [] }),
      'session.create': () => ({ sessionId: 's1' }),
      'session.list': () => ({ sessions: [] }),
      'session.subscribe': () => ({ events: [], lastSeq: 0 }),
    })
    const store = createSessionStore(api)
    expect(unreadMessageCount(undefined, 's1')).toBe(0)
    expect(unreadMessageCount({}, 's1')).toBe(0)
    await store.getState().createSession('/work', 'Demo')
    await store.getState().listMessages('s1')
    expect(unreadMessageCount(store.getState().messages, 's1')).toBe(1)
    expect(unreadMessageCount(store.getState().messages, 's2')).toBe(0)

    expect(listenerCount()).toBe(1)
    const before = (api.request as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    emit('s1', [
      {
        v: 1,
        seq: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 10,
        type: 'session.message.received',
        payload: { messageId: 'msg-3', fromSessionId: 's2', kind: 'note', content: '你好' },
      } as EventEnvelope,
    ])
    await vi.waitFor(() =>
      expect(
        (api.request as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
      ).toBeGreaterThan(before),
    )
    store.getState().dispose()
  })
})
