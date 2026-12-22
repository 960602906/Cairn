import { z } from 'zod'
import { Id } from '../../common.js'
import {
  PluginBundleSummarySchema,
  PluginIdSchema,
  PluginSourceTypeSchema,
  PluginTrustStateSchema,
} from '../../plugin-bundle.js'
import { PluginCatalogEntrySchema, PluginCatalogSchema } from '../../plugin-catalog.js'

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
  'plugins.getCatalogUrl': {
    params: z.object({}),
    result: z.object({
      /** 实际用于拉取目录的有效 URL（未自定义时为官方默认目录）。 */
      catalogUrl: z.string().url().max(1_000),
      configuredCatalogUrl: z.string().url().max(1_000).optional(),
      /** 拉取目录时合并的源列表（始终包含官方默认目录）。 */
      catalogSourceUrls: z.array(z.string().url().max(1_000)).min(1),
    }),
  },
  'plugins.setCatalogUrl': {
    params: z.object({
      catalogUrl: z.string().max(1_000).nullable(),
    }),
    result: z.object({
      ok: z.literal(true),
      catalogUrl: z.string().url().max(1_000),
      configuredCatalogUrl: z.string().url().max(1_000).optional(),
      catalogSourceUrls: z.array(z.string().url().max(1_000)).min(1),
    }),
  },
  'plugins.fetchCatalog': {
    params: z.object({
      catalogUrl: z.string().min(1).max(1_000).optional(),
    }),
    result: z.object({
      catalog: PluginCatalogSchema,
    }),
  },
  'plugins.installCatalogEntry': {
    params: z.object({
      entry: PluginCatalogEntrySchema,
    }),
    result: z.object({
      plugin: PluginBundleSummarySchema,
    }),
  },
}
