/**
 * 消息列表虚拟滚动（M11-02）：160 轮合成会话只渲染视口附近的轮次；
 * TurnRail 与 FindBar 仍能定位到未渲染的轮次。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './app.js'
import { createSession, runStatus, sendPrompt } from './session.js'

const SESSION_TITLE = /Synthetic session/
const LAST_TURN = 'synth-turn-1-160'

test('长会话虚拟滚动，导航与查找能定位未渲染轮次', async ({ launch, userData }) => {
  test.setTimeout(180_000)
  const { window } = await launch({ fixture: 'virtual-scroll' })
  await window.waitForFunction('document.documentElement.dataset.cairnReady !== undefined')

  // 先建一个空会话，确保点击长会话会真正触发打开。
  const warmup = path.join(userData, 'warmup-project')
  mkdirSync(warmup, { recursive: true })
  await createSession(window, warmup, 'Warmup session')

  const nav = window.getByRole('navigation', { name: '会话' })
  const entry = nav.getByRole('button', { name: SESSION_TITLE }).first()
  await entry.waitFor()
  await entry.click()
  await window
    .getByRole('heading', { level: 2, name: SESSION_TITLE })
    .first()
    .waitFor({ timeout: 60_000 })
  const list = window.getByRole('list', { name: '消息' }).first()
  await list.waitFor({ timeout: 60_000 })
  await window.locator('[data-stream-turn]').first().waitFor({ timeout: 60_000 })

  // 160 轮里只渲染视口附近的一小段。
  await expect
    .poll(async () => window.locator('[data-stream-turn]').count(), { timeout: 30_000 })
    .toBeLessThan(40)
  expect(await window.locator('[data-stream-turn]').count()).toBeGreaterThan(0)

  // 从导航条跳到最后一轮（此时通常未渲染）。
  const rail = window.getByRole('navigation', { name: '对话导航' })
  await rail.getByRole('button', { name: /跳到第 160 轮/ }).click()
  await expect(window.locator(`[data-turn-start][data-stream-turn="${LAST_TURN}"]`)).toBeVisible({
    timeout: 30_000,
  })

  // 查找未渲染轮次里的文本：先滚到该轮，再在 DOM 里高亮。
  await window.keyboard.press('ControlOrMeta+f')
  const find = window.getByRole('textbox', { name: '在对话中查找' })
  await find.fill('第 157 轮处理结果')
  await expect(window.getByText('1/1')).toBeVisible({ timeout: 30_000 })
  await expect(window.locator('[data-stream-turn="synth-turn-1-157"]').first()).toBeVisible({
    timeout: 30_000,
  })
  await expect(
    window.locator('[data-stream-turn="synth-turn-1-157"]').getByText('第 157 轮处理结果').first(),
  ).toBeVisible()

  await find.press('Escape')

  // 回到底部后继续一轮：流式输出跟到底，「回到底部」不出现；上滚后按钮出现。
  await window.evaluate(`(() => {
    const list = document.querySelector('ol[aria-label="消息"]')
    const scroller = list && list.closest('.overflow-y-auto')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  })()`)
  await sendPrompt(window, '虚拟滚动继续')
  await expect(runStatus(window)).toHaveText('空闲', { timeout: 60_000 })
  await expect(window.getByText('虚拟滚动继续').last()).toBeVisible()
  await expect(window.getByRole('button', { name: '回到底部' })).toHaveCount(0)

  // 展开收起的活动组会改高度：重新测量后仍停在底部，不会跳走。
  const collapsed = list.locator('button[aria-expanded="false"]').filter({ visible: true })
  const trigger = await collapsed.first().elementHandle()
  if (trigger !== null) {
    await trigger.click()
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true')
    // 高度重测不会把滚动位置重置到顶部。
    const top = await window.evaluate(
      `(() => {
        const list = document.querySelector('ol[aria-label="消息"]')
        return list?.closest('.overflow-y-auto')?.scrollTop ?? 0
      })()`,
    )
    expect(top).toBeGreaterThan(0)
  }

  // 屏幕阅读器拿到的列表位置以轮次为单位。
  const firstTurn = window.locator('[data-stream-turn]').first()
  expect(Number(await firstTurn.getAttribute('aria-posinset'))).toBeGreaterThan(0)
  expect(Number(await firstTurn.getAttribute('aria-setsize'))).toBeGreaterThan(100)

  await window.evaluate(`(() => {
    const list = document.querySelector('ol[aria-label="消息"]')
    const scroller = list && list.closest('.overflow-y-auto')
    if (scroller) scroller.scrollTop = 0
  })()`)
  await expect(window.getByRole('button', { name: '回到底部' })).toBeVisible()

  // 消息列表自身保持有界（应用外框不在 M11-02 的范围内）。
  expect(await window.locator('ol[aria-label="消息"] *').count()).toBeLessThan(3000)
})
