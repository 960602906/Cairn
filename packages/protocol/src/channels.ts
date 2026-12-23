/**
 * 本地优先消息通道与远程审批协议（ADR-0073，M16-02 / M16-03）。
 */
import { z } from 'zod'
import { Id, Timestamp } from './common.js'

export const ChannelTypeSchema = z.enum(['webhook', 'telegram', 'slack', 'feishu'])
export type ChannelType = z.infer<typeof ChannelTypeSchema>

export const ChannelEventTypeSchema = z.enum([
  'approval.requested',
  'goal.completed',
  'goal.failed',
  'schedule.finished',
  'run.failed',
  /** 设置页「测试发送」连通性探针（不进入常规订阅列表）。 */
  'channels.test',
])
export type ChannelEventType = z.infer<typeof ChannelEventTypeSchema>

export const ChannelConfigSchema = z.object({
  channelId: Id,
  type: ChannelTypeSchema,
  name: z.string().min(1).max(120),
  enabled: z.boolean(),
  events: z.array(ChannelEventTypeSchema),
  projectIds: z.array(Id).optional(),
  endpointUrl: z.string().max(1_000).optional(),
  secretRef: z.string().max(128).optional(),
  allowedSenderIds: z.array(z.string().min(1).max(128)).max(50).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
})
export type ChannelConfig = z.infer<typeof ChannelConfigSchema>

export const ChannelDeliveryLogSchema = z.object({
  deliveryId: Id,
  channelId: Id,
  eventType: z.string().min(1),
  ok: z.boolean(),
  statusCode: z.number().int().optional(),
  error: z.string().max(500).optional(),
  deliveredAt: Timestamp,
})
export type ChannelDeliveryLog = z.infer<typeof ChannelDeliveryLogSchema>

export const ChannelNotificationPayloadSchema = z.object({
  eventType: ChannelEventTypeSchema,
  sessionId: Id.optional(),
  projectId: Id.optional(),
  projectName: z.string().max(120).optional(),
  sessionTitle: z.string().max(200).optional(),
  summary: z.string().max(500),
  toolName: z.string().max(120).optional(),
  targetSummary: z.string().max(300).optional(),
  approvalId: Id.optional(),
  actionToken: z.string().max(128).optional(),
  ts: Timestamp,
})
export type ChannelNotificationPayload = z.infer<typeof ChannelNotificationPayloadSchema>

/** 远程 IM 控制允许的动作天花板（ADR-0073，M16-03）：严禁生成永久规则或远程信任项目。 */
export const RemoteActionKindSchema = z.enum([
  'approve_once',
  'deny',
  'pause_goal',
  'abort_run',
  'nudge',
])
export type RemoteActionKind = z.infer<typeof RemoteActionKindSchema>

export const RemoteControlStatusSchema = z.object({
  paused: z.boolean(),
  activeTokens: z.number().int().nonnegative(),
})
export type RemoteControlStatus = z.infer<typeof RemoteControlStatusSchema>
