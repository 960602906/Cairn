import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './event-service.js'
import { createSessionMessageService } from './session-message-service.js'

describe('SessionMessageService', () => {
  let storage: ReturnType<typeof createMemoryStorage>
  let events: ReturnType<typeof createSessionEventService>
  let service: ReturnType<typeof createSessionMessageService>

  beforeEach(() => {
    storage = createMemoryStorage({ now: () => 1_000 })
    events = createSessionEventService({ storage })
    service = createSessionMessageService({ storage, events, now: () => 1_000 })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话一',
    })
    storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话二',
    })
  })

  it('sends a message and publishes sent/received events', () => {
    const { message } = service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      title: '帮我修一下',
      content: '请修复 src/a.ts',
    })
    expect(message).toMatchObject({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      title: '帮我修一下',
      content: '请修复 src/a.ts',
      status: 'unread',
      createdAt: 1_000,
    })

    expect(events.readAfter('s1', 0).map((event) => event.type)).toEqual(['session.message.sent'])
    expect(events.readAfter('s2', 0).map((event) => event.type)).toEqual([
      'session.message.received',
    ])
    expect(service.list({ sessionId: 's2' }).inbox.map((item) => item.messageId)).toEqual([
      message.messageId,
    ])
    expect(service.list({ sessionId: 's1' }).sent.map((item) => item.messageId)).toEqual([
      message.messageId,
    ])
  })

  it('rejects self-send, cross-project and missing or archived targets', () => {
    expect(() =>
      service.send({
        fromSessionId: 's1',
        toSessionId: 's1',
        kind: 'note',
        content: '自言自语',
      }),
    ).toThrowError(expect.objectContaining({ code: 'session_message.self_send' }))

    storage.projects.create({ projectId: 'p2', name: 'Other', path: '/work/other' })
    storage.sessions.create({
      sessionId: 's3',
      projectId: 'p2',
      workspacePath: '/work/other',
      title: '其他项目',
    })
    expect(() =>
      service.send({ fromSessionId: 's1', toSessionId: 's3', kind: 'note', content: '跨项目' }),
    ).toThrowError(expect.objectContaining({ code: 'session_message.cross_project' }))

    expect(() =>
      service.send({
        fromSessionId: 's1',
        toSessionId: 'missing',
        kind: 'note',
        content: '没这人',
      }),
    ).toThrowError(expect.objectContaining({ code: 'session_message.target_not_found' }))

    storage.sessions.archive('s2')
    expect(() =>
      service.send({ fromSessionId: 's1', toSessionId: 's2', kind: 'note', content: '归档了' }),
    ).toThrowError(expect.objectContaining({ code: 'session_message.target_not_found' }))
  })

  it('marks an inbox message read once and publishes the read event', () => {
    const { message } = service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: '读一下',
    })
    const read = service.markRead({ sessionId: 's2', messageId: message.messageId })
    expect(read.message).toMatchObject({ status: 'read', readAt: 1_000 })
    expect(events.readAfter('s2', 0).map((event) => event.type)).toEqual([
      'session.message.received',
      'session.message.read',
    ])
    // 重复标记不改变 readAt。
    expect(service.markRead({ sessionId: 's2', messageId: message.messageId }).message).toEqual(
      read.message,
    )
    expect(service.list({ sessionId: 's2', status: 'read' }).inbox).toHaveLength(1)
    expect(service.list({ sessionId: 's2', status: 'unread' }).inbox).toHaveLength(0)
  })

  it('only lets the receiving session mark a message as read', () => {
    const { message } = service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'note',
      content: '只给 s2',
    })
    expect(() => service.markRead({ sessionId: 's1', messageId: message.messageId })).toThrowError(
      expect.objectContaining({ code: 'session_message.not_found' }),
    )
    expect(() => service.markRead({ sessionId: 's2', messageId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'session_message.not_found' }),
    )
  })
})
