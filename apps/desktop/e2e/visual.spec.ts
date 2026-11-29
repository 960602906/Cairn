/**
 * 视觉验收（三栏布局）：主题切换 + 六档窗口尺寸。
 *
 * - 默认跟随系统；浅色、深色都必须真的写到 <html data-theme>。
 * - 没有图标栏；252px 左栏 ≥900px 常驻，<900px 改为抽屉，由顶栏按钮展开。
 * - 工作台 ≥1440px 占布局宽度，更窄时是右侧浮层。
 * - 页面不能出现横向滚动，输入框始终可见。
 * - 截图保存到 .cache/cairn-visual-check/live，便于人工复核。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './app.js'
import { resizeWindow } from './window-size.js'
import {
  createSession,
  liveMessage,
  projectDir,
  runStatus,
  sendPrompt,
  sessionPanel,
} from './session.js'

const ARTIFACTS = path.resolve(import.meta.dirname, '../../../.cache/cairn-visual-check/live')
mkdirSync(ARTIFACTS, { recursive: true })

const SIZES = [
  { width: 1920, height: 1080 },
  { width: 1600, height: 1000 },
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 880, height: 800 },
] as const

async function noHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => {
    const view = globalThis as unknown as {
      innerWidth: number
      document: {
        documentElement: { scrollWidth: number }
        body: { scrollWidth: number }
      }
    }
    return {
      inner: view.innerWidth,
      document: view.document.documentElement.scrollWidth,
      body: view.document.body.scrollWidth,
    }
  })
  expect(metrics.document, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.inner + 1)
  expect(metrics.body, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.inner + 1)
}

/**
 * 直接写 `data-theme`，用于给同一条状态拍浅色 / 深色两张截图（持久化在别处断言）。
 * 等颜色过渡结束再返回，避免截图停在过渡中间。
 */
async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate(async (value) => {
    const view = globalThis as unknown as {
      document: {
        documentElement: { setAttribute(name: string, value: string): void }
        getAnimations(): readonly {
          readonly constructor: { readonly name: string }
          readonly finished: Promise<unknown>
        }[]
      }
    }
    view.document.documentElement.setAttribute('data-theme', value)
    // 只等颜色过渡：循环动画（转圈、微光）永远不结束，不能一起等。
    await Promise.all(
      view.document
        .getAnimations()
        .filter((animation) => animation.constructor.name === 'CSSTransition')
        .map((animation) => animation.finished.catch(() => undefined)),
    )
  }, theme)
}

const themeOf = (page: Page) =>
  page.evaluate(() => {
    const view = globalThis as unknown as {
      document: { documentElement: { dataset: Record<string, string | undefined> } }
    }
    return view.document.documentElement.dataset['theme']
  })

const sessions = (page: Page) => page.getByRole('navigation', { name: '会话' })
const panel = (page: Page) => sessionPanel(page)

/** 元素最终生效的背景色；遮罩必须真的生成样式，不能因为主题里没有这个颜色而变透明。 */
const backgroundOf = (locator: Locator) =>
  locator.evaluate((el) => {
    const view = globalThis as unknown as {
      getComputedStyle(target: unknown): { backgroundColor: string }
    }
    return view.getComputedStyle(el).backgroundColor
  })

test('layouts hold at every target size and themes apply', async ({ launch, userData }) => {
  const app = await launch({ env: { CAIRN_RUNTIME: 'fake' } })
  const window = app.window
  await createSession(window, projectDir(userData), '重构设置页的信息层级')
  await sendPrompt(window, '把「模型供应商」拆成独立入口，并统一表单控件的间距。')
  await expect(runStatus(window)).toHaveText('空闲')

  // 第一次启动没有保存过主题，跟随系统解析成浅色或深色。
  await resizeWindow(app.app, window, { width: 1440, height: 900 })
  await expect.poll(() => themeOf(window)).toMatch(/^(light|dark)$/)
  await expect(panel(window)).toBeVisible()

  for (const size of SIZES) {
    await resizeWindow(app.app, window, size)
    await noHorizontalOverflow(window)
    await expect(window.getByRole('navigation', { name: '全局导航' })).toHaveCount(0)
    await expect(window.getByLabel('输入消息')).toBeVisible()
    await window.screenshot({
      path: path.join(ARTIFACTS, `chat-${size.width}x${size.height}.png`),
    })
  }

  // 1440：左栏 252 / 会话信息栏 420，中间是对话。
  await resizeWindow(app.app, window, { width: 1440, height: 900 })
  const widthOf = async (locator: ReturnType<typeof sessions>) =>
    Math.round((await locator.boundingBox())!.width)
  expect(Math.round((await sessions(window).boundingBox())!.x)).toBeLessThanOrEqual(8)
  expect(Math.abs((await widthOf(sessions(window))) - 252)).toBeLessThanOrEqual(2)
  // 工作台从浮层切换为常驻时会有 200ms 的宽度过渡，等它稳定下来。
  await expect
    .poll(async () => Math.abs((await widthOf(panel(window))) - 420))
    .toBeLessThanOrEqual(2)
  await noHorizontalOverflow(window)

  // 1024：会话列仍在，工作台改为浮层，默认收起。
  await resizeWindow(app.app, window, { width: 1024, height: 768 })
  await expect(sessions(window)).toBeVisible()
  await expect(panel(window)).toBeHidden()
  await window.getByRole('button', { name: '会话信息', exact: true }).click()
  await expect(panel(window)).toBeVisible()
  // 主题去掉了 Tailwind 自带的调色板，写 bg-black 不会生成样式；浮层背后必须有 --scrim 遮罩。
  const panelScrim = window.getByTestId('session-panel-overlay')
  await expect(panelScrim).toBeVisible()
  expect(await backgroundOf(panelScrim)).toBe('rgba(0, 0, 0, 0.45)')
  await noHorizontalOverflow(window)
  await window.screenshot({ path: path.join(ARTIFACTS, 'panel-overlay-1024x768.png') })
  await window.getByRole('button', { name: '会话信息', exact: true }).click()
  await expect(panel(window)).toBeHidden()

  // 880：左栏变成抽屉，由顶栏按钮展开。
  await resizeWindow(app.app, window, { width: 880, height: 800 })
  await expect(sessions(window)).toHaveCount(0)
  await window.getByRole('button', { name: '展开侧栏' }).click()
  await expect(sessions(window)).toBeVisible()
  const sidebarScrim = window.getByTestId('sidebar-scrim')
  await expect(sidebarScrim).toBeVisible()
  expect(await backgroundOf(sidebarScrim)).toBe('rgba(0, 0, 0, 0.45)')
  await noHorizontalOverflow(window)
  await window.screenshot({ path: path.join(ARTIFACTS, 'sessions-drawer-880x800.png') })
  await window.keyboard.press('Escape')
  await expect(sessions(window)).toHaveCount(0)

  // 880：设置页同样不能横向溢出。设置入口在左栏抽屉里。
  await window.getByRole('button', { name: '展开侧栏' }).click()
  await window.getByRole('button', { name: /^设置/ }).click()
  await expect(window.getByRole('heading', { name: '通用与外观' })).toBeVisible()
  await noHorizontalOverflow(window)
  await window.screenshot({ path: path.join(ARTIFACTS, 'settings-880x800.png') })
  await window.keyboard.press('Escape')
  await expect(window.getByRole('heading', { name: '通用与外观' })).toHaveCount(0)

  // 主题：浅色、深色逐个应用并截图。
  await resizeWindow(app.app, window, { width: 1440, height: 900 })
  await window.getByRole('button', { name: /^设置/ }).click()
  await window
    .getByRole('navigation', { name: '设置分类' })
    .getByRole('button', { name: /^通用与外观/ })
    .click()
  const themes = window.getByRole('radiogroup', { name: '主题' })
  for (const [label, id] of [
    ['深色', 'dark'],
    ['浅色', 'light'],
  ] as const) {
    await themes.getByRole('radio', { name: new RegExp(`^${label}`) }).click()
    await expect.poll(() => themeOf(window)).toBe(id)
    await noHorizontalOverflow(window)
    await window.screenshot({
      path: path.join(ARTIFACTS, `theme-${id}.png`),
    })
  }
})

/**
 * 状态呈现（聊天区域状态显示优化方案 §5）：空会话引导、停止结局的分级卡片在浅色 / 深色下都可读，
 * 并且输入框上方没有新增可见状态条、计时或「按 Esc 停止」提示。
 */
test('chat status reads the same in both themes without a status bar', async ({
  launch,
  userData,
}) => {
  const app = await launch({ env: { CAIRN_RUNTIME: 'fake' } })
  const window = app.window
  await createSession(window, projectDir(userData), '状态呈现')
  await resizeWindow(app.app, window, { width: 1440, height: 900 })

  // 输入框上方没有状态条：唯一的 role=status 是不占位的读屏播报。
  const status = runStatus(window)
  await expect(status).toHaveText('空闲')
  const box = await status.boundingBox()
  expect(box?.height ?? 0).toBeLessThanOrEqual(1)
  await expect(window.getByText(/按 Esc 停止|已用时间|剩余步数/)).toHaveCount(0)

  // 空会话：品牌图形 + 一句引导，而不是一条空白。
  await expect(window.getByText('开始一个新任务')).toBeVisible()
  await setTheme(window, 'light')
  await window.screenshot({ path: path.join(ARTIFACTS, 'chat-empty-light.png') })
  await setTheme(window, 'dark')
  await window.screenshot({ path: path.join(ARTIFACTS, 'chat-empty-dark.png') })

  // 停止结局：中性卡片加图标标签，浅色 / 深色下都能分辨。
  const long = '这是一段很长的输入，用来在回复过程中停止。'.repeat(8)
  await sendPrompt(window, long)
  await expect(liveMessage(window)).toContainText(long.slice(0, 5))
  await window.getByRole('button', { name: '停止', exact: true }).click()
  await expect(runStatus(window)).toHaveText('空闲')
  // 中途停止时只保留「未完成」提示，不再另挂一条结局卡片。
  await expect(window.getByText('已停止 — 回复未完成')).toBeVisible()
  await expect(window.getByRole('img', { name: '已停止' })).toHaveCount(0)
  await expect(window.getByText('开始一个新任务')).toHaveCount(0)
  await setTheme(window, 'light')
  await noHorizontalOverflow(window)
  await window.screenshot({ path: path.join(ARTIFACTS, 'chat-stopped-light.png') })
  await setTheme(window, 'dark')
  await noHorizontalOverflow(window)
  await window.screenshot({ path: path.join(ARTIFACTS, 'chat-stopped-dark.png') })
})

test('structured review JSON renders a verdict card in both themes', async ({
  launch,
  userData,
}) => {
  const app = await launch({ env: { CAIRN_RUNTIME: 'fake' } })
  const window = app.window
  await createSession(window, projectDir(userData), '审查结果展示')
  await resizeWindow(app.app, window, { width: 1440, height: 900 })
  const payload = JSON.stringify({
    verdict: 'pass',
    summary: '没有阻塞问题',
    findings: [{ severity: 'low', file: 'src/math.ts', line: 12, message: '命名可更清晰' }],
  })
  await sendPrompt(window, payload)
  const review = window.getByTestId('structured-review-result')
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('通过')
  await expect(review).toContainText('没有阻塞问题')
  await expect(review).toContainText('src/math.ts:12')
  await expect(review.getByText(/"verdict"/)).toHaveCount(0)
  const { E2E_ARTIFACTS } = await import('./artifacts.js')
  mkdirSync(E2E_ARTIFACTS, { recursive: true })
  await setTheme(window, 'light')
  await review.screenshot({ path: path.join(ARTIFACTS, 'structured-review-light.png') })
  await review.screenshot({ path: path.join(E2E_ARTIFACTS, 'structured-review-light.png') })
  await setTheme(window, 'dark')
  await review.screenshot({ path: path.join(ARTIFACTS, 'structured-review-dark.png') })
  await review.screenshot({ path: path.join(E2E_ARTIFACTS, 'structured-review-dark.png') })
})
