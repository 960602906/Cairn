/**
 * 界面主题（视觉规范 §3）。把设置中的主题解析成一套具体配色，写到 `<html data-theme>`。
 *
 * 可选“跟随系统”、浅色 / 深色两套基础配色，以及从旧主题插件内置的 Prism 冷调 / 暖调套装：
 * 两套自适应主题随系统明暗切换，四套固定主题分别取其中的浅色或深色。
 * 旧版本保存的彩色配色名按明暗归到浅色 / 深色，“石墨”归到深色。
 */
import type { Theme } from '@cairn/protocol'

/** 设置页里可选择的主题；“跟随系统”和两套 Prism 自适应主题按系统明暗解析。 */
export type ThemeChoice =
  | 'system'
  | 'light'
  | 'dark'
  | 'prism-crystal-obsidian'
  | 'prism-alabaster-charcoal'
  | 'prism-obsidian-dark'
  | 'prism-warm-charcoal'
  | 'prism-daylight-crystal'
  | 'prism-warm-alabaster'

/** 实际渲染的配色，同时也是 `<html data-theme>` 的取值。 */
export type ThemePalette =
  | 'light'
  | 'dark'
  | 'prism-crystal-light'
  | 'prism-crystal-dark'
  | 'prism-warm-light'
  | 'prism-warm-dark'

export type ResolvedTheme = ThemePalette

/** 深色配色；`dark:` 变体与系统按钮颜色据此判断。 */
const DARK_THEMES: ReadonlySet<ThemePalette> = new Set([
  'dark',
  'prism-crystal-dark',
  'prism-warm-dark',
])

export const isDarkTheme = (theme: ResolvedTheme): boolean => DARK_THEMES.has(theme)

/** 没有保存过主题时跟随系统。 */
export const DEFAULT_THEME: Theme = 'system'

/** 设置页里可选的主题。 */
export const THEME_CHOICES = [
  { value: 'system', label: 'general.theme.system' },
  { value: 'light', label: 'general.theme.light' },
  { value: 'dark', label: 'general.theme.dark' },
  { value: 'prism-crystal-obsidian', label: 'general.theme.prism-crystal-obsidian' },
  { value: 'prism-alabaster-charcoal', label: 'general.theme.prism-alabaster-charcoal' },
  { value: 'prism-obsidian-dark', label: 'general.theme.prism-obsidian-dark' },
  { value: 'prism-warm-charcoal', label: 'general.theme.prism-warm-charcoal' },
  { value: 'prism-daylight-crystal', label: 'general.theme.prism-daylight-crystal' },
  { value: 'prism-warm-alabaster', label: 'general.theme.prism-warm-alabaster' },
] as const satisfies readonly { readonly value: Theme; readonly label: string }[]

/** 把设置值（含旧版本的配色名）归到可选主题之一。 */
export function themeChoice(theme: Theme): ThemeChoice {
  switch (theme) {
    case 'system':
    case 'light':
    case 'dark':
    case 'prism-crystal-obsidian':
    case 'prism-alabaster-charcoal':
    case 'prism-obsidian-dark':
    case 'prism-warm-charcoal':
    case 'prism-daylight-crystal':
    case 'prism-warm-alabaster':
      return theme
    case 'paper':
    case 'tundra':
      return 'light'
    default:
      // bluestone / obsidian / slate / graphite 都是旧版深色配色。
      return 'dark'
  }
}

/** 是否随系统明暗切换：跟随系统本身，以及两套 Prism 自适应主题。 */
export function followsSystem(theme: Theme): boolean {
  const choice = themeChoice(theme)
  return (
    choice === 'system' ||
    choice === 'prism-crystal-obsidian' ||
    choice === 'prism-alabaster-charcoal'
  )
}

export interface ThemeEnvironment {
  readonly root: {
    setAttribute(name: string, value: string): void
  }
  readonly matchMedia?: (query: string) => MediaQueryList
}

const DARK_QUERY = '(prefers-color-scheme: dark)'

export function resolveTheme(theme: Theme, systemDark: boolean): ResolvedTheme {
  const choice = themeChoice(theme)
  switch (choice) {
    case 'system':
      return systemDark ? 'dark' : 'light'
    case 'light':
    case 'dark':
      return choice
    case 'prism-crystal-obsidian':
      return systemDark ? 'prism-crystal-dark' : 'prism-crystal-light'
    case 'prism-alabaster-charcoal':
      return systemDark ? 'prism-warm-dark' : 'prism-warm-light'
    case 'prism-obsidian-dark':
      return 'prism-crystal-dark'
    case 'prism-warm-charcoal':
      return 'prism-warm-dark'
    case 'prism-daylight-crystal':
      return 'prism-crystal-light'
    case 'prism-warm-alabaster':
      return 'prism-warm-light'
  }
}

/** 预览用的配色：固定主题一套；跟随系统 / 自适应主题按浅色、深色给两套。 */
export function previewPalettes(theme: Theme): readonly ThemePalette[] {
  const light = resolveTheme(theme, false)
  const dark = resolveTheme(theme, true)
  return light === dark ? [light] : [light, dark]
}

/**
 * 应用内置主题，返回取消监听的函数。跟随系统或自适应主题时监听系统明暗变化。
 * @param onResolved 每次解析出的配色与明暗（例如同步 Windows 标题栏按钮颜色）
 */
export function applyTheme(
  theme: Theme,
  env: ThemeEnvironment = {
    root: document.documentElement,
    matchMedia: window.matchMedia?.bind(window),
  },
  onResolved?: (resolved: ResolvedTheme, dark: boolean) => void,
): () => void {
  const media = followsSystem(theme) ? env.matchMedia?.(DARK_QUERY) : undefined
  const apply = () => {
    const resolved = resolveTheme(theme, media?.matches ?? false)
    env.root.setAttribute('data-theme', resolved)
    onResolved?.(resolved, isDarkTheme(resolved))
  }
  apply()
  if (!media) return () => {}
  media.addEventListener('change', apply)
  return () => media.removeEventListener('change', apply)
}
