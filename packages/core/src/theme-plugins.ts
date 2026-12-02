/**
 * 声明式主题插件解析与展开（与 `provider-plugins.ts` 保持同一模式）。
 *
 * - 只处理纯数据，不读写文件；扫描与安装在主进程（`theme-plugin-service`）。
 * - 主题条目 id 展开为 `<插件 id>.<条目 id>`，避免与内置或其它插件冲突。
 */
import {
  THEME_PLUGIN_SCHEMA_VERSION,
  THEME_PLUGIN_TYPE,
  ThemePluginManifest,
  type PluginOrigin,
  type ThemePluginEntry,
  type ThemePluginInfo,
  type ThemePluginTheme,
  type ThemeSwatches,
  type ThemeTokens,
} from '@cairn/protocol'
import { isIconUrl, resolveAssetUrl } from './provider-plugins.js'

export const ThemePluginErrorCode = {
  Invalid: 'themes.plugin.invalid',
  UnsupportedVersion: 'themes.plugin.unsupported_version',
  TooLarge: 'themes.plugin.too_large',
  Duplicate: 'themes.plugin.duplicate',
  NotFound: 'themes.plugin.not_found',
  UnsupportedType: 'themes.plugin.unsupported_type',
} as const
export type ThemePluginErrorCode = (typeof ThemePluginErrorCode)[keyof typeof ThemePluginErrorCode]

/** 主题插件文件的大小上限。 */
export const THEME_PLUGIN_MAX_BYTES = 256 * 1024

export class ThemePluginError extends Error {
  constructor(
    readonly code: ThemePluginErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(message)
    this.name = 'ThemePluginError'
  }
}

export const DEFAULT_DARK_SWATCHES: ThemeSwatches = {
  chrome: '#0a0c10',
  paper: '#0f1217',
  raise: '#151a21',
  accent: '#8b93ff',
  fg: '#edf0f6',
}

export const DEFAULT_LIGHT_SWATCHES: ThemeSwatches = {
  chrome: '#f5f5f6',
  paper: '#ffffff',
  raise: '#ffffff',
  accent: '#18181b',
  fg: '#18181b',
}

/** 解析并校验主题插件 JSON 文本。 */
export function parseThemePlugin(text: string): ThemePluginManifest {
  if (text.length > THEME_PLUGIN_MAX_BYTES) {
    throw new ThemePluginError(ThemePluginErrorCode.TooLarge, 'The theme plugin file is too large.')
  }
  let json: unknown
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new ThemePluginError(ThemePluginErrorCode.Invalid, 'The theme plugin is not valid JSON.')
  }
  const version = (json as { schemaVersion?: unknown } | null)?.schemaVersion
  if (typeof version === 'number' && version !== THEME_PLUGIN_SCHEMA_VERSION) {
    throw new ThemePluginError(
      ThemePluginErrorCode.UnsupportedVersion,
      `Unsupported theme plugin schemaVersion ${version}.`,
    )
  }
  const type = (json as { type?: unknown } | null)?.type
  if (type !== THEME_PLUGIN_TYPE) {
    throw new ThemePluginError(
      ThemePluginErrorCode.UnsupportedType,
      `This plugin is of type ${JSON.stringify(type)}; expected "${THEME_PLUGIN_TYPE}".`,
    )
  }
  const parsed = ThemePluginManifest.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    const path = issue.path.join('.')
    throw new ThemePluginError(
      ThemePluginErrorCode.Invalid,
      `Invalid theme plugin${path ? ` at ${path}` : ''}: ${issue.message}`,
      path || undefined,
    )
  }
  return parsed.data
}

/** 把主题插件中的相对图标解析成 https 地址；解析不了的去掉。 */
export function resolveThemePluginIcon(
  manifest: ThemePluginManifest,
  base: string | undefined,
): ThemePluginManifest {
  const icon = manifest.icon === undefined ? undefined : resolveAssetUrl(manifest.icon, base)
  const { icon: _icon, ...rest } = manifest
  return {
    ...rest,
    ...(icon ? { icon } : {}),
  }
}

function swatchesOf(tokens: ThemeTokens, appearance: 'light' | 'dark'): ThemeSwatches {
  const fallback = appearance === 'dark' ? DEFAULT_DARK_SWATCHES : DEFAULT_LIGHT_SWATCHES
  return {
    chrome: tokens['--chrome'] ?? fallback.chrome,
    paper: tokens['--paper'] ?? fallback.paper,
    raise: tokens['--raise'] ?? tokens['--paper'] ?? fallback.raise,
    accent: tokens['--accent'] ?? tokens['--ink'] ?? fallback.accent,
    fg: tokens['--fg'] ?? fallback.fg,
  }
}

function expandThemeEntry(pluginId: string, entry: ThemePluginEntry): ThemePluginTheme {
  const id = `${pluginId}.${entry.id}`
  if (entry.tokens && entry.appearance) {
    const swatches = swatchesOf(entry.tokens, entry.appearance)
    return {
      id,
      pluginId,
      name: entry.name,
      ...(entry.description ? { description: entry.description } : {}),
      mode: entry.appearance,
      ...(entry.appearance === 'light' ? { light: entry.tokens } : { dark: entry.tokens }),
      swatches,
    }
  }
  const light = entry.light!
  const dark = entry.dark!
  const lightSwatches = swatchesOf(light, 'light')
  const darkSwatches = swatchesOf(dark, 'dark')
  return {
    id,
    pluginId,
    name: entry.name,
    ...(entry.description ? { description: entry.description } : {}),
    mode: 'adaptive',
    light,
    dark,
    swatches: darkSwatches,
    lightSwatches,
    darkSwatches,
  }
}

/** 主题插件清单 → 界面使用的展开结构。 */
export function themePluginInfo(
  manifest: ThemePluginManifest,
  origin: PluginOrigin = 'local',
): ThemePluginInfo {
  const icon = manifest.icon !== undefined && isIconUrl(manifest.icon) ? manifest.icon : undefined
  return {
    id: manifest.id,
    name: manifest.name,
    ...(manifest.author ? { author: manifest.author } : {}),
    origin,
    ...(manifest.version ? { version: manifest.version } : {}),
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    ...(icon ? { icon } : {}),
    themes: manifest.themes.map((entry) => expandThemeEntry(manifest.id, entry)),
  }
}
