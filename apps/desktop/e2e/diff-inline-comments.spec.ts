/**
 * M14 D-06 端到端测试：Diff 行内批注与批量回传。
 *
 * 流程：Agent 修改两个文件（sum.mjs 与 NOTES.md）→ 用户在右侧 FileViewer 的 DiffCard 中分别添加
 * 行内批注 → DiffCommentBar 汇总为“2 条批注 · 2 个文件” → 点击“发送 2 条批注” → 验证模型收到
 * 结构化跨文件批注消息且草稿池清空。
 */
import { cpSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { APP_DIR, expect, test } from './app.js'
import { chatRequests, createSession, runStatus, sendPrompt, sessionPanel } from './session.js'

const SAMPLE = path.resolve(APP_DIR, '../../fixtures/sample-project')
const MODEL = {
  contextWindow: 32_000,
  maxOutputTokens: 1_000,
  supportsTools: true,
  supportsParallelToolCalls: false,
  supportsReasoning: false,
}

async function configureProvider(window: Page, baseUrl: string) {
  await window.evaluate(
    async ([url, model]) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      await cairn.request('settings.update', {
        permissionMode: 'full-access',
        providers: [
          {
            id: 'local',
            kind: 'openai',
            displayName: 'Local',
            baseUrl: url,
            models: [{ id: 'e2e-model', ...model }],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'e2e-model' },
      })
    },
    [baseUrl, MODEL] as const,
  )
  await window.reload()
}

async function closeSessionPanel(window: Page) {
  const panel = sessionPanel(window).first()
  await panel.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined)
  const close = window.getByRole('button', { name: '关闭会话信息' }).filter({ visible: true })
  if ((await close.count()) > 0) await close.first().click()
}

test('跨文件添加 Diff 行内批注并批量发送给助手', async ({ launch, userData }) => {
  const mock = await startMockModel({
    reply: 'done',
    toolCalls: [
      { name: 'read_file', arguments: { path: 'sum.mjs' } },
      {
        name: 'edit_file',
        arguments: { path: 'sum.mjs', oldText: 'let i = 1', newText: 'let i = 0' },
      },
      { name: 'write_file', arguments: { path: 'NOTES.md', content: 'fixed the loop\n' } },
    ],
  })
  try {
    const project = path.join(userData, 'sample-project')
    cpSync(SAMPLE, project, { recursive: true })

    const { window } = await launch()
    await configureProvider(window, mock.baseUrl)
    await createSession(window, project, '批注测试')
    await sendPrompt(window, '修改 sum.mjs 并记录说明')
    await expect(runStatus(window)).toHaveText('空闲')

    const turnChanges = window.getByRole('region', { name: '本轮变更' })
    await expect(turnChanges).toBeVisible()

    // 1. 打开 sum.mjs 的 DiffCard 并添加第一条行内批注
    await turnChanges.getByRole('button', { name: /sum\.mjs/ }).click()
    const sumDiff = window.getByRole('figure', { name: '差异：sum.mjs' })
    await expect(sumDiff).toBeVisible()
    await sumDiff
      .getByRole('button', { name: /添加批注/ })
      .first()
      .click({ force: true })
    await sumDiff.getByRole('textbox').fill('请把循环改成 for..of')
    await sumDiff.getByRole('button', { name: '保存' }).click()
    await expect(sumDiff.getByText('请把循环改成 for..of')).toBeVisible()

    // 窄窗口下右侧工作台以浮层覆盖对话列，先关闭浮层再打开第二个文件
    await closeSessionPanel(window)

    // 2. 打开 NOTES.md 的 DiffCard 并添加第二条行内批注
    await turnChanges.getByRole('button', { name: /NOTES\.md/ }).click()
    const notesDiff = window.getByRole('figure', { name: '差异：NOTES.md' })
    await expect(notesDiff).toBeVisible()
    await notesDiff
      .getByRole('button', { name: /添加批注/ })
      .first()
      .click({ force: true })
    await notesDiff.getByRole('textbox').fill('补充变更原因说明')
    await notesDiff.getByRole('button', { name: '保存' }).click()

    // 3. 验证底部汇总条并一键批量发送
    const bar = window.getByTestId('diff-comment-bar')
    await expect(bar).toContainText('2 条批注 · 2 个文件')
    const beforeCount = chatRequests(mock.requests).length
    await bar.getByRole('button', { name: '发送 2 条批注' }).click()

    // 发送完成后草稿条消失，且模型收到了包含两个文件与两条意见的结构化消息
    await expect(bar).toBeHidden()
    await expect.poll(() => chatRequests(mock.requests).length).toBeGreaterThan(beforeCount)
    await expect(runStatus(window)).toHaveText('空闲')

    const latestRequest = chatRequests(mock.requests).at(-1)
    const userMessages = ((latestRequest?.messages ?? []) as { role: string; content: unknown }[])
      .filter((m) => m.role === 'user')
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    const lastUserPrompt = userMessages.at(-1) ?? ''
    expect(lastUserPrompt).toContain('### `sum.mjs`')
    expect(lastUserPrompt).toContain('请把循环改成 for..of')
    expect(lastUserPrompt).toContain('### `NOTES.md`')
    expect(lastUserPrompt).toContain('补充变更原因说明')
  } finally {
    await mock.close()
  }
})
