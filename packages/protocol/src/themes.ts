/**
 * 声明式主题插件（与 ADR-0050 官方插件目录共用仓库与安全边界）。
 *
 * - 一个主题插件是一个纯数据 JSON 文件（`type: "theme"`），不含代码，只声明白名单内的 CSS 设计令牌。
 * - 支持两种主题条目：
 *   1. 单色主题：声明 `appearance: "light" | "dark"` 与 `tokens`（选中后固定为该明暗）。
 *   2. 双色自适应主题：同时声明 `light` 与 `dark` 两套令牌（选中后可跟随系统浅/深自动切换）。
 * - 严格校验令牌名与值格式，拒绝分号、大括号、注释及远程 `url(...)`，保持界面 CSP 边界。
 */
import { z } from 'zod'
import {
  HTTPS_URL_PATTERN,
  ICON_DATA_URL_PATTERN,
  PluginAuthor,
  PluginOrigin,
  PluginSourceClaim,
  PROVIDER_PLUGIN_ID_PATTERN,
  RELATIVE_ASSET_PATTERN,
} from './providers.js'

/** 当前支持的主题插件格式版本。 */
export const THEME_PLUGIN_SCHEMA_VERSION = 1

/** 官方目录中主题插件的 `type` 字段值。 */
export const THEME_PLUGIN_TYPE = 'theme'

/** 主题引用格式：`<插件 id>.<主题 id>`。 */
export const THEME_PLUGIN_REF_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
export const ThemePluginRef = z.string().regex(THEME_PLUGIN_REF_PATTERN)
export type ThemePluginRef = z.infer<typeof ThemePluginRef>

const ThemePluginId = z.string().regex(PROVIDER_PLUGIN_ID_PATTERN)
const ThemeHttpsUrl = z.string().max(2048).regex(HTTPS_URL_PATTERN)
const ThemeIconUrl = z
  .string()
  .max(64 * 1024)
  .refine((value) => HTTPS_URL_PATTERN.test(value) || ICON_DATA_URL_PATTERN.test(value), {
    message: 'icon must be an https URL or data:image',
  })
const ThemeIconRef = z
  .string()
  .max(64 * 1024)
  .refine(
    (value) =>
      HTTPS_URL_PATTERN.test(value) ||
      ICON_DATA_URL_PATTERN.test(value) ||
      RELATIVE_ASSET_PATTERN.test(value),
    { message: 'icon must be an https URL, data:image, or relative path' },
  )

/** 允许主题插件覆盖的 CSS 设计令牌白名单（与 `tokens.css` 对齐）。 */
export const THEME_TOKEN_NAMES = [
  '--chrome',
  '--chrome-glow',
  '--paper',
  '--raise',
  '--sunk',
  '--sunk2',
  '--hover',
  '--press',
  '--scrim',
  '--scrim-soft',
  '--hair',
  '--hair2',
  '--top-glint',
  '--kbd-bg',
  '--kbd-edge',
  '--chip-bg',
  '--fg',
  '--fg2',
  '--muted',
  '--faint',
  '--ink',
  '--ink-fg',
  '--accent',
  '--accent-soft',
  '--brand-accent',
  '--danger-fg',
  '--switch-thumb',
  '--ok',
  '--ok-soft',
  '--warn',
  '--warn-soft',
  '--danger',
  '--danger-soft',
  '--code-bg',
  '--code-head',
  '--gutter',
  '--gutter-bg',
  '--line-hl',
  '--add-bg',
  '--add-gut',
  '--add-word',
  '--add-fg',
  '--del-bg',
  '--del-gut',
  '--del-word',
  '--del-fg',
  '--hunk-bg',
  '--hunk-fg',
  '--tk-k',
  '--tk-f',
  '--tk-s',
  '--tk-n',
  '--tk-c',
  '--tk-p',
  '--tk-t',
  '--tk-pr',
  '--tk-v',
  '--term-bg',
  '--term-fg',
  '--term-dim',
  '--term-ok',
  '--term-acc',
  '--term-line',
  '--term-err',
  '--term-c0',
  '--term-c1',
  '--term-c2',
  '--term-c3',
  '--term-c4',
  '--term-c5',
  '--term-c6',
  '--term-c7',
  '--term-c8',
  '--term-c9',
  '--term-c10',
  '--term-c11',
  '--term-c12',
  '--term-c13',
  '--term-c14',
  '--term-c15',
  '--sh-1',
  '--sh-2',
  '--sh-3',
  '--sh-raise',
  '--select-chevron',
] as const

export type ThemeTokenName = (typeof THEME_TOKEN_NAMES)[number]

const ALLOWED_TOKEN_SET: ReadonlySet<string> = new Set(THEME_TOKEN_NAMES)

const FORBIDDEN_CSS_VALUE = /[;{}\r\n]|\/\*|\*\/|@import|expression\s*\(|javascript:/i
const REMOTE_URL_PATTERN = /url\s*\(/i
const SAFE_CHEVRON_SVG_URL = /^url\((['"])data:image\/svg\+xml,[^"'<>\\\r\n;{}]{1,2048}\1\)$/

/** 校验单个令牌值是否安全（禁止 CSS 注入与外链）。 */
export function isSafeThemeTokenValue(name: string, value: string): boolean {
  if (!ALLOWED_TOKEN_SET.has(name)) return false
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (name === '--select-chevron') {
    return SAFE_CHEVRON_SVG_URL.test(trimmed) && !/<script/i.test(trimmed)
  }
  if (trimmed.length > 240) return false
  if (FORBIDDEN_CSS_VALUE.test(trimmed)) return false
  if (REMOTE_URL_PATTERN.test(trimmed)) return false
  return true
}

/** 主题令牌映射：键必须在白名单内，值必须通过安全校验。 */
export const ThemeTokens = z.record(z.string(), z.string()).superRefine((tokens, ctx) => {
  const entries = Object.entries(tokens)
  if (entries.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'tokens must contain at least one design token',
    })
    return
  }
  for (const [name, value] of entries) {
    if (!ALLOWED_TOKEN_SET.has(name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [name],
        message: `unknown theme token "${name}"`,
      })
      continue
    }
    if (!isSafeThemeTokenValue(name, value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [name],
        message: `invalid CSS value for "${name}"`,
      })
    }
  }
})
export type ThemeTokens = z.infer<typeof ThemeTokens>

export const ThemeAppearance = z.enum(['light', 'dark'])
export type ThemeAppearance = z.infer<typeof ThemeAppearance>

export const ThemeMode = z.enum(['light', 'dark', 'adaptive'])
export type ThemeMode = z.infer<typeof ThemeMode>

/** 插件中的一套主题：支持单色（`appearance` + `tokens`）或双色自适应（`light` + `dark`）。 */
export const ThemePluginEntry = z
  .object({
    id: ThemePluginId,
    name: z.string().trim().min(1).max(80),
    description: z.string().max(200).optional(),
    appearance: ThemeAppearance.optional(),
    tokens: ThemeTokens.optional(),
    light: ThemeTokens.optional(),
    dark: ThemeTokens.optional(),
  })
  .superRefine((entry, ctx) => {
    const hasSingle = entry.tokens !== undefined
    const hasDual = entry.light !== undefined || entry.dark !== undefined
    if (hasSingle && hasDual) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'use either appearance+tokens (single mode) or light+dark (adaptive mode), not both',
      })
      return
    }
    if (hasSingle) {
      if (!entry.appearance) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['appearance'],
          message: 'single-mode theme requires appearance ("light" or "dark")',
        })
      }
      return
    }
    if (!entry.light || !entry.dark) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'theme must provide either appearance+tokens or both light and dark tokens',
      })
    }
  })
export type ThemePluginEntry = z.infer<typeof ThemePluginEntry>

/** 主题插件清单：一个 JSON 文件，声明一套或多套主题配色。 */
export const ThemePluginManifest = z
  .object({
    schemaVersion: z.literal(THEME_PLUGIN_SCHEMA_VERSION),
    type: z.literal(THEME_PLUGIN_TYPE),
    id: ThemePluginId,
    name: z.string().trim().min(1).max(80),
    author: PluginAuthor.optional(),
    source: PluginSourceClaim.optional(),
    version: z.string().max(32).optional(),
    description: z.string().max(280).optional(),
    homepage: ThemeHttpsUrl.optional(),
    icon: ThemeIconRef.optional(),
    themes: z.array(ThemePluginEntry).min(1).max(32),
  })
  .refine((plugin) => new Set(plugin.themes.map((t) => t.id)).size === plugin.themes.length, {
    message: 'duplicate theme id',
    path: ['themes'],
  })
export type ThemePluginManifest = z.infer<typeof ThemePluginManifest>

/** 用于设置页与安装预览的色块摘要。 */
export const ThemeSwatches = z.object({
  chrome: z.string().min(1).max(64),
  paper: z.string().min(1).max(64),
  raise: z.string().min(1).max(64),
  accent: z.string().min(1).max(64),
  fg: z.string().min(1).max(64),
})
export type ThemeSwatches = z.infer<typeof ThemeSwatches>

/** 展开后的主题条目（界面使用）。 */
export const ThemePluginTheme = z.object({
  /** `<插件 id>.<主题 id>`，全局唯一。 */
  id: ThemePluginRef,
  pluginId: ThemePluginId,
  name: z.string().min(1).max(80),
  description: z.string().max(200).optional(),
  mode: ThemeMode,
  light: ThemeTokens.optional(),
  dark: ThemeTokens.optional(),
  swatches: ThemeSwatches,
  /** 自适应主题附带浅/深两套色块，方便预览对比。 */
  lightSwatches: ThemeSwatches.optional(),
  darkSwatches: ThemeSwatches.optional(),
})
export type ThemePluginTheme = z.infer<typeof ThemePluginTheme>

/** 已安装的主题插件（界面使用）。 */
export const ThemePluginInfo = z.object({
  id: ThemePluginId,
  name: z.string().min(1).max(80),
  author: z.string().min(1).max(80).optional(),
  origin: PluginOrigin,
  version: z.string().max(32).optional(),
  description: z.string().max(280).optional(),
  homepage: ThemeHttpsUrl.optional(),
  icon: ThemeIconUrl.optional(),
  themes: z.array(ThemePluginTheme).max(32),
})
export type ThemePluginInfo = z.infer<typeof ThemePluginInfo>
