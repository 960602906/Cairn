/**
 * 工具调用显示与撤销本轮（M1-16b）：模型（本地 mock 端点）调用 `write_file` 新建文件，审批后执行；
 * 消息流中显示工具名、参数摘要与状态。之后“撤销本轮”先列出将恢复的文件，确认后工作区回到本轮开始时，
 * 新建的文件被删除，项目中原有的文件不变。M2-08：确认框按规范重做；撤销这次恢复后文件回来。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import {
  createSession,
  expandToolGroup,
  projectDir,
  rpc,
  runStatus,
  sendPrompt,
} from './session.js'

const REPLY = 'file written'

test('消息流显示工具调用，撤销本轮恢复项目文件', async ({ launch, userData }) => {
  test.setTimeout(180_000)
  const mock = await startMockModel({
    reply: REPLY,
    toolCall: { name: 'write_file', arguments: { path: 'hello.txt', content: 'hi\n' } },
  })
  try {
    const { window } = await launch()
    await window.evaluate(async (url) => {
      const cairn = (
        globalThis as unknown as {
          cairn: { ready(): Promise<unknown>; request(m: string, p: object): Promise<unknown> }
        }
      ).cairn
      await cairn.ready()
      await cairn.request('settings.update', {
        // 产品默认已是「完全访问」；这个用例验证写入审批，显式选回「询问」。
        permissionMode: 'ask',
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
                supportsParallelToolCalls: false,
                supportsReasoning: false,
              },
            ],
          },
        ],
        defaultModel: { providerId: 'local', modelId: 'e2e-model' },
      })
    }, mock.baseUrl)

    const dir = projectDir(userData)
    writeFileSync(path.join(dir, 'keep.txt'), 'original\n')
    const created = path.join(dir, 'hello.txt')

    const sessionId = await createSession(window, dir, '写文件')
    await sendPrompt(window, '写一个文件')
    // 分组默认折叠：等审批卡片出现后展开工具分组，步骤卡片才在可访问树里。
    await expect(window.getByRole('button', { name: '允许一次' })).toBeVisible()
    await expandToolGroup(window)
    const card = window.getByRole('region', { name: '调用工具：write_file' })
    await expect(card).toContainText('hello.txt')
    await window.getByRole('button', { name: '允许一次' }).click()
    await expect(window.getByText(REPLY)).toBeVisible()
    await expect(runStatus(window)).toHaveText('空闲')
    await expect(card).toContainText('完成')
    expect(readFileSync(created, 'utf8')).toBe('hi\n')

    // Windows 上 `turn_end` 检查点与影子仓库提交可能略晚于 UI「空闲」；预览前等检查点落库。
    await expect
      .poll(
        async () => {
          const { checkpoints } = await rpc<{ checkpoints: { reason: string }[] }>(
            window,
            'checkpoint.list',
            { sessionId },
          )
          return checkpoints.some((c) => c.reason === 'turn_end')
        },
        { timeout: 60_000 },
      )
      .toBe(true)

    await window.getByRole('button', { name: '撤销本轮' }).click()
    const dialog = window.getByRole('dialog', { name: '撤销第 1 轮的改动？' })
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    await expect(dialog.getByText('正在检查受影响的文件…')).toBeHidden({ timeout: 60_000 })
    const fileList = dialog.getByRole('list', { name: '受影响的文件' })
    await expect(fileList.getByRole('listitem')).toContainText('hello.txt')
    await expect(fileList.getByRole('listitem').filter({ hasText: 'hello.txt' })).toContainText(
      '删除',
    )
    expect(existsSync(created)).toBe(true)
    await dialog.getByRole('button', { name: '撤销 1 个文件' }).click()
    await expect(window.getByText(/^已撤销到第 1 轮开始之前 · /)).toBeVisible()
    expect(existsSync(created)).toBe(false)
    expect(readFileSync(path.join(dir, 'keep.txt'), 'utf8')).toBe('original\n')

    // 撤销这次恢复（M2-08）：新建的文件回来
    await window.getByRole('button', { name: '撤销这次恢复' }).click()
    const undo = window.getByRole('dialog', { name: '撤销这次恢复？' })
    await expect(undo.getByRole('list', { name: '受影响的文件' })).toHaveText('hello.txt恢复')
    await undo.getByRole('button', { name: '撤销 1 个文件' }).click()
    await expect(window.getByText(/^已撤销上一次恢复 · /)).toBeVisible()
    expect(readFileSync(created, 'utf8')).toBe('hi\n')
  } finally {
    await mock.close()
  }
})
