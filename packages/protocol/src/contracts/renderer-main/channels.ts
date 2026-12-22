import { z } from 'zod'
import { Id } from '../../common.js'
import {
  ChannelConfigSchema,
  ChannelDeliveryLogSchema,
  ChannelEventTypeSchema,
  ChannelTypeSchema,
  RemoteControlStatusSchema,
} from '../../channels.js'

export const channelsRequests = {
  'channels.list': {
    params: z.object({}),
    result: z.object({
      safeMode: z.boolean(),
      channels: z.array(ChannelConfigSchema),
      recentDeliveries: z.array(ChannelDeliveryLogSchema),
    }),
  },
  'channels.upsert': {
    params: z.object({
      channelId: Id.optional(),
      type: ChannelTypeSchema,
      name: z.string().min(1).max(120),
      enabled: z.boolean(),
      events: z.array(ChannelEventTypeSchema),
      projectIds: z.array(Id).optional(),
      endpointUrl: z.string().max(1_000).optional(),
      secretRef: z.string().max(128).optional(),
      allowedSenderIds: z.array(z.string().min(1).max(128)).max(50).optional(),
    }),
    result: z.object({
      channel: ChannelConfigSchema,
    }),
  },
  'channels.remove': {
    params: z.object({
      channelId: Id,
    }),
    result: z.object({
      ok: z.literal(true),
    }),
  },
  'channels.test': {
    params: z.object({
      channelId: Id,
    }),
    result: z.object({
      delivery: ChannelDeliveryLogSchema,
    }),
  },
  'channels.remoteStatus': {
    params: z.object({}),
    result: RemoteControlStatusSchema,
  },
  'channels.setRemotePaused': {
    params: z.object({
      paused: z.boolean(),
    }),
    result: RemoteControlStatusSchema,
  },
}
