/**
 * 长会话性能度量（M11-01）：1 个会话、2000 轮、约 3 万个事件。
 *
 * 只在 `CAIRN_PERF=1` 下运行。测首屏打开时间、DOM 节点数、从底部滚到顶部的 long task，
 * 结果写入 JSON 附件；M11-02 完成后按 §3 门槛拦截。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from './app.js'
import { createSession } from './session.js'

const enabled = process.env['CAIRN_PERF'] === '1'
const SESSION_TITLE = /Long session/

test.skip(!enabled, '需要 CAIRN_PERF=1 运行长会话度量')

test('打开并滚动 2000 轮会话', async ({ launch, userData }, testInfo) => {
  test.setTimeout(300_000)
  const { window, app } = await launch({ fixture: 'long-session' })
  let mainLog = ''
  app.process().stdout?.on('data', (chunk: Buffer) => {
    mainLog += chunk.toString('utf8')
  })
  await window.waitForFunction('document.documentElement.dataset.cairnReady !== undefined')
  const readyMs = Number(await window.locator('html').getAttribute('data-cairn-ready'))

  // 只有一个长会话时应用可能直接打开它；先建一个空会话，确保下面点击会真正触发打开。
  const warmup = path.join(userData, 'warmup-project')
  mkdirSync(warmup, { recursive: true })
  await createSession(window, warmup, 'Warmup session')

  const nav = window.getByRole('navigation', { name: '会话' })
  const entry = nav.getByRole('button', { name: SESSION_TITLE }).first()
  await entry.waitFor()
  const openStartedAt = Date.now()
  // 打开长会话会让渲染进程忙很久，用 dispatchEvent 避免 Playwright 等待导航/操作确认。
  await entry.dispatchEvent('click')
  await window
    .getByRole('heading', { level: 2, name: SESSION_TITLE })
    .first()
    .waitFor({ timeout: 180_000 })
  await window.getByRole('list', { name: '消息' }).first().waitFor({ timeout: 180_000 })
  await window.locator('[data-turn]').first().waitFor({ timeout: 180_000 })
  const firstScreenMs = Date.now() - openStartedAt

  // 等渲染稳定：虚拟列表下可见轮次节点数会很快稳定。
  let previous = -1
  for (let attempt = 0; attempt < 120; attempt++) {
    const count = await window.locator('[data-turn]').count()
    if (count > 0 && count === previous) break
    previous = count
    await window.waitForTimeout(500)
  }
  const renderStableMs = Date.now() - openStartedAt
  const renderedTurns = await window.locator('[data-turn]').count()

  const warmupEntry = nav.getByRole('button', { name: 'Warmup session' }).first()
  await warmupEntry.dispatchEvent('click')
  await warmupEntry.waitFor()
  const warmOpenStartedAt = Date.now()
  await entry.dispatchEvent('click')
  await window.locator('[data-turn]').first().waitFor({ timeout: 60_000 })
  const warmFirstScreenMs = Date.now() - warmOpenStartedAt

  const metrics = (await window.evaluate(`(async () => {
    const list = document.querySelector('ol[aria-label="消息"]')
    const scroller = list && list.closest('.overflow-y-auto')
    if (!scroller) return { error: 'no-scroller' }
    const durations = []
    const observer = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) durations.push(entry.duration)
    })
    observer.observe({ entryTypes: ['longtask'] })
    scroller.scrollTop = scroller.scrollHeight
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const started = performance.now()
    while (performance.now() - started < 2000) {
      scroller.scrollTop = Math.max(0, scroller.scrollTop - scroller.clientHeight)
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    scroller.scrollTop = 0
    await new Promise((resolve) => setTimeout(resolve, 500))
    observer.disconnect()
    const listNodes = list ? list.querySelectorAll('*').length : 0
    return {
      longTasks: durations,
      maxLongTaskMs: Math.max(0, ...durations),
      totalLongTaskMs: durations.reduce((sum, value) => sum + value, 0),
      domNodes: document.querySelectorAll('*').length,
      messageDomNodes: listNodes,
      listNodes,
      chromeNodes: document.querySelectorAll('*').length - listNodes
    }
  })()`)) as {
    error?: string
    longTasks?: number[]
    maxLongTaskMs?: number
    totalLongTaskMs?: number
    domNodes?: number
    messageDomNodes?: number
  }

  expect(readyMs).toBeGreaterThan(0)
  expect(firstScreenMs).toBeGreaterThan(0)
  expect(metrics.error).toBeUndefined()
  // M11-02 §3 验收门槛：长会话首屏、整页 DOM、滚动 long task。
  expect(firstScreenMs).toBeLessThanOrEqual(800)
  expect(warmFirstScreenMs).toBeLessThanOrEqual(800)
  expect(metrics.domNodes!).toBeLessThanOrEqual(5000)
  expect(metrics.messageDomNodes!).toBeLessThanOrEqual(5000)
  expect(metrics.maxLongTaskMs!).toBeLessThanOrEqual(100)
  expect(metrics.totalLongTaskMs!).toBeLessThanOrEqual(1000)
  const payload = {
    readyMs,
    firstScreenMs,
    warmFirstScreenMs,
    renderStableMs,
    renderedTurns,
    ...metrics,
  }
  console.log(`long-session perf: ${JSON.stringify(payload)}`)
  for (const line of mainLog.split('\n').filter((line) => line.includes('[cairn-perf]'))) {
    console.log(line)
  }
  await testInfo.attach('long-session-perf', {
    body: JSON.stringify(payload, null, 2),
    contentType: 'application/json',
  })
})
