/**
 * Telegram Bot 零公网端口双向通道适配器（ADR-0073，M16-03）：
 * 出站使用 `sendMessage` + Inline Keyboard，入站通过标准 HTTPS `getUpdates` 长轮询接收回调。
 */
import type { ChannelConfig, ChannelNotificationPayload } from '@cairn/protocol'
import type { RemoteApprovalBroker } from './remote-approval-broker.js'
import type { WebhookDeliveryResult } from './webhook-channel.js'

export interface TelegramUpdate {
  readonly update_id: number
  readonly callback_query?: {
    readonly id: string
    readonly from?: { readonly id?: number | string }
    readonly data?: string
    readonly message?: {
      readonly chat?: { readonly type?: string }
    }
  }
}

export function buildTelegramCallbackData(
  action: string,
  approvalId: string,
  token: string,
): string {
  return JSON.stringify({ a: action, id: approvalId, t: token })
}

export async function sendTelegramNotification(input: {
  readonly channel: ChannelConfig
  readonly botToken?: string | undefined
  readonly payload: ChannelNotificationPayload
  readonly fetchImpl?: typeof fetch
}): Promise<WebhookDeliveryResult> {
  if (!input.botToken) return { ok: false, error: 'Missing Telegram bot token' }
  const chatId = input.channel.allowedSenderIds?.[0]
  if (!chatId) return { ok: false, error: 'Missing allowedSenderIds chat_id for Telegram' }
  const fetchFn = input.fetchImpl ?? fetch
  const baseUrl = input.channel.endpointUrl?.replace(/\/$/, '') || 'https://api.telegram.org'
  const text = `[Cairn] ${input.payload.eventType}\n${input.payload.summary}`
  const body: Record<string, unknown> = { chat_id: chatId, text }
  if (input.payload.approvalId && input.payload.actionToken) {
    body['reply_markup'] = {
      inline_keyboard: [
        [
          {
            text: 'Approve once',
            callback_data: buildTelegramCallbackData(
              'approve_once',
              input.payload.approvalId,
              input.payload.actionToken,
            ),
          },
          {
            text: 'Deny',
            callback_data: buildTelegramCallbackData(
              'deny',
              input.payload.approvalId,
              input.payload.actionToken,
            ),
          },
          {
            text: 'Pause',
            callback_data: buildTelegramCallbackData(
              'pause_goal',
              input.payload.approvalId,
              input.payload.actionToken,
            ),
          },
        ],
      ],
    }
  }
  const res = await fetchFn(`${baseUrl}/bot${input.botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return res.ok
    ? { ok: true, statusCode: res.status }
    : { ok: false, statusCode: res.status, error: `HTTP ${res.status}` }
}

/** 处理单批 `getUpdates` 回调，返回新的 `nextOffset`。 */
export async function processTelegramUpdates(input: {
  readonly channelId: string
  readonly updates: readonly TelegramUpdate[]
  readonly broker: Pick<RemoteApprovalBroker, 'handleAction'>
}): Promise<number | undefined> {
  let nextOffset: number | undefined
  for (const update of input.updates) {
    nextOffset = update.update_id + 1
    const cq = update.callback_query
    if (!cq?.data || cq.from?.id === undefined) continue
    try {
      const parsed = JSON.parse(cq.data) as { a?: string; id?: string; t?: string }
      if (!parsed.a || !parsed.id || !parsed.t) continue
      await input.broker.handleAction({
        token: parsed.t,
        channelId: input.channelId,
        senderId: String(cq.from.id),
        approvalId: parsed.id,
        action: parsed.a,
      })
    } catch {
      // 忽略非法 callback_data
    }
  }
  return nextOffset
}
