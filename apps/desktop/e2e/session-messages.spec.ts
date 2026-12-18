/**
 * 跨会话消息（ADR-0067，S-04）：界面发送 → 对方收件箱与未读角标 → 标为已读。
 */
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test, type RunningApp } from './app.js'
import {
  configureProvider,
  createSession,
  openSession,
  projectDir,
  sessionPanel,
} from './session.js'

async function openMessagesTab(window: RunningApp['window']) {
  const toggle = window.getByRole('button', { name: '会话信息', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  const panel = sessionPanel(window)
  const tab = panel.getByRole('tab', { name: '跨会话消息' })
  if ((await tab.count()) === 0) {
    await panel.getByRole('button', { name: '打开其他面板' }).click()
    await window.getByRole('menuitem', { name: '消息' }).click()
  }
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  return panel
}

test('跨会话消息：A 发送 → B 收件箱与未读角标 → 标为已读', async ({ launch, userData }) => {
  const mock = await startMockModel({ reply: '好的' })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-messages')
    const project = projectDir(userData)
    await createSession(window, project, '会话 A')
    await createSession(window, project, '会话 B')

    // 1. 在会话 A 的消息面板里给会话 B 发一条请求。
    await openSession(window, '会话 A')
    const panelA = await openMessagesTab(window)
    await panelA.getByRole('button', { name: '写消息' }).click()
    await panelA.getByLabel('目标会话').selectOption({ label: '会话 B' })
    await panelA.getByLabel('标题').fill('请帮忙')
    await panelA.getByLabel('内容').fill('请修复 src/a.ts')
    await panelA.getByRole('button', { name: '发送' }).click()
    await expect(panelA.getByText('消息已发送')).toBeVisible()

    await panelA.getByRole('radio', { name: '已发送' }).click()
    await expect(panelA.getByText('请帮忙')).toBeVisible()
    await expect(panelA.getByText('发给 会话 B')).toBeVisible()

    // 2. 切到会话 B：标签栏出现未读角标，收件箱列出这条消息。
    await openSession(window, '会话 B')
    const panelB = await openMessagesTab(window)
    const tabB = panelB.getByRole('tab', { name: '跨会话消息' })
    await expect(tabB.locator('[data-unread-count="1"]')).toHaveText('1')
    const inbox = panelB.getByRole('list', { name: '收件箱消息' })
    await expect(inbox.getByText('请帮忙')).toBeVisible()
    await expect(inbox.getByText('请修复 src/a.ts')).toBeVisible()
    await expect(inbox.getByText('来自 会话 A')).toBeVisible()

    // 3. 标为已读：按钮消失，未读角标归零。
    await inbox.getByRole('button', { name: '标为已读' }).click()
    await expect(inbox.getByRole('button', { name: '标为已读' })).toHaveCount(0)
    await expect(tabB.locator('[data-unread-count]')).toHaveCount(0)
  } finally {
    await mock.close()
  }
})
