/**
 * 内嵌终端（ADR-0063）：从工作台首页打开、执行命令、切换标签保持运行、关闭标签结束。
 */
import { expect, test } from './app.js'
import { createSession, projectDir } from './session.js'

test('工作台内嵌终端支持执行命令、切标签保持与关闭', async ({ launch, userData }) => {
  const { window } = await launch({ env: { CAIRN_RUNTIME: 'fake' } })
  const dir = projectDir(userData)
  await createSession(window, dir, '内嵌终端')

  // 打开右侧工作台
  const sidePanelToggle = window.getByRole('button', { name: '会话信息' })
  if ((await sidePanelToggle.getAttribute('aria-expanded')) !== 'true') {
    await sidePanelToggle.click()
  }

  await window.getByRole('button', { name: '打开终端' }).click()
  await expect(window.getByText('用户终端 · 未沙箱化')).toBeVisible()

  const terminal = window.getByLabel('交互式终端')
  await expect(terminal.locator('.xterm')).toBeVisible()

  // 聚焦 xterm 并执行一条命令
  await terminal.locator('.xterm-helper-textarea').focus()
  await window.keyboard.type('echo CAIRN_E2E_OK')
  await window.keyboard.press('Enter')
  await expect(terminal).toContainText('CAIRN_E2E_OK', { timeout: 10_000 })

  // 切换到「文件」标签再切回「终端」，终端内容与进程保持
  await window.getByRole('button', { name: '打开其他面板' }).click()
  await window.getByRole('menuitem', { name: '文件' }).click()
  await expect(window.getByRole('tab', { name: '终端' })).toBeVisible()

  await window.getByRole('tab', { name: '终端' }).click()
  await expect(terminal).toContainText('CAIRN_E2E_OK')

  // 点击「结束终端」关闭面板与 PTY
  await window.getByRole('button', { name: '结束终端' }).click()
  await expect(window.getByRole('tab', { name: '终端' })).toHaveCount(0)
})
