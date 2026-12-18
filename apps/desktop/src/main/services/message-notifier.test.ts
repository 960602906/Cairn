import { describe, expect, it, vi } from 'vitest'
import type { EventEnvelope } from '@cairn/protocol'
import { EventTypes } from '@cairn/protocol'
import { createMessageNotifier } from './message-notifier.js'

function received(overrides: Record<string, unknown> = {}): EventEnvelope {
  return {
    v: 1,
    sessionId: 's2',
    runId: 's2',
    seq: 1,
    ts: 1,
    type: EventTypes.SESSION_MESSAGE_RECEIVED,
    payload: {
      messageId: 'msg-1',
      fromSessionId: 's1',
      kind: 'request',
      title: '标题里可能有内容',
      content: '机密正文不应出现在通知里',
      ...overrides,
    },
  } as EventEnvelope
}

function setup(options: { foreground?: boolean; enabled?: boolean } = {}) {
  let listener: ((sessionId: string, batch: readonly EventEnvelope[]) => void) | undefined
  let now = 1_000
  const notify = vi.fn()
  const onError = vi.fn()
  const sessionTitle = vi.fn((sessionId: string) => (sessionId === 's2' ? '会话二' : sessionId))
  const notifier = createMessageNotifier({
    events: {
      subscribe: (next) => {
        listener = next
        return () => {
          listener = undefined
        }
      },
    },
    isForeground: () => options.foreground ?? false,
    enabled: () => options.enabled ?? true,
    sessionTitle,
    notify,
    format: ({ sessionId, sessionTitle: title, kind }) => ({
      title,
      body: `${title}:${kind}:${sessionId}`,
    }),
    now: () => now,
    onError,
  })
  return {
    notifier,
    notify,
    onError,
    sessionTitle,
    emit: (batch: readonly EventEnvelope[], sessionId = 's2') => listener?.(sessionId, batch),
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe('createMessageNotifier', () => {
  it('notifies the receiving session without any message content or title', () => {
    const { emit, notify } = setup()
    emit([received()])
    expect(notify).toHaveBeenCalledWith({
      sessionId: 's2',
      title: '会话二',
      body: '会话二:request:s2',
    })
    expect(JSON.stringify(notify.mock.calls)).not.toContain('机密正文')
    expect(JSON.stringify(notify.mock.calls)).not.toContain('标题里可能有内容')
  })

  it('formats notes distinctly from requests', () => {
    const { emit, notify } = setup()
    emit([received({ kind: 'note' })])
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: '会话二:note:s2' }))
  })

  it('reports formatting failures', () => {
    let listener: ((sessionId: string, batch: readonly EventEnvelope[]) => void) | undefined
    const onError = vi.fn()
    createMessageNotifier({
      events: {
        subscribe: (next) => {
          listener = next
          return () => undefined
        },
      },
      isForeground: () => false,
      enabled: () => true,
      sessionTitle: () => '会话二',
      notify: vi.fn(),
      format: () => {
        throw new Error('i18n')
      },
      onError,
    })
    listener?.('s2', [received()])
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'i18n' }))
  })

  it('ignores system messages, sent/read events and unrelated batches', () => {
    const { emit, notify } = setup()
    emit([received({ fromSessionId: undefined })])
    emit([
      {
        ...received(),
        type: EventTypes.SESSION_MESSAGE_SENT,
      } as EventEnvelope,
    ])
    emit([
      {
        ...received(),
        type: EventTypes.SESSION_MESSAGE_READ,
        payload: { messageId: 'msg-1' },
      } as EventEnvelope,
    ])
    expect(notify).not.toHaveBeenCalled()
  })

  it('does not notify while foreground or disabled', () => {
    const foreground = setup({ foreground: true })
    foreground.emit([received()])
    expect(foreground.notify).not.toHaveBeenCalled()
    const disabled = setup({ enabled: false })
    disabled.emit([received()])
    expect(disabled.notify).not.toHaveBeenCalled()
  })

  it('coalesces notifications per target session within the minimum interval', () => {
    const { emit, notify, advance } = setup()
    emit([received()])
    emit([received({ messageId: 'msg-2' })])
    expect(notify).toHaveBeenCalledTimes(1)
    advance(15_000)
    emit([received({ messageId: 'msg-3' })])
    expect(notify).toHaveBeenCalledTimes(2)
    emit([{ ...received({ messageId: 'msg-4' }), sessionId: 's3' } as EventEnvelope], 's3')
    expect(notify).toHaveBeenCalledTimes(3)
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: 's3', title: 's3' }),
    )
  })

  it('reports notify failures', () => {
    let listener: ((sessionId: string, batch: readonly EventEnvelope[]) => void) | undefined
    const onError = vi.fn()
    createMessageNotifier({
      events: {
        subscribe: (next) => {
          listener = next
          return () => undefined
        },
      },
      isForeground: () => false,
      enabled: () => true,
      sessionTitle: () => '会话二',
      notify: () => {
        throw new Error('no permission')
      },
      format: ({ sessionTitle }) => ({ title: sessionTitle, body: 'x' }),
      onError,
    })
    listener?.('s2', [received()])
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'no permission' }))
  })

  it('stops listening after close', () => {
    const { notifier, emit, notify } = setup()
    notifier.close()
    emit([received()])
    expect(notify).not.toHaveBeenCalled()
  })
})
