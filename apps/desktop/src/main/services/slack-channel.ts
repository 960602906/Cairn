/**
 * Slack Socket Mode 零公网端口双向通道适配器（ADR-0073，M16-03）：
 * 出站使用 Block Kit 交互按钮，入站经 Socket Mode WebSocket 事件信封调度至 `RemoteApprovalBroker`。
 */
import type { ChannelConfig, ChannelNotificationPayload } from '@cairn/protocol'
import type { HandleRemoteActionResult, RemoteApprovalBroker } from './remote-approval-broker.js'
import type { WebhookDeliveryResult } from './webhook-channel.js'

export interface SlackBlockActionEnvelope {
  readonly envelope_id: string
  readonly type: 'interactive'
  readonly payload?: {
    readonly user?: { readonly id?: string }
    readonly actions?: ReadonlyArray<{
      readonly action_id?: string
      readonly value?: string
    }>
  }
}

export async function sendSlackNotification(input: {
  readonly channel: ChannelConfig
  readonly botToken?: string | undefined
  readonly payload: ChannelNotificationPayload
  readonly fetchImpl?: typeof fetch
}): Promise<WebhookDeliveryResult> {
  if (!input.botToken) return { ok: false, error: 'Missing Slack bot token' }
  const targetChannel = input.channel.endpointUrl || input.channel.allowedSenderIds?.[0]
  if (!targetChannel) return { ok: false, error: 'Missing Slack channel target' }
  const fetchFn = input.fetchImpl ?? fetch
  const blocks: unknown[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*[Cairn]* \`${input.payload.eventType}\`\n${input.payload.summary}`,
      },
    },
  ]
  if (input.payload.approvalId && input.payload.actionToken) {
    const val = JSON.stringify({ id: input.payload.approvalId, t: input.payload.actionToken })
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Approve once' },
          action_id: 'approve_once',
          value: val,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Deny' },
          action_id: 'deny',
          value: val,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Pause' },
          action_id: 'pause_goal',
          value: val,
        },
      ],
    })
  }
  const res = await fetchFn('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${input.botToken}`,
    },
    body: JSON.stringify({ channel: targetChannel, text: input.payload.summary, blocks }),
  })
  return res.ok
    ? { ok: true, statusCode: res.status }
    : { ok: false, statusCode: res.status, error: `HTTP ${res.status}` }
}

export async function handleSlackSocketEvent(input: {
  readonly channelId: string
  readonly envelope: SlackBlockActionEnvelope
  readonly broker: Pick<RemoteApprovalBroker, 'handleAction'>
}): Promise<{
  readonly ack: { readonly envelope_id: string }
  readonly result?: HandleRemoteActionResult
}> {
  const ack = { envelope_id: input.envelope.envelope_id }
  const senderId = input.envelope.payload?.user?.id
  const action = input.envelope.payload?.actions?.[0]
  if (!senderId || !action?.action_id || !action.value) return { ack }
  try {
    const parsed = JSON.parse(action.value) as { id?: string; t?: string }
    if (!parsed.id || !parsed.t) return { ack }
    const result = await input.broker.handleAction({
      token: parsed.t,
      channelId: input.channelId,
      senderId,
      approvalId: parsed.id,
      action: action.action_id,
    })
    return { ack, result }
  } catch {
    return { ack }
  }
}
