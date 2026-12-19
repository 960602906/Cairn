import { describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './services/event-service.js'
import { createStartupMessages } from './startup-messages.js'

function harness() {
  const storage = createMemoryStorage({ now: () => 1_000 })
  const events = createSessionEventService({ storage })
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work' })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: '/work',
    title: '会话一',
  })
  storage.sessions.create({
    sessionId: 's2',
    projectId: 'p1',
    workspacePath: '/work',
    title: '会话二',
  })
  storage.sessions.setAutoHandleInbox('s2', true)
  const messages = createStartupMessages({ storage, events })
  return { storage, events, messages }
}

describe('createStartupMessages', () => {
  it('only stores messages until the auto-handle hook is attached', () => {
    const { storage, messages } = harness()
    const sent = messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: '在接线之前',
    })
    expect(storage.messages.get(sent.message.messageId)?.status).toBe('unread')
  })

  it('auto-handles requests after attaching the session manager', () => {
    const { storage, events, messages } = harness()
    const promptScheduled = vi.fn(() => ({ messageId: 'm1' }))
    const onError = vi.fn()
    messages.attachAutoHandle({ isBusy: () => false, promptScheduled }, onError)
    const sent = messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      title: '请帮忙',
      content: '请修复 src/a.ts',
    })
    expect(promptScheduled).toHaveBeenCalledWith('s2', expect.stringContaining('请修复 src/a.ts'))
    expect(storage.messages.get(sent.message.messageId)?.status).toBe('read')
    expect(events.readAfter('s2', 0).map((event) => event.type)).toEqual([
      'session.message.received',
      'session.message.read',
    ])
    expect(onError).not.toHaveBeenCalled()
  })

  it('starts the unattended turn before marking read and keeps failed messages unread', () => {
    const { storage, messages } = harness()
    const order: string[] = []
    const onError = vi.fn()
    messages.attachAutoHandle(
      {
        isBusy: () => false,
        promptScheduled: (sessionId: string, text: string) => {
          order.push(`${sessionId}:${storage.messages.listInbox('s2', { status: 'read' }).length}`)
          if (text.includes('boom')) throw new Error('prompt failed')
          return { messageId: 'm1' }
        },
      },
      onError,
    )
    messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: '正常请求',
    })
    expect(order).toEqual(['s2:0'])
    expect(onError).not.toHaveBeenCalled()

    const failed = messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: 'boom',
    })
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'prompt failed' }))
    expect(storage.messages.get(failed.message.messageId)?.status).toBe('unread')
  })

  it('does not auto-handle notes or busy sessions', () => {
    const { messages } = harness()
    const promptScheduled = vi.fn(() => ({ messageId: 'm1' }))
    let busy = true
    messages.attachAutoHandle({ isBusy: () => busy, promptScheduled }, vi.fn())
    messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: '忙时发送',
    })
    messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'note',
      content: '通知不自动处理',
    })
    expect(promptScheduled).not.toHaveBeenCalled()
    busy = false
    messages.service.send({
      fromSessionId: 's1',
      toSessionId: 's2',
      kind: 'request',
      content: '空闲后发送',
    })
    expect(promptScheduled).toHaveBeenCalledTimes(1)
  })
})
