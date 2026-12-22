/**
 * 本地优先消息通道核心服务（ADR-0073，M16-02）。
 *
 * 负责管理通知通道配置、执行严格脱敏（`redact` + 有界摘要，绝不泄露源码全文与密钥）、
 * 按订阅事件与项目过滤分发至注册适配器（默认内置 HMAC 签名 Webhook，M16-03 挂载 IM 适配器），
 * 并在安全模式（ADR-0065）下全局暂停外部发送。
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { redact, type CredentialProvider } from '@cairn/core'
import {
  RpcError,
  type ChannelConfig,
  type ChannelDeliveryLog,
  type ChannelEventType,
  type ChannelNotificationPayload,
  type ChannelType,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import {
  deliverWebhook,
  validateWebhookUrl,
  type WebhookDeliveryResult,
} from './webhook-channel.js'

const MAX_RECENT_DELIVERIES = 20

export type ChannelSendAdapter = (input: {
  readonly channel: ChannelConfig
  readonly secret?: string | undefined
  readonly payload: ChannelNotificationPayload
}) => Promise<WebhookDeliveryResult>

export interface ChannelServiceOptions {
  readonly storage: Pick<Storage, 'notificationChannels'>
  readonly credentials?: Pick<CredentialProvider, 'resolve'>
  readonly isSafeMode?: () => boolean
  readonly knownSecrets?: () => readonly string[]
  readonly adapters?: Partial<Record<ChannelType, ChannelSendAdapter>>
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly newId?: () => string
}

export interface ChannelService {
  list(): {
    readonly safeMode: boolean
    readonly channels: ChannelConfig[]
    readonly recentDeliveries: ChannelDeliveryLog[]
  }
  upsert(input: {
    readonly channelId?: string | undefined
    readonly type: ChannelType
    readonly name: string
    readonly enabled: boolean
    readonly events: readonly ChannelEventType[]
    readonly projectIds?: readonly string[] | undefined
    readonly endpointUrl?: string | undefined
    readonly secretRef?: string | undefined
    readonly allowedSenderIds?: readonly string[] | undefined
  }): { readonly channel: ChannelConfig }
  remove(channelId: string): { readonly ok: true }
  test(channelId: string): Promise<{ readonly delivery: ChannelDeliveryLog }>
  notify(payload: ChannelNotificationPayload): Promise<ChannelDeliveryLog[]>
  /** 向单个通道投递（用于按通道签发远程审批令牌等不同负载）。 */
  deliver(
    channelId: string,
    payload: ChannelNotificationPayload,
  ): Promise<ChannelDeliveryLog>
  registerAdapter(type: ChannelType, adapter: ChannelSendAdapter): void
}

/** 严格脱敏外发负载，截断正文并清洗本机路径与已知密钥。 */
export function sanitizeChannelPayload(
  payload: ChannelNotificationPayload,
  secrets: readonly string[],
): ChannelNotificationPayload {
  const clean = (value: string, maxLen: number): string => {
    const redacted = String(
      redact(value, {
        homeDirs: [homedir()],
        ...(secrets.length > 0 ? { secrets } : {}),
      }),
    )
    return redacted.length <= maxLen ? redacted : `${redacted.slice(0, maxLen - 1)}…`
  }
  return {
    ...payload,
    summary: clean(payload.summary, 500),
    ...(payload.projectName ? { projectName: clean(payload.projectName, 120) } : {}),
    ...(payload.sessionTitle ? { sessionTitle: clean(payload.sessionTitle, 200) } : {}),
    ...(payload.targetSummary ? { targetSummary: clean(payload.targetSummary, 300) } : {}),
  }
}

export function createChannelService(options: ChannelServiceOptions): ChannelService {
  const now = options.now ?? (() => Date.now())
  const newId = options.newId ?? (() => randomUUID())
  const deliveries: ChannelDeliveryLog[] = []
  const adapters = new Map<ChannelType, ChannelSendAdapter>()

  adapters.set('webhook', async ({ channel, secret, payload }) => {
    if (!channel.endpointUrl) return { ok: false, error: 'Missing webhook endpointUrl' }
    return deliverWebhook({
      url: channel.endpointUrl,
      secret,
      payload,
      now,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
  })
  if (options.adapters) {
    for (const [type, adapter] of Object.entries(options.adapters)) {
      if (adapter) adapters.set(type as ChannelType, adapter)
    }
  }

  const pushLog = (log: ChannelDeliveryLog) => {
    deliveries.unshift(log)
    if (deliveries.length > MAX_RECENT_DELIVERIES) deliveries.length = MAX_RECENT_DELIVERIES
  }

  const dispatchToChannel = async (
    channel: ChannelConfig,
    rawPayload: ChannelNotificationPayload,
  ): Promise<ChannelDeliveryLog> => {
    const payload = sanitizeChannelPayload(rawPayload, options.knownSecrets?.() ?? [])
    const adapter = adapters.get(channel.type)
    let result: WebhookDeliveryResult
    if (!adapter) {
      result = { ok: false, error: `No adapter registered for ${channel.type}` }
    } else {
      let secret: string | undefined
      if (channel.secretRef && options.credentials) {
        try {
          secret = (await options.credentials.resolve(channel.secretRef))?.apiKey
        } catch {
          secret = undefined
        }
      }
      try {
        result = await adapter({ channel, secret, payload })
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    const log: ChannelDeliveryLog = {
      deliveryId: newId(),
      channelId: channel.channelId,
      eventType: payload.eventType,
      ok: result.ok,
      ...(result.statusCode === undefined ? {} : { statusCode: result.statusCode }),
      ...(result.error ? { error: result.error.slice(0, 480) } : {}),
      deliveredAt: now(),
    }
    pushLog(log)
    return log
  }

  return {
    list() {
      return {
        safeMode: options.isSafeMode?.() ?? false,
        channels: options.storage.notificationChannels.list(),
        recentDeliveries: [...deliveries],
      }
    },

    upsert(input) {
      if (
        input.type === 'webhook' &&
        (!input.endpointUrl || !validateWebhookUrl(input.endpointUrl))
      ) {
        throw new RpcError('channels.invalid_url')
      }
      const channelId = input.channelId ?? newId()
      const channel = options.storage.notificationChannels.upsert({
        channelId,
        type: input.type,
        name: input.name.trim(),
        enabled: input.enabled,
        events: [...input.events],
        ...(input.projectIds === undefined ? {} : { projectIds: [...input.projectIds] }),
        ...(input.endpointUrl === undefined ? {} : { endpointUrl: input.endpointUrl }),
        ...(input.secretRef === undefined ? {} : { secretRef: input.secretRef }),
        ...(input.allowedSenderIds === undefined
          ? {}
          : { allowedSenderIds: [...input.allowedSenderIds] }),
      })
      return { channel }
    },

    remove(channelId) {
      options.storage.notificationChannels.remove(channelId)
      return { ok: true }
    },

    async test(channelId) {
      if (options.isSafeMode?.()) {
        throw new RpcError('channels.safe_mode_disabled')
      }
      const channel = options.storage.notificationChannels.get(channelId)
      if (!channel) throw new RpcError('channels.not_found', { channelId })
      const delivery = await dispatchToChannel(channel, {
        eventType: 'schedule.finished',
        summary: 'Cairn test notification',
        ts: now(),
      })
      return { delivery }
    },

    async notify(payload) {
      if (options.isSafeMode?.()) return []
      const targets = options.storage.notificationChannels.list().filter((ch) => {
        if (!ch.enabled) return false
        if (!ch.events.includes(payload.eventType)) return false
        if (ch.projectIds && ch.projectIds.length > 0 && payload.projectId) {
          return ch.projectIds.includes(payload.projectId)
        }
        return true
      })
      if (targets.length === 0) return []
      return Promise.all(targets.map((ch) => dispatchToChannel(ch, payload)))
    },

    async deliver(channelId, payload) {
      if (options.isSafeMode?.()) {
        throw new RpcError('channels.safe_mode_disabled')
      }
      const channel = options.storage.notificationChannels.get(channelId)
      if (!channel) throw new RpcError('channels.not_found', { channelId })
      return dispatchToChannel(channel, payload)
    },

    registerAdapter(type, adapter) {
      adapters.set(type, adapter)
    },
  }
}
