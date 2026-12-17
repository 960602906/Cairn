/**
 * 待办列表（ADR-0038）：普通轮次里 Agent 创建列表，进度卡在消息列末尾显示。
 * 计划来源的列表与兼容别名由 `plan-mode.spec.ts` 覆盖。
 */
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import {
  createSession,
  expandToolGroup,
  projectDir,
  runStatus,
  sendPrompt,
  sessionPanel,
} from './session.js'

const capabilities = {
  contextWindow: 32_000,
  maxOutputTokens: 1_000,
  supportsTools: true,
  supportsParallelToolCalls: false,
  supportsReasoning: false,
}

async function configure(window: Page, baseUrl: string) {
  await window.evaluate(
    async ({ baseUrl, capabilities }) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      await cairn.request('settings.update', {
        providers: [
          {
            id: 'local',
            kind: 'openai',
            displayName: 'Local',
            baseUrl,
            models: [{ id: 'e2e-model', ...capabilities }],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'e2e-model' },
      })
    },
    { baseUrl, capabilities },
  )
  await window.reload()
}

test('普通轮次创建待办列表并显示进度卡', async ({ launch, userData }) => {
  test.setTimeout(60_000)
  const prompt = '先列一个待办再开始'
  const mock = await startMockModel({
    reply: '已创建待办列表',
    title: '待办',
    toolCalls: [
      {
        name: 'create_task_list',
        arguments: {
          title: '修测试',
          items: [{ title: '读失败用例' }, { title: '改代码' }],
        },
      },
    ],
    // 工具调用结束后延迟最终回复，留出窗口断言运行中的进度卡（ADR-0038 / 实况列表）。
    delayByPrompt: { [prompt]: 12_000 },
  })
  try {
    const { window } = await launch()
    await configure(window, mock.baseUrl)
    await createSession(window, projectDir(userData), '待办')
    await sendPrompt(window, prompt)
    const card = window.getByRole('region', { name: '任务进度' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(card).toContainText('修测试')
    await expect(card).toContainText('0 / 2')
    await expect(card).toContainText('读失败用例')
    await expect(card).toContainText('执行中')
    await expect(runStatus(window)).toHaveText('运行中')
    // 临时列表也可以点击标题打开统一的「进度」面板。
    await card.getByRole('button', { name: '修测试' }).click()
    const panel = sessionPanel(window)
    await expect(panel.getByRole('region', { name: '修测试' })).toBeVisible()
    await expect(panel.getByText('读失败用例')).toBeVisible()
    // 收起面板，避免遮住消息列末尾的活动分组。
    await window.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 25_000 })
    await expect(card).not.toBeVisible()
    // 正常结束后工具步骤汇总收起，展开后仍能看到这次调用。
    await expandToolGroup(window)
    await expect(window.getByRole('region', { name: '调用工具：create_task_list' })).toBeVisible()
  } finally {
    await mock.close()
  }
})
