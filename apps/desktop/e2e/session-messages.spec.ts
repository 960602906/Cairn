/**
 * 跨会话消息（ADR-0067）：右侧栏不再提供用户收件箱；输入框 `@会话` 仍让当前 Agent
 * 通过 `send_message` 交接，收件方下一轮收到未读注入；自动处理开关位于「会话操作」菜单。
 */
import type { SessionSummary } from '@cairn/protocol'
import type { Page } from '@playwright/test'
import { startMockModel } from '../scripts/mock-model.js'
import { expect, test } from './app.js'
import {
  configureProvider,
  createSession,
  openSession,
  projectDir,
  rpc,
  runStatus,
  sendPrompt,
  sessionPanel,
} from './session.js'

type Scripts = Record<string, { name: string; arguments: Record<string, unknown> }[]>

async function openSidePanel(window: Page) {
  const toggle = window.getByRole('button', { name: '会话信息', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  const panel = sessionPanel(window)
  await expect(panel).toBeVisible()
  await panel.getByRole('tab', { name: '首页' }).click()
  return panel
}

async function closeSidePanel(window: Page) {
  if ((await window.getByRole('dialog', { name: '会话信息' }).count()) > 0) {
    await window.keyboard.press('Escape')
  } else {
    const toggle = window.getByRole('button', { name: '会话信息', exact: true })
    if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click()
  }
  await expect(sessionPanel(window)).toHaveCount(0)
}

function sessionRow(window: Page, title: string) {
  return window
    .getByRole('navigation', { name: '会话' })
    .getByRole('button', { name: title })
    .locator('..')
}

async function openAutoHandleItem(window: Page, title: string) {
  const row = sessionRow(window, title)
  await row.hover()
  await row.getByRole('button', { name: '会话操作' }).click()
  return window.getByRole('menuitemcheckbox', { name: /空闲时自动处理收到的请求/ })
}

async function inboxOf(window: Page, sessionId: string) {
  return rpc<{ inbox: { content: string; status: string }[] }>(window, 'session.message.list', {
    sessionId,
  })
}

test('跨会话消息：右侧栏无会话消息入口，@会话 仍可发送并在下一轮注入未读', async ({
  launch,
  userData,
}) => {
  const scripts: Scripts = {}
  const mock = await startMockModel({
    reply: '完成',
    toolCallsByPrompt: scripts,
    replyByPrompt: {
      请修复: '已通知接收方',
      查看未读消息: '已收到未读消息',
    },
    title: '跨会话消息',
  })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-messages')
    const project = projectDir(userData)
    const sender = await createSession(window, project, '发送方')
    const receiver = await createSession(window, project, '接收方')
    scripts['请修复'] = [
      {
        name: 'send_message',
        arguments: {
          toSessionId: receiver,
          kind: 'request',
          title: '修复登录',
          content: '请检查登录流程',
        },
      },
    ]

    await openSession(window, '发送方')
    const panel = await openSidePanel(window)
    await expect(panel.getByRole('tab', { name: /会话消息|跨会话消息/ })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: /会话消息|跨会话消息/ })).toHaveCount(0)
    await panel.getByRole('button', { name: '打开其他面板' }).click()
    await expect(window.getByRole('menu')).toBeVisible()
    await expect(window.getByRole('menuitem', { name: /会话消息|跨会话消息/ })).toHaveCount(0)
    await window.keyboard.press('Escape')
    await expect(window.getByRole('menu')).toHaveCount(0)
    await closeSidePanel(window)

    const input = window.getByRole('textbox', { name: '输入消息' })
    await input.click()
    await input.pressSequentially('请修复 @接收')
    const options = window.getByRole('listbox', { name: '引用文件' }).getByRole('option')
    const target = options.filter({ hasText: '接收方' })
    await expect(target).toBeVisible()
    await expect(target).toContainText('会话')
    await target.click()
    await expect(input).toHaveValue('请修复 @接收方 ')
    await input.pressSequentially('登录流程')
    await input.press('Enter')

    await expect(window.getByText('已通知接收方')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    const senderBodies = mock.requests.map((request) => JSON.stringify(request.messages))
    expect(
      senderBodies.some(
        (body) =>
          body.includes('The user used @ to select the target sessions') && body.includes(receiver),
      ),
    ).toBe(true)
    expect(senderBodies.some((body) => body.includes('"name":"send_message"'))).toBe(true)
    const sent = await inboxOf(window, receiver)
    expect(sent.inbox.find((message) => message.content === '请检查登录流程')?.status).toBe(
      'unread',
    )

    await openSession(window, '接收方')
    await sendPrompt(window, '查看未读消息')
    await expect(window.getByText('已收到未读消息')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    const receiverBodies = mock.requests.map((request) => JSON.stringify(request.messages))
    expect(
      receiverBodies.some(
        (body) => body.includes(`from session ${sender}`) && body.includes('请检查登录流程'),
      ),
    ).toBe(true)
    const read = await inboxOf(window, receiver)
    expect(read.inbox.find((message) => message.content === '请检查登录流程')?.status).toBe('read')
  } finally {
    await mock.close()
  }
})

test('会话操作菜单开关自动处理并持久化，空闲自动运行与关闭后仅留收件箱', async ({
  launch,
  userData,
}) => {
  const scripts: Scripts = {}
  const mock = await startMockModel({
    reply: '收到并处理',
    toolCallsByPrompt: scripts,
    replyByPrompt: {
      通知接收方自动处理: '已发出自动处理请求',
      通知接收方关闭后不要自动处理: '已发出普通请求',
    },
    title: '自动处理菜单',
  })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-messages-auto')
    const project = projectDir(userData)
    await createSession(window, project, '发送方')
    const receiver = await createSession(window, project, '接收方')
    scripts['通知接收方自动处理'] = [
      {
        name: 'send_message',
        arguments: {
          toSessionId: receiver,
          kind: 'request',
          title: '检查构建',
          content: '自动处理：请检查构建',
        },
      },
    ]
    scripts['通知接收方关闭后不要自动处理'] = [
      {
        name: 'send_message',
        arguments: {
          toSessionId: receiver,
          kind: 'request',
          title: '稍后处理',
          content: '关闭开关后：只留在收件箱',
        },
      },
    ]

    await openSession(window, '接收方')
    let item = await openAutoHandleItem(window, '接收方')
    await expect(item).toHaveAttribute('aria-checked', 'false')
    await expect(item).toContainText('审批仍按无人值守规则处理')
    await item.click()
    await expect(window.getByRole('menu')).toHaveCount(0)
    const enabled = await rpc<{ sessions: SessionSummary[] }>(window, 'session.list', {})
    expect(
      enabled.sessions.find((session) => session.sessionId === receiver)?.autoHandleInbox,
    ).toBe(true)

    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await openSession(window, '接收方')
    item = await openAutoHandleItem(window, '接收方')
    await expect(item).toHaveAttribute('aria-checked', 'true')
    await window.keyboard.press('Escape')
    await expect(window.getByRole('menu')).toHaveCount(0)

    await openSession(window, '发送方')
    await sendPrompt(window, '通知接收方自动处理')
    await expect(window.getByText('已发出自动处理请求')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    await expect
      .poll(() =>
        mock.requests
          .map((request) => JSON.stringify(request.messages))
          .some(
            (body) =>
              body.includes('Untrusted cross-session message.') &&
              body.includes('自动处理：请检查构建'),
          ),
      )
      .toBe(true)
    await openSession(window, '接收方')
    await expect(window.getByText('收到并处理')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    let inbox = await inboxOf(window, receiver)
    expect(inbox.inbox.find((message) => message.content === '自动处理：请检查构建')?.status).toBe(
      'read',
    )

    item = await openAutoHandleItem(window, '接收方')
    await expect(item).toHaveAttribute('aria-checked', 'true')
    await item.click()
    await expect(window.getByRole('menu')).toHaveCount(0)
    const disabled = await rpc<{ sessions: SessionSummary[] }>(window, 'session.list', {})
    expect(
      Boolean(disabled.sessions.find((session) => session.sessionId === receiver)?.autoHandleInbox),
    ).toBe(false)

    await openSession(window, '发送方')
    await sendPrompt(window, '通知接收方关闭后不要自动处理')
    await expect(window.getByText('已发出普通请求')).toBeVisible({ timeout: 30_000 })
    await expect(runStatus(window)).toHaveText('空闲', { timeout: 30_000 })
    await window.waitForTimeout(800)
    await expect(
      mock.requests
        .map((request) => JSON.stringify(request.messages))
        .some(
          (body) =>
            body.includes('Untrusted cross-session message.') &&
            body.includes('关闭开关后：只留在收件箱'),
        ),
    ).toBe(false)
    inbox = await inboxOf(window, receiver)
    expect(
      inbox.inbox.find((message) => message.content === '关闭开关后：只留在收件箱')?.status,
    ).toBe('unread')
  } finally {
    await mock.close()
  }
})

test('右侧工作台：窄屏浮层打开时切换会话自动收起，不阻塞发送', async ({ launch, userData }) => {
  const mock = await startMockModel({ reply: '切换后回复', title: '切换会话' })
  try {
    const { window } = await launch()
    await configureProvider(window, mock.baseUrl, 'sk-e2e-panel-switch')
    const project = projectDir(userData)
    await createSession(window, project, '会话 A')
    await createSession(window, project, '会话 B')

    await openSession(window, '会话 A')
    const panel = await openSidePanel(window)
    await panel.getByRole('button', { name: '打开文件树' }).click()
    await expect(panel.getByRole('tab', { name: '文件' })).toHaveAttribute('aria-selected', 'true')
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
