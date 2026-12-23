import { describe, expect, it, vi } from 'vitest'
import type { ChannelConfig } from '@cairn/protocol'
import { handleFeishuCardAction, sendFeishuNotification } from './feishu-channel.js'

const channel = (patch: Partial<ChannelConfig> = {}): ChannelConfig => ({
  channelId: 'ch-fs',
  type: 'feishu',
  name: 'Feishu',
  enabled: true,
  events: ['approval.requested'],
  endpointUrl: 'https://open.feishu.cn/hook/demo',
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})

describe('feishu-channel (M16-03)', () => {
  it('sends interactive cards and attaches approval actions when tokens are present', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue({ ok: true, status: 200 } as Response)
    await sendFeishuNotification({
      channel: channel(),
      accessToken: 'tok',
      payload: { eventType: 'approval.requested', summary: 'Need approval', ts: 1 },
      fetchImpl,
    })
    let body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body ?? '{}'))
    expect(body.card.elements).toHaveLength(1)

    await sendFeishuNotification({
      channel: channel(),
      payload: {
        eventType: 'approval.requested',
        summary: 'Need approval',
        ts: 1,
        approvalId: 'ap-1',
        actionToken: 'tok-1',
        toolName: 'run_command',
      },
      fetchImpl,
    })
    body = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))
    expect(body.card.elements[1]?.actions).toHaveLength(2)
  })

  it('uses the global fetch implementation when fetchImpl is omitted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 } as Response))
    await sendFeishuNotification({
      channel: channel(),
      accessToken: 'tok',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
    })
    vi.unstubAllGlobals()
  })

  it('returns structured errors when the endpoint or HTTP call fails', async () => {
    expect(
      await sendFeishuNotification({
        channel: channel({ endpointUrl: undefined }),
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      }),
    ).toMatchObject({ ok: false })

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue({ ok: false, status: 503 } as Response)
    expect(
      await sendFeishuNotification({
        channel: channel(),
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
        fetchImpl,
      }),
    ).toMatchObject({ ok: false, statusCode: 503 })
  })

  it('routes card actions through the remote approval broker', async () => {
    const broker = {
      handleAction: vi.fn(async () => ({ ok: true as const, action: 'approve_once' as const })),
    }
    expect(
      await handleFeishuCardAction({
        channelId: 'ch-fs',
        event: {},
        broker,
      }),
    ).toBeUndefined()
    await handleFeishuCardAction({
      channelId: 'ch-fs',
      event: {
        operator: { open_id: 'ou_1' },
        action: {
          value: {
            action: 'approve_once',
            approvalId: 'ap-1',
            token: 'tok',
            feedback: 'ok',
          },
        },
      },
      broker,
    })
    expect(broker.handleAction).toHaveBeenCalledWith(
      expect.objectContaining({ senderId: 'ou_1', feedback: 'ok' }),
    )
    await handleFeishuCardAction({
      channelId: 'ch-fs',
      event: {
        operator: { open_id: 'ou_1' },
        action: {
          value: { action: 'deny', approvalId: 'ap-2', token: 'tok-2' },
        },
      },
      broker,
    })
    expect(broker.handleAction).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ feedback: expect.anything() }),
    )
  })
})
