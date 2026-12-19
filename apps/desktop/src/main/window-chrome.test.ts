import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  followsSystemTheme,
  isDarkChromeTheme,
  resolveChromeTheme,
  usesCustomWindowControls,
  windowChromeOptions,
  type ChromeTheme,
} from './window-chrome.js'

/** 主进程拿不到 CSS 变量，`CHROME_PALETTES` 只能抄一份；这个测试防止两边漂移。 */
const tokensCss = readFileSync(
  fileURLToPath(new URL('../renderer/styles/tokens.css', import.meta.url)),
  'utf8',
)

function chromeToken(selector: string): string | undefined {
  // 组合选择器（基础配色的共享块）里也会出现同名选择器；Prism 覆盖块在文件末尾，以最后一块为准。
  const start = tokensCss.lastIndexOf(selector)
  if (start < 0) return undefined
  const block = tokensCss.slice(tokensCss.indexOf('{', start), tokensCss.indexOf('}', start))
  return /--chrome:\s*(#[0-9a-fA-F]{3,8});/.exec(block)?.[1]
}

describe('window chrome', () => {
  it('uses inset traffic lights on macOS', () => {
    const options = windowChromeOptions('darwin', 'light')
    expect(options.titleBarStyle).toBe('hiddenInset')
    expect(options.trafficLightPosition).toEqual({ x: 16, y: 17 })
    expect(options.backgroundColor).toBe('#f5f5f6')
    expect(usesCustomWindowControls('darwin')).toBe(false)
  })

  it('leaves window controls to the renderer elsewhere', () => {
    const options = windowChromeOptions('win32', 'dark')
    expect(options.titleBarStyle).toBe('hidden')
    expect(options.backgroundColor).toBe('#0a0c10')
    expect(windowChromeOptions('linux', 'light').backgroundColor).toBe('#f5f5f6')
    expect(usesCustomWindowControls('win32')).toBe(true)
    expect(usesCustomWindowControls('linux')).toBe(true)
  })

  it('resolves the stored theme, including system, Prism and legacy values', () => {
    expect(resolveChromeTheme('system', true)).toBe('dark')
    expect(resolveChromeTheme('system', false)).toBe('light')
    expect(resolveChromeTheme(undefined, true)).toBe('dark')
    expect(resolveChromeTheme(undefined, false)).toBe('light')
    expect(resolveChromeTheme('light', true)).toBe('light')
    expect(resolveChromeTheme('dark', false)).toBe('dark')

    // 两套自适应主题跟随系统明暗，四套固定主题各取一套配色。
    expect(resolveChromeTheme('prism-crystal-obsidian', true)).toBe('prism-crystal-dark')
    expect(resolveChromeTheme('prism-crystal-obsidian', false)).toBe('prism-crystal-light')
    expect(resolveChromeTheme('prism-alabaster-charcoal', true)).toBe('prism-warm-dark')
    expect(resolveChromeTheme('prism-alabaster-charcoal', false)).toBe('prism-warm-light')
    expect(resolveChromeTheme('prism-obsidian-dark', false)).toBe('prism-crystal-dark')
    expect(resolveChromeTheme('prism-warm-charcoal', false)).toBe('prism-warm-dark')
    expect(resolveChromeTheme('prism-daylight-crystal', true)).toBe('prism-crystal-light')
    expect(resolveChromeTheme('prism-warm-alabaster', true)).toBe('prism-warm-light')

    // 旧版本的配色名按明暗归并。
    for (const legacy of ['paper', 'tundra'] as const) {
      expect(resolveChromeTheme(legacy, true)).toBe('light')
    }
    for (const legacy of ['bluestone', 'obsidian', 'slate', 'graphite'] as const) {
      expect(resolveChromeTheme(legacy, false)).toBe('dark')
    }
  })

  it('classifies palettes by appearance', () => {
    for (const theme of ['dark', 'prism-crystal-dark', 'prism-warm-dark'] as const) {
      expect(isDarkChromeTheme(theme)).toBe(true)
    }
    for (const theme of ['light', 'prism-crystal-light', 'prism-warm-light'] as const) {
      expect(isDarkChromeTheme(theme)).toBe(false)
    }
  })

  it('keeps the system appearance for adaptive themes', () => {
    expect(followsSystemTheme(undefined)).toBe(true)
    expect(followsSystemTheme('system')).toBe(true)
    expect(followsSystemTheme('prism-crystal-obsidian')).toBe(true)
    expect(followsSystemTheme('prism-alabaster-charcoal')).toBe(true)
    for (const theme of [
      'light',
      'dark',
      'prism-obsidian-dark',
      'prism-warm-charcoal',
      'prism-daylight-crystal',
      'prism-warm-alabaster',
    ] as const) {
      expect(followsSystemTheme(theme)).toBe(false)
    }
  })

  it('keeps the window background in sync with every theme token', () => {
    const themes: readonly ChromeTheme[] = [
      'light',
      'dark',
      'prism-crystal-light',
      'prism-crystal-dark',
      'prism-warm-light',
      'prism-warm-dark',
    ]
    for (const theme of themes) {
      expect(chromeToken(`[data-theme='${theme}']`)).toBe(
        windowChromeOptions('win32', theme).backgroundColor,
      )
    }
  })
})
