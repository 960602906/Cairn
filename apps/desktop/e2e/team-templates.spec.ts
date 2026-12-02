/**
 * 团队模板插件（ADR-0056）：设置 → 团队模板里的官方插件团队只读，可复制为副本。
 */
import { expect, test } from './app.js'
import { seedOfficialAgentPlugins } from './agent-plugin-seed.js'
import { seedOfficialTeamPlugins } from './team-plugin-seed.js'

test('官方插件团队只读，可复制为可编辑的副本', async ({ userData, launch }) => {
  seedOfficialAgentPlugins(userData)
  seedOfficialTeamPlugins(userData)
  const { window } = await launch()

  await window.getByRole('button', { name: /^设置/ }).click()
  const nav = window.getByRole('navigation', { name: '设置分类' })
  await nav.getByRole('button', { name: /^团队模板/ }).click()
  await expect(window.getByRole('heading', { name: '团队模板', level: 2 })).toBeVisible()

  const list = window.getByRole('list', { name: '团队模板' })
  const rows = list.getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({ hasText: '官方' })).toHaveCount(3)

  await list.getByRole('button', { name: /代码审查小组/ }).click()
  await expect(window.getByRole('heading', { name: '代码审查小组', level: 2 })).toBeVisible()
  await expect(window.getByText(/插件团队只读/)).toBeVisible()
  await expect(window.getByText('官方', { exact: true })).toBeVisible()
  await expect(window.getByLabel('中文名称')).toBeDisabled()
  await expect(window.getByLabel('主控 Agent')).toBeDisabled()
  await expect(window.getByRole('button', { name: '试运行' })).toHaveCount(0)
  await expect(window.getByRole('button', { name: '复制为副本' })).toBeVisible()
  await expect(window.getByRole('button', { name: '保存草稿' })).toHaveCount(0)
  await expect(window.getByRole('button', { name: /^发布/ })).toHaveCount(0)
  await expect(window.getByRole('button', { name: '更多操作' })).toHaveCount(0)

  await window.getByRole('button', { name: '复制为副本' }).click()
  await expect(window.getByRole('heading', { name: '代码审查小组 副本', level: 2 })).toBeVisible()
  await expect(window.getByText(/插件团队只读/)).toHaveCount(0)
  await expect(window.getByText('官方', { exact: true })).toHaveCount(0)
  await expect(window.getByLabel('中文名称')).toBeEnabled()
  await expect(window.getByLabel('主控 Agent')).toBeEnabled()
  await expect(window.getByRole('button', { name: '保存草稿' })).toBeVisible()
  await expect(window.getByRole('button', { name: /^发布 v1/ })).toBeVisible()

  await window.getByRole('button', { name: '返回团队列表' }).click()
  await expect(rows).toHaveCount(4)
  await expect(rows.filter({ hasText: '官方' })).toHaveCount(3)
  const copy = rows.filter({ hasText: '代码审查小组 副本' })
  await expect(copy).toHaveCount(1)
  await expect(copy).toContainText('草稿')
})
