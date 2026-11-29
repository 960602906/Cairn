/**
 * 真实模型验收（手动运行，不进 CI）：目标模式用真实的 DeepSeek 判定补全跑一次
 * 「执行轮 → 独立判定 → token 预算耗尽」的完整链路。
 *
 * 主模型的执行轮仍走本机 mock（固定 5 + 4 token），这样预算与用例结果可重复；
 * `goalJudgeModel` 指向真实 DeepSeek，验证判定提示词、JSON 解析、判定用量与预算结束。
 *
 * 运行前先 `pnpm build`，再 `pnpm --filter @cairn/desktop e2e:real-model`。
 * Key 从 `DEEPSEEK_API_KEY` 或 `~/.cairn-test.env`（0600，仓库外）读取；没有 Key 时跳过。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from '../e2e/app.js'
import { ofType, readEvents } from '../e2e/database.js'
import { createSession, projectDir, rpc } from '../e2e/session.js'

/** 从环境变量或本机 `~/.cairn-test.env` 读取；命令行与仓库都不出现 Key。 */
function apiKey(): string | undefined {
  const fromEnv = process.env.DEEPSEEK_API_KEY
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  try {
    const content = readFileSync(join(homedir(), '.cairn-test.env'), 'utf8')
    return /^DEEPSEEK_API_KEY=(.*)$/m.exec(content)?.[1]?.trim()
  } catch {
    return undefined
  }
}

const API_KEY = apiKey()

const mockCapabilities = {
  contextWindow: 32_000,
  maxOutputTokens: 1_000,
  supportsTools: true,
  supportsParallelToolCalls: false,
  supportsReasoning: false,
}

// 与 spikes/attachments-real-model.test.ts 使用的 DeepSeek 配置一致。
const deepseekCapabilities = {
  contextWindow: 1_000_000,
  maxOutputTokens: 384_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: true,
}

test('目标模式：真实判定在 token 预算耗尽后结束', async ({ launch, userData }) => {
  test.skip(API_KEY === undefined, 'DEEPSEEK_API_KEY 未配置（~/.cairn-test.env）')
  test.setTimeout(240_000)
  const key = API_KEY!
  const mock = await startMockModel({ reply: '还在做。' })
  const running = await launch()
  try {
    const { window } = running
    await window.evaluate(
      async ({ mockUrl, secret, mockCaps, realCaps }) => {
        const cairn = (
          globalThis as unknown as {
            cairn: {
              ready(): Promise<unknown>
              request(method: string, params: object): Promise<{ ok: boolean; error?: unknown }>
            }
          }
        ).cairn
        await cairn.ready()
        const saveKey = async (ref: string, value: string) => {
          const stored = await cairn.request('credentials.set', { ref, secret: value })
          if (!stored.ok) throw new Error(`credentials.set ${ref}: ${JSON.stringify(stored.error)}`)
        }
        await saveKey('mock-key', 'mock-secret')
        await saveKey('deepseek-key', secret)
        const updated = await cairn.request('settings.update', {
          providers: [
            {
              id: 'mock',
              kind: 'openai',
              displayName: 'Mock',
              baseUrl: mockUrl,
              credentialRef: 'mock-key',
              models: [{ id: 'mock-model', ...mockCaps }],
            },
            {
              id: 'deepseek',
              kind: 'openai',
              displayName: 'DeepSeek',
              baseUrl: 'https://api.deepseek.com',
              credentialRef: 'deepseek-key',
              models: [{ id: 'deepseek-flash', ...realCaps }],
            },
          ],
          defaultModel: { providerId: 'mock', modelId: 'mock-model' },
          goalJudgeModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
          // 执行轮 9 token + 真实判定的用量必然超过 10，第一轮后按 token 预算结束。
          goalTokenBudget: 10,
          permissionMode: 'full-access',
        })
        if (!updated.ok) throw new Error(`settings.update: ${JSON.stringify(updated.error)}`)
      },
      {
        mockUrl: mock.baseUrl,
        secret: key,
        mockCaps: mockCapabilities,
        realCaps: deepseekCapabilities,
      },
    )

    const sessionId = await createSession(window, projectDir(userData), '目标真实判定')
    await rpc(window, 'goal.set', {
      sessionId,
      condition: '在工作区创建 app.txt 并写一行 hello',
      prompt: '在工作区创建 app.txt 并写一行 hello',
    })

    const card = window.getByRole('region', { name: '目标结果' })
    await expect(card).toBeVisible({ timeout: 180_000 })
    await expect(card).toContainText('预算耗尽')
    await expect(card).toContainText('已用完 token 预算')

    // 结束卡本身已经显示用量；打开面板确认面板里也有同一行（窄窗口下是模态 dialog）。
    await expect(card.getByText(/已用 .* \/ 10 tokens/)).toBeVisible()
    await card.getByRole('button', { name: '查看目标' }).click()
    await expect(
      window.getByRole('dialog', { name: '会话信息' }).getByText(/已用 .* \/ 10 tokens/),
    ).toBeVisible()

    // 关闭应用后再读数据库，避免和主进程的写连接冲突。
    await running.close()

    const events = readEvents(userData)
    const created = ofType(events, 'goal.created').at(-1)
    expect(created?.payload['limits']).toMatchObject({ maxTokens: 10 })

    const evaluated = ofType(events, 'goal.evaluated').at(-1)
    expect(evaluated?.payload['verdict']).toBe('not_met')
    expect(String(evaluated?.payload['reason']).length).toBeGreaterThan(0)

    const ended = ofType(events, 'goal.ended').at(-1)
    expect(ended?.payload).toMatchObject({ reason: 'budget', detail: 'tokens' })

    const judgeUsage = ofType(events, 'usage.reported').find(
      (event) =>
        event.payload['auxiliary'] === true &&
        (event.payload['model'] as { providerId?: string } | undefined)?.providerId === 'deepseek',
    )
    expect(judgeUsage, '判定用量应写入 usage.reported（auxiliary）').toBeTruthy()
    const usage = judgeUsage!.payload['usage'] as { inputTokens: number; outputTokens: number }
    expect(usage.inputTokens + usage.outputTokens).toBeGreaterThan(0)
  } finally {
    await running.close()
    await mock.close()
  }
})
