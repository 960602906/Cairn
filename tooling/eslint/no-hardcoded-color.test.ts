import path from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

describe('渲染层硬编码样式规则：只用设计令牌，品牌色文件与测试豁免', () => {
  const root = path.resolve(import.meta.dirname, '../..')
  const eslint = new ESLint({ cwd: root })
  const messages = async (file: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) })
    return result?.messages ?? []
  }
  const restricted = async (file: string, code: string) =>
    (await messages(file, code)).some((message) => message.ruleId === 'no-restricted-syntax')

  it.each([
    'export const A = "bg-[#c42b1c]"',
    'export const A = "bg-[rgba(10,10,14,.28)]"',
    'export const A = "hsl(0 0% 0%)"',
    'export const A = "text-white"',
    'export const A = "bg-black"',
    'export const A = `fill="#d97757"`',
    'export const A = `text-white`',
  ])('reports %s in renderer components', async (code) => {
    expect(await restricted('apps/desktop/src/renderer/App.tsx', code)).toBe(true)
  })

  it.each([
    'export const A = "bg-paper text-fg"',
    'export const A = "shadow-hair2"',
    'export const A = "var(--accent)"',
    'export const A = "currentColor"',
    'export const A = "transparent"',
    'export const A = `bg-[color:var(--accent)]`',
    'export const A = "text-note rounded-xs shadow-focus border-hairline leading-snug"',
  ])('allows %s', async (code) => {
    expect(await restricted('apps/desktop/src/renderer/App.tsx', code)).toBe(false)
  })

  it.each([
    'export const A = "text-[13px]"',
    'export const A = `rounded-[5px]`',
    'export const A = "shadow-[0_0_0_1.5px_var(--accent)]"',
    'export const A = "border-[0.5px] border-hair"',
    'export const A = "border-b-[0.5px]"',
    'export const A = "leading-[18px]"',
    'export const A = "ring-[1.5px]"',
  ])('reports absolute style %s in renderer components', async (code) => {
    expect(await restricted('apps/desktop/src/renderer/App.tsx', code)).toBe(true)
  })

  it.each([
    'apps/desktop/src/renderer/App.test.tsx',
    'apps/desktop/src/renderer/settings/provider-brand.ts',
    'apps/desktop/src/main/window-chrome.ts',
  ])('does not apply to %s', async (file) => {
    expect(await restricted(file, 'export const A = "bg-[#c42b1c] text-white"')).toBe(false)
  })
})
