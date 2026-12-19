/**
 * 专家团（多 Agent 协作 §20）：选用内置「专家团」模板后，主控在同一轮并行委派两位只读专家，
 * 主对话只保留两句专家结果与主控的共识 / 分歧 / 风险汇总。
 */
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import { createSession, projectDir, runStatus, sendPrompt, setTeamOnSession } from './session.js'

async function configureModel(window: Page, baseUrl: string) {
  await window.evaluate(async (url) => {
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
          baseUrl: url,
          models: [
            {
              id: 'e2e-model',
              contextWindow: 32_000,
              maxOutputTokens: 1_000,
              supportsTools: true,
              supportsParallelToolCalls: true,
              supportsReasoning: false,
            },
          ],
        },
      ],
      defaultModel: { providerId: 'local', modelId: 'e2e-model' },
    })
  }, baseUrl)
  await window.reload()
}

test('专家团：主控并行委派两位专家并汇总', async ({ launch, userData }) => {
  let mock: Awaited<ReturnType<typeof startMockModel>> | undefined
  try {
    const { window } = await launch()
    await window.evaluate(async () => {
      const cairn = (globalThis as unknown as { cairn: { ready(): Promise<unknown> } }).cairn
      await cairn.ready()
    })
    mock = await startMockModel({
      reply: '专家团已完成会诊。',
      parallelToolCalls: [
        {
          name: 'delegate',
          arguments: {
            agent: 'builtin.expert-security',
            task: '检查认证与输入校验',
            brief: { goal: '检查认证与输入校验', deliverable: '发现与建议' },
          },
        },
        {
          name: 'delegate',
          arguments: {
            agent: 'builtin.expert-performance',
            task: '检查热点与重复计算',
            brief: { goal: '检查热点与重复计算', deliverable: '发现与建议' },
          },
        },
      ],
      replyByPrompt: {
        检查认证与输入校验: '{"status":"completed","summary":"未发现高危认证问题"}',
        检查热点与重复计算: '{"status":"completed","summary":"列表渲染存在重复计算"}',
        做一次专家会诊:
          '共识：认证路径风险低。分歧：性能问题是否阻塞发布。未覆盖风险：迁移兼容性。',
      },
    })
    await configureModel(window, mock.baseUrl)
    const project = projectDir(userData)
    await createSession(window, project, '专家团会话')
    await setTeamOnSession(window, '专家团会话', 'builtin.team-experts')

    await sendPrompt(window, '做一次专家会诊')
    const messages = window.getByRole('list', { name: '消息' })
    await expect(messages.getByTestId('compact-delegation-card')).toHaveCount(2, {
      timeout: 30_000,
    })
    await expect(messages.getByText('安全专家', { exact: true })).toBeVisible()
    await expect(messages.getByText('性能专家', { exact: true })).toBeVisible()
    await expect(
      messages.getByText(
        /共识：认证路径风险低。分歧：性能问题是否阻塞发布。未覆盖风险：迁移兼容性。/,
      ),
    ).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
  } finally {
    await mock?.close()
  }
})
