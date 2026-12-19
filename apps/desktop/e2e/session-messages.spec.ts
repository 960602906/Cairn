/**
 * 跨会话消息（ADR-0067，S-04）：界面发送 → 对方收件箱与未读角标 → 标为已读。
 */
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test, type RunningApp } from './app.js'
import {
  chatRequests,
  configureProvider,
  createSession,
  openSession,
  projectDir,
  runStatus,
  sendPrompt,
  sessionPanel,
} from './session.js'

async function openMessagesTab(window: RunningApp['window']) {
  const toggle = window.getByRole('button', { name: '会话信息', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  const panel = sessionPanel(window)
  const tab = panel.getByRole('tab', { name: '跨会话消息' })
  if ((await tab.count()) === 0) {
    await panel.getByRole('tab', { name: '首页' }).click()
    await panel.getByRole('button', { name: '打开会话消息' }).click()
    await tab.waitFor()
    return panel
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
    await expect(panelA.getByText('消息已发送', { exact: true })).toBeVisible()

    await panelA.getByRole('radio', { name: '已发送' }).click()
    await expect(panelA.getByText('请帮忙')).toBeVisible()
    await expect(panelA.getByText('发给 会话 B')).toBeVisible()

    // 2. 切到会话 B：标签栏出现未读角标，收件箱列出这条消息。
    await openSession(window, '会话 B')
    const panelB = await openMessagesTab(window)
    const tabB = panelB.getByRole('tab', { name: '跨会话消息' })
    await expect(tabB.locator('[data-unread-count="1"]')).toHaveText('1')
    const inbox = panelB.getByRole('list', { name: '收到的消息列表' })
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

test('跨会话消息：窄屏浮层打开时切换会话自动收起，不阻塞发送', async ({ launch, userData }) => {
  const mock = await startMockModel({ reply: '切换后回复', title: '切换会话' })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-messages-switch')
    const project = projectDir(userData)
    await createSession(window, project, '会话 A')
    await createSession(window, project, '会话 B')

    await openSession(window, '会话 A')
    const panel = await openMessagesTab(window)
    await expect(panel).toBeVisible()
    await openSession(window, '会话 B')

    await expect(window.getByRole('dialog', { name: '会话信息' })).toHaveCount(0)
    await expect(window.getByRole('button', { name: '会话信息' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await sendPrompt(window, '侧栏关闭后发送')
    await expect(window.getByText('切换后回复')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
  } finally {
    await mock.close()
  }
})

test('跨会话消息：开启自动处理时自动运行，关闭时只留在收件箱', async ({ launch, userData }) => {
  const mock = await startMockModel({ reply: '收到并处理' })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-messages-auto')
    const project = projectDir(userData)
    await createSession(window, project, '会话 A')
    await createSession(window, project, '会话 B')

    // 在会话 B 打开「空闲时自动处理」开关。
    await openSession(window, '会话 B')
    const panelB = await openMessagesTab(window)
    const toggle = panelB.getByRole('checkbox', { name: '空闲时自动处理收到的请求' })
    await expect(toggle).not.toBeChecked()
    await toggle.check()
    await expect(toggle).toBeChecked()

    // 会话 A 发请求给空闲的 B：B 自动发起一轮无人值守运行。
    await openSession(window, '会话 A')
    const panelA = await openMessagesTab(window)
    await panelA.getByRole('button', { name: '写消息' }).click()
    await panelA.getByLabel('目标会话').selectOption({ label: '会话 B' })
    await panelA.getByLabel('内容').fill('自动处理：请检查构建')
    await panelA.getByRole('button', { name: '发送' }).click()
    await expect(panelA.getByText('消息已发送', { exact: true })).toBeVisible()
    await expect
      .poll(() =>
        chatRequests(mock.requests).some((request) =>
          JSON.stringify(request).includes('自动处理：请检查构建'),
        ),
      )
      .toBe(true)

    await openSession(window, '会话 B')
    const panelBAfter = await openMessagesTab(window)
    const inboxB = panelBAfter.getByRole('list', { name: '收到的消息列表' })
    await expect(inboxB.getByText('自动处理：请检查构建')).toBeVisible()
    await expect(inboxB.getByRole('button', { name: '标为已读' })).toHaveCount(0)
    await expect(window.getByText('收到并处理')).toBeVisible()
    await expect(runStatus(window)).toHaveText('空闲')

    // 关闭开关后，新的请求只留在收件箱，不自动运行。
    const toggleOff = panelBAfter.getByRole('checkbox', { name: '空闲时自动处理收到的请求' })
    await toggleOff.uncheck()
    await expect(toggleOff).not.toBeChecked()
    await openSession(window, '会话 A')
    const panelAOff = await openMessagesTab(window)
    await panelAOff.getByRole('button', { name: '写消息' }).click()
    await panelAOff.getByLabel('目标会话').selectOption({ label: '会话 B' })
    await panelAOff.getByLabel('内容').fill('关闭开关后：只留在收件箱')
    await panelAOff.getByRole('button', { name: '发送' }).click()
    await expect(panelAOff.getByText('消息已发送', { exact: true })).toBeVisible()

    await openSession(window, '会话 B')
    const panelBLast = await openMessagesTab(window)
    const inboxLast = panelBLast.getByRole('list', { name: '收到的消息列表' })
    await expect(inboxLast.getByText('关闭开关后：只留在收件箱')).toBeVisible()
    await expect(inboxLast.getByRole('button', { name: '标为已读' })).toBeVisible()
    await window.waitForTimeout(800)
    expect(
      chatRequests(mock.requests).some((request) =>
        JSON.stringify(request).includes('关闭开关后：只留在收件箱'),
      ),
    ).toBe(false)
  } finally {
    await mock.close()
  }
})
