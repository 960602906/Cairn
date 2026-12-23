import { describe, expect, it, vi } from 'vitest'
import type { ChannelConfig } from '@cairn/protocol'
import {
  buildTelegramCallbackData,
  processTelegramUpdates,
  sendTelegramNotification,
} from './telegram-channel.js'

const channel = (patch: Partial<ChannelConfig> = {}): ChannelConfig => ({
  channelId: 'ch-tg',
  type: 'telegram',
  name: 'Telegram',
  enabled: true,
  events: ['approval.requested'],
  allowedSenderIds: ['12345'],
  endpointUrl: 'https://tg.example.com/',
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})

describe('telegram-channel (M16-03)', () => {
  it('builds callback payloads and sends messages with optional keyboards', async () => {
    expect(buildTelegramCallbackData('approve_once', 'ap-1', 'tok')).toContain('ap-1')
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue({ ok: true, status: 200 } as Response)
    await sendTelegramNotification({
      channel: channel(),
      botToken: 'bot-1',
      payload: { eventType: 'schedule.finished', summary: 'Done', ts: 1 },
      fetchImpl,
    })
    const url = String(fetchImpl.mock.calls[0]?.[0])
    expect(url).toBe('https://tg.example.com/botbot-1/sendMessage')

    await sendTelegramNotification({
      channel: channel(),
      botToken: 'bot-1',
      payload: {
        eventType: 'approval.requested',
        summary: 'Approval required for run_command',
        ts: 1,
        approvalId: 'ap-2',
        actionToken: 'tok-2',
        toolName: 'run_command',
      },
      fetchImpl,
    })
    const body = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))
    expect(body.reply_markup.inline_keyboard[0]).toHaveLength(3)
  })

  it('falls back to the public Bot API host when no endpoint is configured', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue({ ok: true, status: 200 } as Response)
    await sendTelegramNotification({
      channel: channel({ endpointUrl: undefined }),
      botToken: 'bot-1',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      fetchImpl,
    })
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
      'https://api.telegram.org/botbot-1/sendMessage',
    )
  })

  it('surfaces HTTP failures from the Telegram API', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue({ ok: false, status: 401 } as Response)
    expect(
      await sendTelegramNotification({
        channel: channel(),
        botToken: 'bot-1',
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
        fetchImpl,
      }),
    ).toMatchObject({ ok: false, statusCode: 401 })
  })

  it('uses the global fetch implementation when fetchImpl is omitted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 } as Response))
    await sendTelegramNotification({
      channel: channel(),
      botToken: 'bot-1',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
    })
    vi.unstubAllGlobals()
  })

  it('validates bot tokens and chat ids before calling Telegram', async () => {
    expect(
      await sendTelegramNotification({
        channel: channel(),
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      }),
    ).toMatchObject({ ok: false })
    expect(
      await sendTelegramNotification({
        channel: channel({ allowedSenderIds: [] }),
        botToken: 'bot-1',
        payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      }),
    ).toMatchObject({ ok: false })
  })

  it('processes callback queries and ignores malformed update payloads', async () => {
    const broker = {
      handleAction: vi.fn(async () => ({ ok: true as const, action: 'deny' as const })),
    }
    const offset = await processTelegramUpdates({
      channelId: 'ch-tg',
      updates: [
        { update_id: 1 },
        {
          update_id: 2,
          callback_query: {
            id: 'cq',
            from: { id: 9 },
            data: '{bad-json',
          },
        },
        {
          update_id: 3,
          callback_query: {
            id: 'cq-missing',
            from: { id: 9 },
            data: JSON.stringify({ a: 'deny', id: 'ap-missing' }),
          },
        },
        {
          update_id: 4,
          callback_query: {
            id: 'cq2',
            from: { id: 9 },
            data: buildTelegramCallbackData('deny', 'ap-9', 'tok-9'),
          },
        },
      ],
      broker,
    })
    expect(offset).toBe(5)
    expect(broker.handleAction).toHaveBeenCalledTimes(1)
  })
})
