/**
 * 团队模板（M7-06，多 Agent 协作 §15，ADR-0020、ADR-0029）。
 *
 * 模板把常用的协作方式打包：一个主控 Agent（`coordinator`）、可被委派的成员（`members`）
 * 与协作模式（`delegate` / `review-loop` / `pipeline`）。与 Agent 一样有草稿、已发布版本与
 * 归档；校验规则在 `@cairn/core` 的 `validateAgentTeam`，这里只管数据形状。
 */
import { z } from 'zod'
import { AgentDraftFields, LocalizedText } from './agents.js'
import { Id } from './common.js'
import { DelegationPolicy } from './delegation.js'
import {
  IconRef,
  IconUrl,
  PluginAuthor,
  PluginOrigin,
  PluginSourceClaim,
  PluginType,
  PROVIDER_PLUGIN_ID_PATTERN,
  PROVIDER_PLUGIN_SCHEMA_VERSION,
} from './providers.js'

/** 协作模式。`delegate` 由主控自由分派；`review-loop` 与 `pipeline` 由运行时固定编排。 */
export const TeamPattern = z.enum(['delegate', 'review-loop', 'pipeline'])
export type TeamPattern = z.infer<typeof TeamPattern>

/**
 * 模板来源：用户模板为 `user`；插件模板为 `official` / `third-party` / `local`（与插件实际来源一致，ADR-0055）。
 */
export const TeamSource = z.enum(['user', 'official', 'third-party', 'local'])
export type TeamSource = z.infer<typeof TeamSource>

/** 团队模板插件（ADR-0055）：JSON 插件，装在应用数据目录的 `team-plugins/` 下。 */
export const TEAM_PLUGIN_TYPE = 'team'
export const TEAM_PLUGIN_SCHEMA_VERSION = PROVIDER_PLUGIN_SCHEMA_VERSION
export const TEAM_PLUGIN_ID_PATTERN = PROVIDER_PLUGIN_ID_PATTERN

const TeamPluginId = z.string().regex(TEAM_PLUGIN_ID_PATTERN)

export const TEAM_MAX_MEMBERS = 50
export const TEAM_MAX_PIPELINE_STAGES = 20
/** 审查循环的轮次上限：再多只会烧预算，收益很低。 */
export const TEAM_MAX_REVIEW_ROUNDS = 10

/** pipeline 的一个固定阶段：`agent` 执行，`dependsOn` 引用同一模板里的阶段 id。 */
export const TeamPipelineStage = z
  .object({
    stage: Id,
    agent: Id,
    dependsOn: z.array(Id).max(TEAM_MAX_PIPELINE_STAGES).optional(),
  })
  .strict()
export type TeamPipelineStage = z.infer<typeof TeamPipelineStage>

/** review-loop：maker 产出，checker 审查，最多 `maxRounds` 轮。 */
export const TeamReviewLoop = z
  .object({
    maker: Id,
    checker: Id,
    maxRounds: z.number().int().min(1).max(TEAM_MAX_REVIEW_ROUNDS),
  })
  .strict()
export type TeamReviewLoop = z.infer<typeof TeamReviewLoop>

const draftFields = {
  name: LocalizedText,
  description: LocalizedText,
  /** 主控 Agent：实际运行以它为根运行，它必须启用委派。 */
  coordinator: Id,
  /** 可被委派的 Agent；不含主控自身。 */
  members: z.array(Id).max(TEAM_MAX_MEMBERS),
  pattern: TeamPattern,
  pipeline: z.array(TeamPipelineStage).max(TEAM_MAX_PIPELINE_STAGES).optional(),
  reviewLoop: TeamReviewLoop.optional(),
  /** 模板对委派策略的覆盖；省略的字段沿用主控 Agent 的设置。 */
  delegation: DelegationPolicy.partial().optional(),
} as const

/** 草稿字段（不含 id 与时间戳）。 */
export const TeamDraftFields = z.object(draftFields).strict()
export type TeamDraftFields = z.infer<typeof TeamDraftFields>

/** 插件捆绑的 Agent：非内置条目必须带 `id`。 */
export const TeamPluginBundledAgent = AgentDraftFields.extend({ id: Id })
export type TeamPluginBundledAgent = z.infer<typeof TeamPluginBundledAgent>

export const TeamPluginManifest = z
  .object({
    schemaVersion: z.literal(TEAM_PLUGIN_SCHEMA_VERSION),
    type: PluginType.optional(),
    id: TeamPluginId,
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
    team: TeamDraftFields,
    agents: z.array(TeamPluginBundledAgent).max(32).optional(),
  })
  .refine(
    (plugin) =>
      plugin.agents === undefined ||
      new Set(plugin.agents.map((agent) => agent.id)).size === plugin.agents.length,
    { message: 'duplicate agent id', path: ['agents'] },
  )
export type TeamPluginManifest = z.infer<typeof TeamPluginManifest>

/** 已安装的团队插件（界面用）。 */
export const TeamPluginInfo = z.object({
  id: TeamPluginId,
  name: z.string().min(1).max(80),
  /** 界面显示名：取自 `team.name`，不是 envelope 的 `name`。 */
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
  icon: IconUrl.optional(),
  team: TeamDraftFields,
  bundledAgentIds: z.array(Id).max(32),
})
export type TeamPluginInfo = z.infer<typeof TeamPluginInfo>

export const TeamPluginSkipped = z.object({
  file: z.string().min(1).max(260),
  code: z.string().min(1),
})
export type TeamPluginSkipped = z.infer<typeof TeamPluginSkipped>

/** 安装预览：需要导入的捆绑 Agent 与本机已有的 id。 */
export const TeamPluginInstallAgentPreview = z.object({
  toImport: z.array(z.object({ id: Id, name: LocalizedText })),
  existing: z.array(Id),
})
export type TeamPluginInstallAgentPreview = z.infer<typeof TeamPluginInstallAgentPreview>

/** 官方目录中的团队插件项（图标已解析）。 */
export const TeamCatalogItem = z.object({
  id: TeamPluginId,
  /** 列表显示名：`team.name`（目录项可带 `teamName`），不显示 envelope `name`。 */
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
  icon: IconUrl.optional(),
})
export type TeamCatalogItem = z.infer<typeof TeamCatalogItem>

/** 已保存的草稿。 */
export const TeamDraft = z.object({ id: Id, ...draftFields }).strict()
export type TeamDraft = z.infer<typeof TeamDraft>

/** 保存草稿的输入：新模板可以不给 id。 */
export const TeamDraftInput = z.object({ id: Id.optional(), ...draftFields }).strict()
export type TeamDraftInput = z.infer<typeof TeamDraftInput>

/** 已发布的某个版本。 */
export const AgentTeam = z
  .object({
    id: Id,
    version: z.number().int().positive(),
    ...draftFields,
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    schemaVersion: z.literal(1),
  })
  .strict()
export type AgentTeam = z.infer<typeof AgentTeam>

export const AgentTeamSummary = z.object({
  teamId: Id,
  source: TeamSource,
  name: LocalizedText,
  description: LocalizedText,
  pattern: TeamPattern,
  coordinator: Id,
  memberCount: z.number().int().nonnegative(),
  archived: z.boolean(),
  /** 从未发布过的模板是 `draft`。 */
  status: z.enum(['draft', 'published']),
  /** 最新的已发布版本；从未发布为 0。 */
  version: z.number().int().nonnegative(),
  hasDraft: z.boolean(),
  updatedAt: z.number().int().nonnegative(),
})
export type AgentTeamSummary = z.infer<typeof AgentTeamSummary>

/** 普通会话绑定的团队模板：以这个已发布版本的主控为根运行，每一轮并入协作说明。 */
export const SessionTeamBinding = z.object({
  teamId: Id,
  name: LocalizedText,
  version: z.number().int().positive(),
  pattern: TeamPattern,
})
export type SessionTeamBinding = z.infer<typeof SessionTeamBinding>

/** 校验问题：`path` 指向字段，`code` 由界面翻译。 */
export const TeamValidationIssue = z.object({
  path: z.string().min(1),
  code: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})
export type TeamValidationIssue = z.infer<typeof TeamValidationIssue>

export const TeamValidationResult = z.object({
  ok: z.boolean(),
  errors: z.array(TeamValidationIssue),
  warnings: z.array(TeamValidationIssue),
})
export type TeamValidationResult = z.infer<typeof TeamValidationResult>

/** 一份模板的当前状态：草稿优先，已发布版本用于对比与会话选择。 */
export const AgentTeamDetail = z.object({
  teamId: Id,
  source: TeamSource,
  archived: z.boolean(),
  draft: TeamDraft.optional(),
  published: AgentTeam.optional(),
  validation: TeamValidationResult,
})
export type AgentTeamDetail = z.infer<typeof AgentTeamDetail>

export const AgentTeamVersionSummary = z.object({
  version: z.number().int().positive(),
  publishedAt: z.number().int().nonnegative(),
  name: LocalizedText,
  description: LocalizedText,
  pattern: TeamPattern,
  memberCount: z.number().int().nonnegative(),
})
export type AgentTeamVersionSummary = z.infer<typeof AgentTeamVersionSummary>
