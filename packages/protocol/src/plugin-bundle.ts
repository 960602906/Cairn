/**
 * 统一声明式插件包协议（ADR-0072，M16-01）。
 */
import { z } from 'zod'
import { Timestamp } from './common.js'

export const PLUGIN_MANIFEST_FILENAME = 'cairn-plugin.json'
export const PLUGIN_MAX_FILES = 200
export const PLUGIN_MAX_TOTAL_BYTES = 20 * 1024 * 1024

export const PluginIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/)
export type PluginId = z.infer<typeof PluginIdSchema>

export const PluginContributesSchema = z
  .object({
    skills: z.string().min(1).max(200).optional(),
    rules: z.string().min(1).max(200).optional(),
    commands: z.string().min(1).max(200).optional(),
    agents: z.string().min(1).max(200).optional(),
    hooks: z.string().min(1).max(200).optional(),
    mcp: z.string().min(1).max(200).optional(),
  })
  .strict()
export type PluginContributes = z.infer<typeof PluginContributesSchema>

export const PluginManifestSchema = z.object({
  schemaVersion: z.literal(1),
  id: PluginIdSchema,
  version: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  license: z.string().max(64).optional(),
  cairnVersion: z.string().max(64).optional(),
  contributes: PluginContributesSchema.default({}),
})
export type PluginManifest = z.infer<typeof PluginManifestSchema>

export const PluginSourceTypeSchema = z.enum(['local', 'archive', 'git'])
export type PluginSourceType = z.infer<typeof PluginSourceTypeSchema>

export const PluginTrustStateSchema = z.enum(['text_only', 'untrusted', 'trusted', 'hash_changed'])
export type PluginTrustState = z.infer<typeof PluginTrustStateSchema>

export const PluginCapabilitySummarySchema = z.object({
  skills: z.array(z.string()),
  rules: z.array(z.string()),
  commands: z.array(z.string()),
  agents: z.array(z.string()),
  hookCommands: z.array(z.string()),
  mcpServers: z.array(z.string()),
  hasExecutable: z.boolean(),
})
export type PluginCapabilitySummary = z.infer<typeof PluginCapabilitySummarySchema>

export const PluginBundleSummarySchema = z.object({
  id: PluginIdSchema,
  version: z.string(),
  name: z.string(),
  description: z.string(),
  license: z.string().optional(),
  sourceType: PluginSourceTypeSchema,
  sourceRef: z.string(),
  installPath: z.string(),
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  trustedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  trustState: PluginTrustStateSchema,
  enabledGlobal: z.boolean(),
  projectEnabled: z.boolean().optional(),
  capabilities: PluginCapabilitySummarySchema,
  installedAt: Timestamp,
  updatedAt: Timestamp,
})
export type PluginBundleSummary = z.infer<typeof PluginBundleSummarySchema>
