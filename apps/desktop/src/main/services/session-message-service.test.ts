import { beforeEach, describe, expect, it, vi } from 'vitest'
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
    expect(
      events.readAfter('s2', 0).filter((event) => event.type === 'session.message.read'),
    ).toHaveLength(1)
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

  it('keeps the title and reply target on the record and both events', () => {
    const { message } = service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      title: '帮我修一下',
      content: '请修复 src/a.ts',
      replyToMessageId: 'msg-0',
    })
    expect(message).toMatchObject({ title: '帮我修一下', replyToMessageId: 'msg-0' })
    expect(
      events.readAfter('s1', 0).find((event) => event.type === 'session.message.sent'),
    ).toMatchObject({
      payload: { title: '帮我修一下', replyToMessageId: 'msg-0' },
    })
    expect(
      events.readAfter('s2', 0).find((event) => event.type === 'session.message.received'),
    ).toMatchObject({ payload: { title: '帮我修一下', replyToMessageId: 'msg-0' } })
    expect(service.list({ sessionId: 's2', status: 'unread', limit: 1 }).inbox).toHaveLength(1)
    expect(service.list({ sessionId: 's1', status: 'unread', limit: 1 }).sent).toHaveLength(1)
  })

  it('delivers system messages without a sender session (ADR-0067 §6)', () => {
    const { message } = service.sendSystem({
      toSessionId: 's2',
      kind: 'request',
      title: 'Merge conflict in 1 file: src/a.ts',
      content: '请读取主工作区版本后重新编辑',
    })
    expect(message).toMatchObject({
      toSessionId: 's2',
      kind: 'request',
      title: 'Merge conflict in 1 file: src/a.ts',
      content: '请读取主工作区版本后重新编辑',
      status: 'unread',
    })
    expect(message.fromSessionId).toBeUndefined()
    expect(events.readAfter('s2', 0).map((event) => event.type)).toEqual([
      'session.message.received',
    ])
    expect(events.readAfter('s1', 0)).toEqual([])
    expect(events.readAfter('s2', 0)[0]?.payload).toMatchObject({
      messageId: message.messageId,
      kind: 'request',
      title: 'Merge conflict in 1 file: src/a.ts',
      content: '请读取主工作区版本后重新编辑',
    })
    expect(service.list({ sessionId: 's2' }).inbox).toHaveLength(1)
    expect(service.list({ sessionId: 's1' }).sent).toHaveLength(0)
    expect(service.markRead({ sessionId: 's2', messageId: message.messageId }).message.status).toBe(
      'read',
    )
  })

  it('notifies onMessage for system messages and rejects missing or archived targets', () => {
    const onMessage = vi.fn()
    const hooked = createSessionMessageService({ storage, events, now: () => 1_000, onMessage })
    hooked.sendSystem({ toSessionId: 's2', kind: 'request', content: '冲突报告' })
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ toSessionId: 's2', content: '冲突报告' }),
    )
    expect(() =>
      hooked.sendSystem({ toSessionId: 'missing', kind: 'note', content: '没有这个会话' }),
    ).toThrowError(expect.objectContaining({ code: 'session_message.target_not_found' }))
    storage.sessions.archive('s2')
    expect(() =>
      hooked.sendSystem({ toSessionId: 's2', kind: 'note', content: '归档了' }),
    ).toThrowError(expect.objectContaining({ code: 'session_message.target_not_found' }))
  })

  it('calls the onMessage hook after publishing events (ADR-0067)', () => {
    const storage = createMemoryStorage({ now: () => 1_000 })
    const eventService = createSessionEventService({ storage })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '一',
    })
    storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '二',
    })
    const seen: { type: string; events: number }[] = []
    const hook = createSessionMessageService({
      storage,
      events: eventService,
      now: () => 1_000,
      onMessage: (record) => {
        seen.push({
          type: record.kind,
          events: eventService.readAfter('s2', 0).length,
        })
      },
    })
    hook.send({ fromSessionId: 's1', toSessionId: 's2', kind: 'request', content: '你好' })
    expect(seen).toEqual([{ type: 'request', events: 1 }])
  })
})
