/**
 * 插件仓库目录（Plugin Repository Catalog）协议（ADR-0072，M16-01）。
 *
 * 静态 JSON 索引，列出可从 Git 仓库一键安装的声明式插件包。
 */
import { z } from 'zod'
import { PluginCapabilitySummarySchema, PluginIdSchema } from './plugin-bundle.js'

/** Cairn 官方插件仓库目录（用户可在设置中覆盖为自建目录 URL）。 */
export const DEFAULT_PLUGIN_CATALOG_URL =
  'https://raw.githubusercontent.com/960602906/cairn-plugins/main/index.json'

export const PluginCatalogEntrySchema = z.object({
  id: PluginIdSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  version: z.string().min(1).max(64),
  author: z.string().max(120).optional(),
  repoUrl: z.string().min(1).max(1_000),
  ref: z.string().min(1).max(256),
  subpath: z.string().min(1).max(500).optional(),
  license: z.string().max(64).optional(),
  /** 目录中的能力摘要（展示用；安装后仍以扫描 `cairn-plugin.json` 为准）。 */
  capabilities: PluginCapabilitySummarySchema.optional(),
  tags: z.array(z.string().min(1).max(64)).max(20).optional(),
})
export type PluginCatalogEntry = z.infer<typeof PluginCatalogEntrySchema>

export const PluginCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string().max(64).optional(),
  plugins: z.array(PluginCatalogEntrySchema),
})
export type PluginCatalog = z.infer<typeof PluginCatalogSchema>

/** 用户配置的目录 URL，未配置时回退官方默认目录。 */
export function resolvePluginCatalogUrl(configured: string | undefined): string {
  const trimmed = configured?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_PLUGIN_CATALOG_URL
}

/** 官方目录 + 可选自定义目录（去重 URL，自定义追加在官方之后）。 */
export function listPluginCatalogSourceUrls(configured: string | undefined): readonly string[] {
  const trimmed = configured?.trim()
  if (!trimmed || trimmed === DEFAULT_PLUGIN_CATALOG_URL) return [DEFAULT_PLUGIN_CATALOG_URL]
  return [DEFAULT_PLUGIN_CATALOG_URL, trimmed]
}

/** Git 安装源的规范化 JSON（持久化在 `sourceRef` 中）。 */
export const PluginGitSourceRefSchema = z.object({
  repoUrl: z.string().min(1).max(1_000),
  ref: z.string().min(1).max(256),
  subpath: z.string().min(1).max(500).optional(),
})
export type PluginGitSourceRef = z.infer<typeof PluginGitSourceRefSchema>
