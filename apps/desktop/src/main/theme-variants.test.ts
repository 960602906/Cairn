import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Tailwind dark variant', () => {
  it('covers every dark theme token set', () => {
    const css = readFileSync(new URL('../renderer/styles/index.css', import.meta.url), 'utf8')
    // tokens.css 定义了三个深色主题；漏掉 Prism 的两个会让所有 dark: 工具类失效。
    for (const theme of ['dark', 'prism-crystal-dark', 'prism-warm-dark']) {
      expect(css).toContain(`[data-theme='${theme}']`)
    }
  })
})
