/**
 * 空闲内存度量（M11-03）：窗口打开、无操作时，渲染进程 10 分钟内存增长不应超过 20 MB。
 *
 * 用 Electron 主进程的 `app.getAppMetrics()` 采样渲染进程 working set（与 runtime-metrics 同源），
 * 只在 `CAIRN_IDLE_MEMORY=1` 下运行。可用 `CAIRN_IDLE_MEMORY_SECONDS` 缩短等待时间。
 */
import { expect, test } from './app.js'

const enabled = process.env['CAIRN_IDLE_MEMORY'] === '1'
const idleSeconds = Number(process.env['CAIRN_IDLE_MEMORY_SECONDS'] ?? 600)

test.skip(!enabled, '需要 CAIRN_IDLE_MEMORY=1 运行空闲内存度量')

test('空闲 10 分钟的渲染进程内存增长', async ({ launch }, testInfo) => {
  test.setTimeout(idleSeconds * 1000 + 180_000)
  const { app, window } = await launch()
  await window.waitForFunction('document.documentElement.dataset.cairnReady !== undefined')
  // 启动阶段的订阅、列表与首次渲染先落定，再开始采样。
  await window.waitForTimeout(5000)

  const readRendererMB = async (): Promise<number> =>
    app.evaluate(({ app }) => {
      const bytes = app
        .getAppMetrics()
        .filter((process) => {
          const type = String(process.type)
          return type === 'Renderer' || type === 'Tab'
        })
        .reduce((sum, process) => sum + (process.memory.workingSetSize ?? 0), 0)
      // Electron 的 workingSetSize 单位是 KB。
      return Math.round((bytes / 1024) * 10) / 10
    })

  const before = await readRendererMB()
  await window.waitForTimeout(idleSeconds * 1000)
  const after = await readRendererMB()
  const growthMB = Math.round((after - before) * 10) / 10
  const payload = { idleSeconds, beforeMB: before, afterMB: after, growthMB }
  console.log(`idle memory: ${JSON.stringify(payload)}`)
  await testInfo.attach('idle-memory', {
    body: JSON.stringify(payload, null, 2),
    contentType: 'application/json',
  })

  expect(growthMB).toBeLessThanOrEqual(20)
})
