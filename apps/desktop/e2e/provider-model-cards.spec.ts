/**
 * 供应商弹窗里的模型卡片：单行紧凑布局（开关 + 名称 | 元信息 + 纯图标编辑）。
 * 截图只裁模型分区，避免带上 API Key 字段。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './app.js'
import { resizeWindow } from './window-size.js'

const ARTIFACTS = path.resolve(
  import.meta.dirname,
  '../../../.cache/cairn-visual-check/provider-model-cards',
)
mkdirSync(ARTIFACTS, { recursive: true })

const CAP = {
  contextWindow: 200_000,
  maxOutputTokens: 8_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: false,
} as const

async function seedOpenAiModels(window: Page) {
  const reply = await window.evaluate(async (cap) => {
    const cairn = (
      globalThis as unknown as {
        cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
      }
    ).cairn
    await cairn.ready()
    return cairn.request('settings.update', {
      providers: [
        {
          id: 'openai',
          kind: 'openai',
          displayName: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          models: [
            { id: 'o3', displayName: 'o3', ...cap, contextWindow: 200_000 },
            { id: 'o3-mini', displayName: 'o3 Mini', ...cap, contextWindow: 200_000 },
            { id: 'o4-mini', displayName: 'o4 Mini', ...cap, contextWindow: 200_000 },
            { id: 'gpt-4.1-nano', displayName: 'GPT-4.1 Nano', ...cap, contextWindow: 1_000_000 },
            { id: 'gpt-5', displayName: 'GPT-5', ...cap, contextWindow: 1_000_000 },
            { id: 'gpt-5-mini', displayName: 'GPT-5 Mini', ...cap, contextWindow: 400_000 },
            { id: 'gpt-5-nano', displayName: 'GPT-5 Nano', ...cap, contextWindow: 200_000 },
            {
              id: 'o1',
              displayName: 'o1',
              ...cap,
              supportsTools: false,
              contextWindow: 200_000,
            },
            {
              id: 'gpt-disabled',
              displayName: 'GPT Disabled',
              ...cap,
              enabled: false,
              contextWindow: 128_000,
            },
          ],
        },
      ],
      defaultModel: { providerId: 'openai', modelId: 'o3' },
    })
  }, CAP)
  expect(reply).toMatchObject({
    ok: true,
    result: { defaultModel: { providerId: 'openai', modelId: 'o3' } },
  })
}

async function openModelSection(window: Page, opts: { enterSettings?: boolean } = {}) {
  if (opts.enterSettings) {
    await window.getByRole('button', { name: /^设置/ }).click()
  }
  await window.getByRole('button', { name: /^模型供应商/ }).click()
  await window.getByRole('tab', { name: /OpenAI/ }).click()
  await window
    .getByRole('list', { name: '已配置的供应商' })
    .getByRole('button', { name: /^OpenAI/ })
    .click()
  return window.getByRole('dialog', { name: '编辑供应商' }).getByRole('region', { name: '模型' })
}

test('模型卡片是单行紧凑布局，编辑为纯图标', async ({ launch }) => {
  const first = await launch({ theme: 'dark' })
  await seedOpenAiModels(first.window)
  await first.close()

  // 提供方写在数据库里；重启后渲染进程的 settings 才会带上刚写入的列表。
  const app = await launch({ theme: 'dark' })
  const { window } = app
  await resizeWindow(app.app, window, { width: 1280, height: 900 })

  const models = await openModelSection(window, { enterSettings: true })
  await expect(models.getByText('已启用 8 / 9 个模型')).toBeVisible()
  await expect(models.getByText('默认')).toBeVisible()
  await expect(models.getByText('不支持工具')).toBeVisible()
  await expect(models.getByText('1M').first()).toBeVisible()

  const editO3 = models.getByRole('button', { name: '编辑 o3', exact: true })
  await expect(editO3).toBeVisible()
  expect((await editO3.innerText()).trim()).toBe('')
  await expect(models.getByText('编辑', { exact: true })).toHaveCount(0)

  // 有显示名时不另起一行写型号 ID
  await expect(models.getByText('gpt-5', { exact: true })).toHaveCount(0)
  await expect(models.getByText('gpt-disabled', { exact: true })).toHaveCount(0)

  const cardHeight = await models
    .locator('li')
    .first()
    .evaluate((el) => el.getBoundingClientRect().height)
  expect(cardHeight).toBeGreaterThanOrEqual(36)
  expect(cardHeight).toBeLessThanOrEqual(42)

  await models.screenshot({
    path: path.join(ARTIFACTS, 'model-cards-dark.png'),
  })

  await window.keyboard.press('Escape')
  await expect(window.getByRole('dialog', { name: '编辑供应商' })).toHaveCount(0)
  await window.getByRole('button', { name: /^通用与外观/ }).click()
  await window
    .getByRole('radiogroup', { name: '主题' })
    .getByRole('radio', { name: /^浅色/ })
    .click()
  const lightModels = await openModelSection(window)
  await expect(lightModels.getByRole('button', { name: '编辑 o3', exact: true })).toBeVisible()
  await lightModels.screenshot({
    path: path.join(ARTIFACTS, 'model-cards-light.png'),
  })
})
