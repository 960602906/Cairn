/**
 * 飞书（Feishu / Lark）长连接零公网端口双向通道适配器（ADR-0073，M16-03）：
 * 出站发送交互卡片（批准本次 / 拒绝 / 暂停），入站处理卡片动作回调并经 `RemoteApprovalBroker` 鉴权结算。
 */
import type { ChannelConfig, ChannelNotificationPayload } from '@cairn/protocol'
import type { HandleRemoteActionResult, RemoteApprovalBroker } from './remote-approval-broker.js'
import type { WebhookDeliveryResult } from './webhook-channel.js'

export interface FeishuCardActionEvent {
  readonly operator?: { readonly open_id?: string }
  readonly action?: {
    readonly value?: {
      readonly action?: string
      readonly approvalId?: string
      readonly token?: string
      readonly feedback?: string
    }
  }
}

export async function sendFeishuNotification(input: {
  readonly channel: ChannelConfig
  readonly accessToken?: string | undefined
  readonly payload: ChannelNotificationPayload
  readonly fetchImpl?: typeof fetch
}): Promise<WebhookDeliveryResult> {
  const endpoint = input.channel.endpointUrl
  if (!endpoint) return { ok: false, error: 'Missing Feishu webhook/endpoint URL' }
  const fetchFn = input.fetchImpl ?? fetch
  const elements: unknown[] = [
    {
      tag: 'markdown',
      content: `**${input.payload.eventType}**\n${input.payload.summary}`,
    },
  ]
  if (input.payload.approvalId && input.payload.actionToken) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '批准本次' },
          type: 'primary',
          value: {
            action: 'approve_once',
            approvalId: input.payload.approvalId,
            token: input.payload.actionToken,
          },
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '拒绝' },
          type: 'danger',
          value: {
            action: 'deny',
            approvalId: input.payload.approvalId,
            token: input.payload.actionToken,
          },
        },
      ],
    })
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (input.accessToken) headers['Authorization'] = `Bearer ${input.accessToken}`
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      msg_type: 'interactive',
      card: {
        header: { title: { tag: 'plain_text', content: 'Cairn 通知' } },
        elements,
      },
    }),
  })
  return res.ok
    ? { ok: true, statusCode: res.status }
    : { ok: false, statusCode: res.status, error: `HTTP ${res.status}` }
}

export async function handleFeishuCardAction(input: {
  readonly channelId: string
  readonly event: FeishuCardActionEvent
  readonly broker: Pick<RemoteApprovalBroker, 'handleAction'>
}): Promise<HandleRemoteActionResult | undefined> {
  const senderId = input.event.operator?.open_id
  const val = input.event.action?.value
  if (!senderId || !val?.action || !val.approvalId || !val.token) return undefined
  return input.broker.handleAction({
    token: val.token,
    channelId: input.channelId,
    senderId,
    approvalId: val.approvalId,
    action: val.action,
    ...(val.feedback ? { feedback: val.feedback } : {}),
  })
}
