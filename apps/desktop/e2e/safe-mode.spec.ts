import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './app.js'

test('CAIRN_SAFE_MODE=1 进入安全模式并显示横幅', async ({ launch }) => {
  const { window } = await launch({ env: { CAIRN_SAFE_MODE: '1' } })
  const banner = window.getByTestId('safe-mode-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('当前处于安全模式')
  await expect(banner).toContainText('已按启动参数或环境变量进入安全模式')
  await expect(banner.getByRole('button', { name: '导出诊断信息' })).toBeVisible()
  await expect(banner.getByRole('button', { name: '退出安全模式并重启' })).toBeVisible()
})

test('10 分钟内连续 3 次异常启动自动进入崩溃循环安全模式', async ({ launch, userData }) => {
  const now = Date.now()
  writeFileSync(
    path.join(userData, 'crash-state.json'),
    JSON.stringify({
      abnormalTimestamps: [now - 120_000, now - 60_000, now - 10_000],
    }),
    'utf8',
  )

  const { window } = await launch()
  const banner = window.getByTestId('safe-mode-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('当前处于安全模式')
  await expect(banner).toContainText('检测到 10 分钟内连续 3 次异常启动')
})
