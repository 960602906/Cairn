/**
 * 设计令牌对比度回归（WCAG AA，正文 ≥4.5:1）：防止浅色 / Prism 主题的弱文字令牌被改暗或改亮后
 * 失效。直接解析 tokens.css，按主题叠加 :root 与 [data-theme] 声明，与组件实际继承顺序一致。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const CSS = readFileSync(
  new URL('../src/renderer/styles/tokens.css', import.meta.url),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '')
const THEMES = [
  'dark',
  'light',
  'prism-crystal-dark',
  'prism-crystal-light',
  'prism-warm-dark',
  'prism-warm-light',
] as const

type RGB = readonly [number, number, number]

function parseColor(value: string): { readonly rgb: RGB; readonly alpha: number } {
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex !== null) {
    const raw = hex[1]!
    return {
      rgb: [0, 2, 4].map((index) => parseInt(raw.slice(index, index + 2), 16)) as unknown as RGB,
      alpha: 1,
    }
  }
  const rgba = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)$/)
  if (rgba !== null) {
    return {
      rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])] as unknown as RGB,
      alpha: rgba[4] === undefined ? 1 : Number(rgba[4]),
    }
  }
  throw new Error(`Unsupported color token: ${value}`)
}

/** 把带 alpha 的令牌叠到实色背景上，得到组件里实际画出来的颜色。 */
function over(foreground: string, background: string): string {
  const fg = parseColor(foreground)
  const bg = parseColor(background)
  const channels = fg.rgb.map((channel, index) =>
    Math.round(channel * fg.alpha + bg.rgb[index]! * (1 - fg.alpha)),
  )
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

function luminance(color: string): number {
  const { rgb } = parseColor(color)
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function tokensFor(theme: string): Record<string, string> {
  const result: Record<string, string> = {}
  const themeSelector = `[data-theme='${theme}']`
  for (const match of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1]!.split(',').map((selector: string) => selector.trim())
    if (!selectors.includes(':root') && !selectors.includes(themeSelector)) continue
    for (const declaration of match[2]!.split(';')) {
      const token = declaration.match(/--([\w-]+)\s*:\s*(.+)$/)
      if (token !== null) result[token[1]!] = token[2]!.trim()
    }
  }
  return result
}

describe('design token contrast', () => {
  for (const theme of THEMES) {
    it(`${theme} 的关键文字在承载面上达到 WCAG AA 4.5:1`, () => {
      const tokens = tokensFor(theme)
      const pairs: readonly (readonly [string, string, string])[] = [
        ...['fg', 'fg2', 'muted', 'faint'].flatMap((foreground) =>
          ['paper', 'raise', 'sunk', 'chrome'].map(
            (background) => [foreground, tokens[foreground]!, tokens[background]!] as const,
          ),
        ),
        ['gutter', tokens['gutter']!, tokens['gutter-bg']!],
        ['tk-c', tokens['tk-c']!, tokens['code-bg']!],
        ['tk-v', tokens['tk-v']!, tokens['code-bg']!],
        ['add-fg', tokens['add-fg']!, over(tokens['add-bg']!, tokens['code-bg']!)],
        ['del-fg', tokens['del-fg']!, over(tokens['del-bg']!, tokens['code-bg']!)],
        ['hunk-fg', tokens['hunk-fg']!, over(tokens['hunk-bg']!, tokens['code-bg']!)],
      ]
      for (const [name, foreground, background] of pairs) {
        expect(
          contrast(foreground, background),
          `${theme} ${name} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    })
  }
})
