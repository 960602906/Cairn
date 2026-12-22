import { z } from 'zod'
import { Id } from '../../common.js'
import {
  PluginBundleSummarySchema,
  PluginIdSchema,
  PluginSourceTypeSchema,
  PluginTrustStateSchema,
} from '../../plugin-bundle.js'

export const pluginsRequests = {
  'plugins.list': {
    params: z.object({
      projectId: Id.optional(),
    }),
    result: z.object({
      safeMode: z.boolean(),
      plugins: z.array(PluginBundleSummarySchema),
    }),
  },
  'plugins.install': {
    params: z.object({
      sourceType: PluginSourceTypeSchema,
      sourceRef: z.string().min(1).max(1_000),
    }),
    result: z.object({
      plugin: PluginBundleSummarySchema,
    }),
  },
  'plugins.setEnabled': {
    params: z.object({
      pluginId: PluginIdSchema,
      enabled: z.boolean(),
      projectId: Id.optional(),
    }),
    result: z.object({
      ok: z.literal(true),
    }),
  },
  'plugins.trust': {
    params: z.object({
      pluginId: PluginIdSchema,
      contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    result: z.object({
      ok: z.literal(true),
      trustState: PluginTrustStateSchema,
    }),
  },
  'plugins.revokeTrust': {
    params: z.object({
      pluginId: PluginIdSchema,
    }),
    result: z.object({
      ok: z.literal(true),
      trustState: PluginTrustStateSchema,
    }),
  },
  'plugins.remove': {
    params: z.object({
      pluginId: PluginIdSchema,
    }),
    result: z.object({
      ok: z.literal(true),
    }),
  },
}
