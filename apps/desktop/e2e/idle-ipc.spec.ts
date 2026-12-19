/**
 * 空闲 IPC 度量（M11-01）：窗口打开、无操作时，渲染进程不应再定时发起 IPC。
 *
 * 计数在主进程的渲染→主传输层（`renderer-transport.ts` 的 `onRequest`），只统计通过发送方
 * 校验的请求；主→渲染的订阅推送不计入。只在 `CAIRN_PERF=1` 下运行，结果写入 JSON 附件，
 * M11-03 完成前只上报，不按 §3「空闲 IPC = 0」拦截。
 *
 * 可用 `CAIRN_IDLE_IPC_SECONDS` 缩短等待时间（默认 60 秒）。
 */
import { expect, test } from './app.js'

const enabled = process.env['CAIRN_PERF'] === '1'
const idleSeconds = Number(process.env['CAIRN_IDLE_IPC_SECONDS'] ?? 60)

test.skip(!enabled, '需要 CAIRN_PERF=1 运行空闲 IPC 度量')

test('空闲 60 秒的渲染进程 IPC 调用次数', async ({ launch }, testInfo) => {
  test.setTimeout(idleSeconds * 1000 + 120_000)
  const { app, window } = await launch({ env: { CAIRN_E2E_IPC_COUNT: '1' } })
  await window.waitForFunction('document.documentElement.dataset.cairnReady !== undefined')
  // 启动阶段的订阅、列表与首次渲染请求先落定，再开始计数。
  await window.waitForTimeout(3000)

  const readCount = () =>
    app.evaluate(() => (globalThis as { __cairnIpcRequests?: number }).__cairnIpcRequests ?? 0)
  const before = await readCount()
  await window.waitForTimeout(idleSeconds * 1000)
  const after = await readCount()

  expect(after).toBeGreaterThanOrEqual(before)
  const payload = { idleSeconds, before, after, calls: after - before }
  console.log(`idle ipc: ${JSON.stringify(payload)}`)
  await testInfo.attach('idle-ipc', {
    body: JSON.stringify(payload, null, 2),
    contentType: 'application/json',
  })
})
