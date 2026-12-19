/**
 * 无边框窗口（M2-02，视觉规范 §2）：窗口自己画标题区，侧栏铺在窗口底色上。
 *
 * - macOS：`hiddenInset`，红绿灯放在侧栏左上角；
 * - Windows / Linux：`hidden`，右上角按钮由界面自绘（见渲染进程 `WindowControls`），不再使用
 *   `titleBarOverlay`。原生覆盖层会浮在应用弹窗遮罩之上，无法跟主题和遮罩一起变化。
 *
 * 纯函数，不依赖 Electron，便于测试。
 */
import type { Theme } from '@cairn/protocol'

/** 实际渲染的配色，对应 tokens.css 中的基础与 Prism 主题。 */
export type ChromeTheme =
  | 'light'
  | 'dark'
  | 'prism-crystal-light'
  | 'prism-crystal-dark'
  | 'prism-warm-light'
  | 'prism-warm-dark'

interface ChromePalette {
  /** 窗口底色（`--chrome`），也是启动时的 backgroundColor。 */
  readonly chrome: string
}

/** 与 tokens.css 中每套主题的 `--chrome` 保持一致。 */
const CHROME_PALETTES: Record<ChromeTheme, ChromePalette> = {
  light: { chrome: '#f5f5f6' },
  dark: { chrome: '#0a0c10' },
  'prism-crystal-light': { chrome: '#e8eef6' },
  'prism-crystal-dark': { chrome: '#08080a' },
  'prism-warm-light': { chrome: '#f0ece4' },
  'prism-warm-dark': { chrome: '#100f0e' },
}

const DARK_THEMES: ReadonlySet<ChromeTheme> = new Set([
  'dark',
  'prism-crystal-dark',
  'prism-warm-dark',
])

/** 这套配色是否属于深色，用于设置系统原生主题（红绿灯 / 滚动条等）。 */
export const isDarkChromeTheme = (theme: ChromeTheme): boolean => DARK_THEMES.has(theme)

/** 是否要保留系统的明暗来源：跟随系统本身，以及两套 Prism 自适应主题。 */
export function followsSystemTheme(theme: Theme | undefined): boolean {
  return (
    theme === undefined ||
    theme === 'system' ||
    theme === 'prism-crystal-obsidian' ||
    theme === 'prism-alabaster-charcoal'
  )
}

/** 把设置中的主题（含 `system`、自适应 Prism 主题与旧版本配色名）解析成实际配色。 */
export function resolveChromeTheme(theme: Theme | undefined, dark: boolean): ChromeTheme {
  switch (theme) {
    case undefined:
    case 'system':
      return dark ? 'dark' : 'light'
    case 'prism-crystal-obsidian':
      return dark ? 'prism-crystal-dark' : 'prism-crystal-light'
    case 'prism-alabaster-charcoal':
      return dark ? 'prism-warm-dark' : 'prism-warm-light'
    case 'prism-obsidian-dark':
      return 'prism-crystal-dark'
    case 'prism-warm-charcoal':
      return 'prism-warm-dark'
    case 'prism-daylight-crystal':
      return 'prism-crystal-light'
    case 'prism-warm-alabaster':
      return 'prism-warm-light'
    case 'light':
    case 'paper':
    case 'tundra':
      return 'light'
    default:
      // dark / bluestone / obsidian / slate / graphite：旧版彩色深色按深色处理。
      return 'dark'
  }
}

export interface WindowChromeOptions {
  readonly titleBarStyle: 'hidden' | 'hiddenInset'
  readonly trafficLightPosition?: { readonly x: number; readonly y: number }
  readonly backgroundColor: string
  readonly minWidth: number
  readonly minHeight: number
}

/** 创建窗口时的外观选项；`dark` 为当前是否使用深色（避免启动时闪一下浅色底）。 */
export function windowChromeOptions(platform: string, theme: ChromeTheme): WindowChromeOptions {
  const palette = CHROME_PALETTES[theme]
  const base = {
    backgroundColor: palette.chrome,
    minWidth: 640,
    minHeight: 480,
  }
  if (platform === 'darwin') {
    // 红绿灯与 48px 标题行（侧栏、设置导航、纸面顶栏）的图标同轴：按钮高 14px，y=17 时中心 24。
    return { ...base, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 17 } }
  }
  return { ...base, titleBarStyle: 'hidden' }
}

/** Windows / Linux 使用自绘窗口按钮；macOS 使用系统红绿灯。 */
export const usesCustomWindowControls = (platform: string): boolean => platform !== 'darwin'
