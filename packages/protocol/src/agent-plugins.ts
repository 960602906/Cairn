/**
 * Agent 模板插件（ADR-0057）：JSON 插件，装在应用数据目录的 `agent-plugins/` 下。
 */
import { z } from 'zod'
import { AgentDraftFields, LocalizedText } from './agents.js'
import {
  IconRef,
  PluginAuthor,
  PluginOrigin,
  PluginSourceClaim,
  PluginType,
  PROVIDER_PLUGIN_ID_PATTERN,
  PROVIDER_PLUGIN_SCHEMA_VERSION,
} from './providers.js'

export const AGENT_PLUGIN_TYPE = 'agent'
export const AGENT_PLUGIN_SCHEMA_VERSION = PROVIDER_PLUGIN_SCHEMA_VERSION
export const AGENT_PLUGIN_ID_PATTERN = PROVIDER_PLUGIN_ID_PATTERN

const AgentPluginId = z.string().regex(AGENT_PLUGIN_ID_PATTERN)

export const AgentPluginManifest = z.object({
  schemaVersion: z.literal(AGENT_PLUGIN_SCHEMA_VERSION),
  type: PluginType.optional(),
  id: AgentPluginId,
  /** 目录 envelope 显示名（zh-CN 字符串，与官方目录一致）。 */
  name: z.string().trim().min(1).max(80),
  author: PluginAuthor.optional(),
  source: PluginSourceClaim.optional(),
  version: z.string().max(32).optional(),
  description: z.string().max(280).optional(),
  homepage: z
    .string()
    .max(2048)
    .regex(/^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i)
    .optional(),
  icon: IconRef.optional(),
  agent: AgentDraftFields,
  /** JSON Schema 引用（官方目录）；不参与运行时逻辑。 */
  $schema: z.string().max(2048).optional(),
})
export type AgentPluginManifest = z.infer<typeof AgentPluginManifest>

/** 已安装的 Agent 插件（界面用）。 */
export const AgentPluginInfo = z.object({
  id: AgentPluginId,
  name: z.string().min(1).max(80),
  /** 界面显示名：取自 `agent.name`。 */
  displayName: LocalizedText,
  author: z.string().min(1).max(80).optional(),
  origin: PluginOrigin,
  version: z.string().max(32).optional(),
  description: z.string().max(280).optional(),
  homepage: z
    .string()
    .max(2048)
    .regex(/^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i)
    .optional(),
  /** 已解析的目录图标（https/data）或 `agent.icon` 令牌。 */
  icon: z.string().max(2048).optional(),
})
export type AgentPluginInfo = z.infer<typeof AgentPluginInfo>

export const AgentPluginSkipped = z.object({
  file: z.string().min(1).max(260),
  code: z.string().min(1),
})
export type AgentPluginSkipped = z.infer<typeof AgentPluginSkipped>

/** 官方目录中的 Agent 插件项（图标已解析）。 */
export const AgentCatalogItem = z.object({
  id: AgentPluginId,
  name: LocalizedText,
  author: z.string().min(1).max(80).optional(),
  source: z.enum(['official', 'third-party']),
  description: z.string().max(280).optional(),
  version: z.string().max(32).optional(),
  homepage: z
    .string()
    .max(2048)
    .regex(/^https:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i)
    .optional(),
  /** 已解析的目录图标（https/data）或 `agent.icon` 令牌。 */
  icon: z.string().max(2048).optional(),
})
export type AgentCatalogItem = z.infer<typeof AgentCatalogItem>
