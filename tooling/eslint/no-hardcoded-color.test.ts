import path from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

describe('颜色硬编码规则：只在 renderer 中启用，品牌色文件豁免', () => {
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
    'export const A = "shadow-[0_0_0_0.5px_var(--hair2)]"',
    'export const A = "var(--accent)"',
    'export const A = "currentColor"',
    'export const A = "transparent"',
    'export const A = `bg-[color:var(--accent)]`',
  ])('allows %s', async (code) => {
    expect(await restricted('apps/desktop/src/renderer/App.tsx', code)).toBe(false)
  })

  it.each([
    'apps/desktop/src/renderer/App.test.tsx',
    'apps/desktop/src/renderer/settings/provider-brand.ts',
    'apps/desktop/src/main/window-chrome.ts',
  ])('does not apply to %s', async (file) => {
    expect(await restricted(file, 'export const A = "bg-[#c42b1c] text-white"')).toBe(false)
  })
})
