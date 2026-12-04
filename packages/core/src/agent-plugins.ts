/**
 * Agent 模板插件（ADR-0057）：JSON 文件展开为已发布的 Agent 定义。
 */
import {
  AGENT_PLUGIN_SCHEMA_VERSION,
  AGENT_PLUGIN_TYPE,
  AgentPluginManifest,
  type AgentDefinition,
  type AgentSource,
  type AgentPluginInfo,
  type PluginOrigin,
} from '@cairn/protocol'
import {
  claimsOfficial,
  isIconUrl,
  PROVIDER_PLUGIN_MAX_BYTES,
  resolveAssetUrl,
} from './provider-plugins.js'
import {
  officialAgentTemplates,
  validateAgentDefinition,
  type AgentValidationContext,
} from './agents.js'

export { claimsOfficial }

export const AgentPluginErrorCode = {
  Invalid: 'agents.plugin.invalid',
  UnsupportedVersion: 'agents.plugin.unsupported_version',
  TooLarge: 'agents.plugin.too_large',
  Duplicate: 'agents.plugin.duplicate',
  NotFound: 'agents.plugin.not_found',
  UnsupportedType: 'agents.plugin.unsupported_type',
  UserAgentOccupied: 'agents.plugin.user_agent_occupied',
} as const
export type AgentPluginErrorCode = (typeof AgentPluginErrorCode)[keyof typeof AgentPluginErrorCode]

export const AGENT_PLUGIN_MAX_BYTES = PROVIDER_PLUGIN_MAX_BYTES

export class AgentPluginError extends Error {
  constructor(
    readonly code: AgentPluginErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(message)
    this.name = 'AgentPluginError'
  }
}

const officialIconTokenById = (): Readonly<Record<string, string | undefined>> => {
  const out: Record<string, string | undefined> = {}
  for (const { id, fields } of officialAgentTemplates()) {
    if (fields.icon) out[id] = fields.icon
  }
  return out
}

let cachedOfficialIconTokens: Readonly<Record<string, string | undefined>> | undefined

const officialIconToken = (id: string): string | undefined => {
  cachedOfficialIconTokens ??= officialIconTokenById()
  return cachedOfficialIconTokens[id]
}

/** 目录列表：envelope 图片优先，其次索引 `agentIcon`，最后已捆绑官方模板的 `agent.icon`。 */
export function agentCatalogDisplayIcon(input: {
  readonly id: string
  readonly envelopeIcon?: string | undefined
  readonly agentIcon?: string | undefined
}): string | undefined {
  if (input.envelopeIcon !== undefined && isIconUrl(input.envelopeIcon)) {
    return input.envelopeIcon
  }
  const fromIndex = input.agentIcon?.trim()
  if (fromIndex) return fromIndex
  return officialIconToken(input.id)
}

/** 已安装/预览插件：envelope 图片优先，否则 `agent.icon`（含官方模板回退）。 */
export function agentPluginDisplayIcon(
  manifest: Pick<AgentPluginManifest, 'id' | 'icon' | 'agent'>,
): string | undefined {
  if (manifest.icon !== undefined && isIconUrl(manifest.icon)) {
    return manifest.icon
  }
  const token = manifest.agent.icon?.trim()
  if (token) return token
  return officialIconToken(manifest.id)
}

export function parseAgentPlugin(text: string): AgentPluginManifest {
  if (text.length > AGENT_PLUGIN_MAX_BYTES) {
    throw new AgentPluginError(AgentPluginErrorCode.TooLarge, 'The plugin file is too large.')
  }
  let json: unknown
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new AgentPluginError(AgentPluginErrorCode.Invalid, 'The plugin is not valid JSON.')
  }
  const version = (json as { schemaVersion?: unknown } | null)?.schemaVersion
  if (typeof version === 'number' && version !== AGENT_PLUGIN_SCHEMA_VERSION) {
    throw new AgentPluginError(
      AgentPluginErrorCode.UnsupportedVersion,
      `Unsupported plugin schemaVersion ${version}.`,
    )
  }
  const type = (json as { type?: unknown } | null)?.type
  if (type !== undefined && type !== AGENT_PLUGIN_TYPE) {
    throw new AgentPluginError(
      AgentPluginErrorCode.UnsupportedType,
      `This plugin is of type ${JSON.stringify(type)}; this Cairn only installs agent plugins.`,
    )
  }
  const parsed = AgentPluginManifest.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    const path = issue.path.join('.')
    throw new AgentPluginError(
      AgentPluginErrorCode.Invalid,
      `Invalid plugin${path ? ` at ${path}` : ''}: ${issue.message}`,
      path || undefined,
    )
  }
  return parsed.data
}

export function resolveAgentPluginIcons(
  manifest: AgentPluginManifest,
  base: string | undefined,
): AgentPluginManifest {
  const icon = manifest.icon === undefined ? undefined : resolveAssetUrl(manifest.icon, base)
  const { icon: _icon, ...rest } = manifest
  return { ...rest, ...(icon ? { icon } : {}) }
}

export function agentPluginPublishedVersion(version: string | undefined): number {
  if (version === undefined || version.trim() === '') return 1
  const leading = /^(\d+)/.exec(version.trim())
  if (!leading) return 1
  const parsed = Number.parseInt(leading[1]!, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

export function agentPluginInfo(
  manifest: AgentPluginManifest,
  origin: PluginOrigin = 'local',
): AgentPluginInfo {
  return {
    id: manifest.id,
    name: manifest.name,
    displayName: manifest.agent.name,
    ...(manifest.author ? { author: manifest.author } : {}),
    origin,
    ...(manifest.version ? { version: manifest.version } : {}),
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    ...(() => {
      const icon = agentPluginDisplayIcon(manifest)
      return icon ? { icon } : {}
    })(),
  }
}

export const agentSourceFromOrigin = (origin: PluginOrigin): AgentSource =>
  origin === 'local' ? 'local' : origin

export function agentPluginDefinition(
  manifest: AgentPluginManifest,
  origin: PluginOrigin,
): AgentDefinition {
  const version = agentPluginPublishedVersion(manifest.version)
  return {
    id: manifest.id,
    version,
    source: agentSourceFromOrigin(origin),
    status: 'published',
    ...manifest.agent,
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: 1,
  }
}

export function validateAgentPluginForInstall(
  manifest: AgentPluginManifest,
  context: AgentValidationContext,
): void {
  const validation = validateAgentDefinition(manifest.agent, context)
  if (!validation.ok) {
    const issue = validation.errors[0]!
    throw new AgentPluginError(
      AgentPluginErrorCode.Invalid,
      `Invalid agent template: ${issue.code}`,
      issue.path,
    )
  }
}
