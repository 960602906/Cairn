/**
 * 确定性生命周期 Hooks 端到端测试（M14 H-06）：
 * - 项目含未信任 `.cairn/hooks.json` 时，会话顶部显示信任审查横幅；
 * - 点击「查看并决定」弹出只读预览并展示待执行命令，确认「信任当前版本」后横幅消失；
 * - 文件任意 1 字节变更后，`hooks.status` 立即失效并转为 `changed`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './app.js'
import { createSession, projectDir } from './session.js'

test('项目 .cairn/hooks.json 需审查哈希后信任，改动任意字节自动失效', async ({
  launch,
  userData,
}) => {
  const dir = projectDir(userData)
  const hooksDir = path.join(dir, '.cairn')
  mkdirSync(hooksDir, { recursive: true })
  const hooksFile = path.join(hooksDir, 'hooks.json')
  const initialConfig = JSON.stringify(
    {
      version: 1,
      hooks: {
        PreToolUse: [
          {
            id: 'protect-migrations',
            matcher: { tool: ['edit_file'] },
            command: 'echo blocked',
            timeoutMs: 10_000,
          },
        ],
      },
    },
    null,
    2,
  )
  writeFileSync(hooksFile, initialConfig)

  const { window } = await launch({ env: { CAIRN_RUNTIME: 'fake' } })
  const sessionId = await createSession(window, dir, 'Hooks 信任验证')

  const banner = window.getByTestId('hook-trust-banner')
  await expect(banner).toBeVisible()

  await banner.getByRole('button', { name: '查看并决定' }).click()
  const dialog = window.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('echo blocked')).toBeVisible()

  await dialog.getByRole('button', { name: '信任当前版本' }).click()
  await expect(banner).toBeHidden()

  const trustedStatus = await window.evaluate(
    async ({ sessionId }) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            request(
              m: string,
              p: object,
            ): Promise<{ ok: boolean; result?: { project?: { trustStatus: string } } }>
          }
        }
      ).cairn
      return cairn.request('hooks.status', { sessionId })
    },
    { sessionId },
  )
  expect(trustedStatus.result?.project?.trustStatus).toBe('trusted')

  // 改动 1 字节后，旧信任立即失效
  writeFileSync(hooksFile, `${initialConfig}\n`)
  const changedStatus = await window.evaluate(
    async ({ sessionId }) => {
      const cairn = (
        globalThis as unknown as {
          cairn: {
            request(
              m: string,
              p: object,
            ): Promise<{ ok: boolean; result?: { project?: { trustStatus: string } } }>
          }
        }
      ).cairn
      return cairn.request('hooks.status', { sessionId })
    },
    { sessionId },
  )
  expect(changedStatus.result?.project?.trustStatus).toBe('changed')
})
