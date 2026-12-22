/**
 * 本地优先消息通道存储类型（从 `types.ts` 拆出以保持 800 行门禁）。
 */
import type { ChannelConfig, ChannelEventType, ChannelType } from '@cairn/protocol'

export type NotificationChannelRecord = ChannelConfig

export interface UpsertNotificationChannelInput {
  readonly channelId: string
  readonly type: ChannelType
  readonly name: string
  readonly enabled: boolean
  readonly events: readonly ChannelEventType[]
  readonly projectIds?: readonly string[]
  readonly endpointUrl?: string
  readonly secretRef?: string
  readonly allowedSenderIds?: readonly string[]
}

export interface NotificationChannelStore {
  get(channelId: string): NotificationChannelRecord | undefined
  list(): NotificationChannelRecord[]
  upsert(input: UpsertNotificationChannelInput): NotificationChannelRecord
  remove(channelId: string): void
}
