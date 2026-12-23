import { describe, expect, it, vi } from 'vitest'
import type { ChannelConfig } from '@cairn/protocol'
import { handleSlackSocketEvent, sendSlackNotification } from './slack-channel.js'

const channel = (patch: Partial<ChannelConfig> = {}): ChannelConfig => ({
  channelId: 'ch-slack',
  type: 'slack',
  name: 'Slack',
  enabled: true,
  events: ['approval.requested'],
  endpointUrl: 'C123',
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})

describe('slack-channel (M16-03)', () => {
  it('posts block messages with optional approval buttons', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue({ ok: true, status: 200 } as Response)
    await sendSlackNotification({
      channel: channel(),
      botToken: 'xoxb-test',
      payload: { eventType: 'schedule.finished', summary: 'Done', ts: 1 },
      fetchImpl,
    })
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))
    expect(body.blocks).toHaveLength(1)

    await sendSlackNotification({
      channel: channel(),
      botToken: 'xoxb-test',
      payload: {
        eventType: 'approval.requested',
        summary: 'Approve run_command',
        ts: 1,
        approvalId: 'ap-2',
        actionToken: 'tok-2',
        toolName: 'run_command',
      },
      fetchImpl,
    })
    const approvalBody = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))
    expect(approvalBody.blocks[1]?.elements).toHaveLength(3)
  })

  it('surfaces HTTP failures from Slack', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue({ ok: false, status: 401 } as Response)
    expect(
      await sendSlackNotification({
        channel: channel(),
        botToken: 'xoxb-test',
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
        fetchImpl,
      }),
    ).toMatchObject({ ok: false, statusCode: 401 })
  })

  it('uses the global fetch implementation when fetchImpl is omitted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 } as Response))
    await sendSlackNotification({
      channel: channel(),
      botToken: 'xoxb-test',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
    })
    vi.unstubAllGlobals()
  })

  it('validates tokens and channel targets before calling Slack', async () => {
    expect(
      await sendSlackNotification({
        channel: channel(),
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      }),
    ).toMatchObject({ ok: false })

    expect(
      await sendSlackNotification({
        channel: channel({ endpointUrl: undefined, allowedSenderIds: [] }),
        botToken: 'xoxb-test',
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      }),
    ).toMatchObject({ ok: false })
  })

  it('acks socket mode interactions and forwards valid actions', async () => {
    const broker = {
      handleAction: vi.fn(async () => ({ ok: true as const, action: 'deny' as const })),
    }
    const ackOnly = await handleSlackSocketEvent({
      channelId: 'ch-slack',
      envelope: { envelope_id: 'env-1', type: 'interactive' },
      broker,
    })
    expect(ackOnly).toEqual({ ack: { envelope_id: 'env-1' } })

    const badJson = await handleSlackSocketEvent({
      channelId: 'ch-slack',
      envelope: {
        envelope_id: 'env-2',
        type: 'interactive',
        payload: {
          user: { id: 'U1' },
          actions: [{ action_id: 'approve_once', value: '{bad' }],
        },
      },
      broker,
    })
    expect(badJson.result).toBeUndefined()

    const incomplete = await handleSlackSocketEvent({
      channelId: 'ch-slack',
      envelope: {
        envelope_id: 'env-incomplete',
        type: 'interactive',
        payload: {
          user: { id: 'U1' },
          actions: [{ action_id: 'deny', value: JSON.stringify({ id: 'ap-only' }) }],
        },
      },
      broker,
    })
    expect(incomplete.result).toBeUndefined()

    await handleSlackSocketEvent({
      channelId: 'ch-slack',
      envelope: {
        envelope_id: 'env-3',
        type: 'interactive',
        payload: {
          user: { id: 'U1' },
          actions: [
            {
              action_id: 'deny',
              value: JSON.stringify({ id: 'ap-9', t: 'tok-9' }),
            },
          ],
        },
      },
      broker,
    })
    expect(broker.handleAction).toHaveBeenCalledWith(
      expect.objectContaining({ approvalId: 'ap-9', action: 'deny' }),
    )
  })
})
