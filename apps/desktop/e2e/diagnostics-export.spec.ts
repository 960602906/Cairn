/**
 * 诊断包导出（M11-08）：走设置 → 关于的真实 UI，主进程保存对话框在测试中替换，
 * 导出的 zip 在 Node 侧解压，断言白名单条目与脱敏（不上传、不含会话 / 凭据正文）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from './app.js'

const SECRET = 'sk-e2e-diagnostics-do-not-export'

test('关于页导出诊断包：内容清单、脱敏 zip 与完成态', async ({ launch, userData }) => {
  // 设置里的自定义指令属于敏感字段，不应出现在诊断包中。
  writeFileSync(
    path.join(userData, 'settings.json'),
    `${JSON.stringify({ locale: 'zh-CN', onboardingSeen: true, instructions: SECRET })}\n`,
  )
  const zipPath = path.join(userData, 'cairn-diagnostics-e2e.zip')
  const { app, window } = await launch({ env: { CAIRN_RUNTIME: 'fake' } })

  // 不让 macOS / Windows 的原生保存对话框阻塞自动化。
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: target })) as never
  }, zipPath)

  await window.getByRole('button', { name: /^设置/ }).click()
  const nav = window.getByRole('navigation', { name: '设置分类' })
  await nav.getByRole('button', { name: /^关于 Cairn/ }).click()
  await expect(window.getByRole('heading', { name: '关于 Cairn', level: 2 })).toBeVisible()

  await window.getByRole('button', { name: '导出诊断信息…' }).click()
  const dialog = window.getByRole('dialog', { name: '导出诊断信息' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('checkbox', { name: /包含日志/ })).toBeChecked()
  for (const item of [
    '应用版本、构建提交、Electron / Chromium / Node 版本与系统信息',
    '命令沙箱配置与能力探测结果',
    '脱敏后的设置摘要：权限模式、沙箱、主题与开关；供应商只保留 id、类型与模型名',
    'MCP 服务器的名称、传输方式与连接状态，不含命令参数与环境变量',
    '最近 2 MB 主进程与宿主日志',
    '一次运行时采样：内存、进程、线程与文件描述符',
    '会话数、事件总数、数据库大小与迁移列表',
  ]) {
    await expect(dialog.getByText(item)).toBeVisible()
  }

  await dialog.getByRole('button', { name: '导出…' }).click()
  await expect(dialog.getByRole('status')).toHaveText('已保存，可在 issue 中附上该文件。')
  await expect(dialog).toContainText(zipPath)
  await expect(dialog.getByRole('button', { name: '打开所在文件夹' })).toBeVisible()
  await expect(dialog.getByText('去 GitHub 提交问题')).toBeVisible()

  const files = Object.fromEntries(
    Object.entries(unzipSync(new Uint8Array(readFileSync(zipPath)))).map(([name, bytes]) => [
      name,
      strFromU8(bytes),
    ]),
  )
  for (const name of [
    'app.json',
    'mcp.json',
    'runtime.json',
    'sandbox.json',
    'settings.json',
    'storage.json',
  ]) {
    expect(files[name], name).toBeDefined()
  }
  const all = Object.values(files).join('\n')
  expect(all).not.toContain(SECRET)
  expect(all).not.toContain(homedir())
  expect(files['settings.json']).not.toContain('instructions')
  expect(files['settings.json']).not.toContain('baseUrl')
})
