import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  resolveChromeTheme,
  usesCustomWindowControls,
  windowChromeOptions,
} from './window-chrome.js'

/** 主进程拿不到 CSS 变量，`CHROME_PALETTES` 只能抄一份；这个测试防止两边漂移。 */
const tokensCss = readFileSync(
  fileURLToPath(new URL('../renderer/styles/tokens.css', import.meta.url)),
  'utf8',
)

function chromeToken(selector: string): string | undefined {
  const start = tokensCss.indexOf(selector)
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

  it('resolves the stored theme, including system and legacy values', () => {
    expect(resolveChromeTheme('system', true)).toBe('dark')
    expect(resolveChromeTheme('system', false)).toBe('light')
    expect(resolveChromeTheme('light', true)).toBe('light')
    expect(resolveChromeTheme('dark', false)).toBe('dark')
    expect(resolveChromeTheme(undefined, true)).toBe('dark')
    expect(resolveChromeTheme(undefined, false)).toBe('light')
    // 旧版本的配色名按明暗归并
    for (const legacy of ['bluestone', 'obsidian', 'slate', 'graphite'] as const) {
      expect(resolveChromeTheme(legacy, false)).toBe('dark')
    }
    for (const legacy of ['paper', 'tundra'] as const) {
      expect(resolveChromeTheme(legacy, true)).toBe('light')
    }
  })

  it('keeps the window background in sync with the theme tokens', () => {
    expect(chromeToken("[data-theme='dark']")).toBe(
      windowChromeOptions('win32', 'dark').backgroundColor,
    )
    expect(chromeToken("[data-theme='light']")).toBe(
      windowChromeOptions('win32', 'light').backgroundColor,
    )
  })
})
