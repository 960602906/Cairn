/**
 * 团队模板插件（ADR-0055）：只有数据的 JSON 文件，展开为已发布的团队模板。
 */
import {
  TEAM_PLUGIN_SCHEMA_VERSION,
  TEAM_PLUGIN_TYPE,
  TeamPluginManifest,
  type AgentTeam,
  type PluginOrigin,
  type TeamDraftFields,
  type TeamPluginInfo,
  type TeamSource,
} from '@cairn/protocol'
import {
  claimsOfficial,
  isIconUrl,
  PROVIDER_PLUGIN_MAX_BYTES,
  resolveAssetUrl,
} from './provider-plugins.js'
import { validateAgentTeam, type TeamValidationContext } from './teams.js'

export { claimsOfficial }

export const TeamPluginErrorCode = {
  Invalid: 'teams.plugin.invalid',
  UnsupportedVersion: 'teams.plugin.unsupported_version',
  TooLarge: 'teams.plugin.too_large',
  Duplicate: 'teams.plugin.duplicate',
  NotFound: 'teams.plugin.not_found',
  UnsupportedType: 'teams.plugin.unsupported_type',
} as const
export type TeamPluginErrorCode = (typeof TeamPluginErrorCode)[keyof typeof TeamPluginErrorCode]

/** 与供应商插件相同的大小上限。 */
export const TEAM_PLUGIN_MAX_BYTES = PROVIDER_PLUGIN_MAX_BYTES

export class TeamPluginError extends Error {
  constructor(
    readonly code: TeamPluginErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(message)
    this.name = 'TeamPluginError'
  }
}

const displayIcon = (icon: string | undefined) =>
  icon !== undefined && isIconUrl(icon) ? { icon } : {}

/** 解析并校验插件文件的文本（不写盘、不校验成员 Agent 是否存在）。 */
export function parseTeamPlugin(text: string): TeamPluginManifest {
  if (text.length > TEAM_PLUGIN_MAX_BYTES) {
    throw new TeamPluginError(TeamPluginErrorCode.TooLarge, 'The plugin file is too large.')
  }
  let json: unknown
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new TeamPluginError(TeamPluginErrorCode.Invalid, 'The plugin is not valid JSON.')
  }
  const version = (json as { schemaVersion?: unknown } | null)?.schemaVersion
  if (typeof version === 'number' && version !== TEAM_PLUGIN_SCHEMA_VERSION) {
    throw new TeamPluginError(
      TeamPluginErrorCode.UnsupportedVersion,
      `Unsupported plugin schemaVersion ${version}.`,
    )
  }
  const type = (json as { type?: unknown } | null)?.type
  if (type !== undefined && type !== TEAM_PLUGIN_TYPE) {
    throw new TeamPluginError(
      TeamPluginErrorCode.UnsupportedType,
      `This plugin is of type ${JSON.stringify(type)}; this Cairn only installs team plugins.`,
    )
  }
  const parsed = TeamPluginManifest.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    const path = issue.path.join('.')
    throw new TeamPluginError(
      TeamPluginErrorCode.Invalid,
      `Invalid plugin${path ? ` at ${path}` : ''}: ${issue.message}`,
      path || undefined,
    )
  }
  return parsed.data
}

/** 把插件中的相对图标解析成 https 地址。 */
export function resolveTeamPluginIcons(
  manifest: TeamPluginManifest,
  base: string | undefined,
): TeamPluginManifest {
  const icon = manifest.icon === undefined ? undefined : resolveAssetUrl(manifest.icon, base)
  const { icon: _icon, ...rest } = manifest
  return { ...rest, ...(icon ? { icon } : {}) }
}

/** 插件 manifest 的 `version` 字符串 → 已发布模板的整数版本，默认 1。 */
export function teamPluginPublishedVersion(version: string | undefined): number {
  if (version === undefined || version.trim() === '') return 1
  const leading = /^(\d+)/.exec(version.trim())
  if (!leading) return 1
  const parsed = Number.parseInt(leading[1]!, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

/** 插件 → 界面使用的信息。 */
export function teamPluginInfo(
  manifest: TeamPluginManifest,
  origin: PluginOrigin = 'local',
): TeamPluginInfo {
  const bundledAgentIds = (manifest.agents ?? []).map((agent) => agent.id)
  return {
    id: manifest.id,
    name: manifest.name,
    displayName: manifest.team.name,
    ...(manifest.author ? { author: manifest.author } : {}),
    origin,
    ...(manifest.version ? { version: manifest.version } : {}),
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    ...displayIcon(manifest.icon),
    team: manifest.team,
    bundledAgentIds,
  }
}

/** 插件来源 → 团队模板的 `source` 字段。 */
export const teamSourceFromOrigin = (origin: PluginOrigin): TeamSource => origin

/** 已安装插件 → 会话可选用的 `AgentTeam`。 */
export function teamPluginAgentTeam(manifest: TeamPluginManifest): AgentTeam {
  const version = teamPluginPublishedVersion(manifest.version)
  const { team } = manifest
  return {
    id: manifest.id,
    version,
    ...team,
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: 1,
  }
}

/** 安装前校验团队模板（成员 Agent 必须可解析）。 */
export function validateTeamPluginForInstall(
  manifest: TeamPluginManifest,
  context: TeamValidationContext,
): void {
  const validation = validateAgentTeam(manifest.team, context)
  if (!validation.ok) {
    const issue = validation.errors[0]!
    throw new TeamPluginError(
      TeamPluginErrorCode.Invalid,
      `Invalid team template: ${issue.code}`,
      issue.path,
    )
  }
}