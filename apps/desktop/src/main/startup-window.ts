/**
 * 主进程窗口：创建、主题 / 窗口状态、关闭确认与通知聚焦。
 *
 * 从 `startup.ts` 拆出；服务与启动配置由 `StartupWindowContext` 注入。
 */
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen } from 'electron'
import { shouldConfirmClose } from './close-guard.js'
import { writeFallbackHtml } from './fallback-page.js'
import { mainT } from './main-i18n.js'
import type { createQuitGuard } from './quit-guard.js'
import type { createActivityService } from './services/activity-service.js'
import type { createRendererGateway } from './services/renderer-gateway.js'
import type { createSettingsService } from './services/settings-service.js'
import { restoreWindowState, type createWindowStateService } from './services/window-state.js'
import { nextZoomLevel, zoomActionFor } from './window-zoom.js'
import { resolveChromeTheme, windowChromeOptions } from './window-chrome.js'
import { createRendererChannel } from './services/renderer-transport.js'
import type { NavigationPolicy } from './security.js'
import { WINDOW_CONTROLS_CHANNEL } from '../shared/window-controls.js'
import { secureWebPreferences } from './security.js'
import { isTracing, mark } from './startup-trace.js'

export interface StartupWindowContext {
  readonly quitGuard: ReturnType<typeof createQuitGuard>
  readonly settings: ReturnType<typeof createSettingsService>
  readonly windowState: ReturnType<typeof createWindowStateService>
  readonly activity: ReturnType<typeof createActivityService>
  readonly gateway: ReturnType<typeof createRendererGateway>
  readonly reportError: (error: unknown) => void
  readonly navigationPolicy: NavigationPolicy
  readonly rendererFile: string
  readonly fallbackFile?: string | undefined
  readonly logsDir?: string | undefined
  readonly dataDir?: string | undefined
  readonly devServerUrl: string | undefined
}

const LOAD_TIMEOUT_MS = 15_000
const RENDERER_CRASH_WINDOW_MS = 60_000

export function createStartupWindow(ctx: StartupWindowContext) {
  const {
    quitGuard,
    settings,
    windowState,
    activity,
    gateway,
    reportError,
    navigationPolicy,
    rendererFile,
    fallbackFile,
    logsDir = '',
    dataDir = '',
    devServerUrl,
  } = ctx

  function loadAppContent(target: BrowserWindow): void {
    if (devServerUrl) void target.loadURL(devServerUrl)
    else void target.loadFile(rendererFile)
  }

  function showFallbackPage(target: BrowserWindow, code: string, reason: string): void {
    if (target.isDestroyed() || !fallbackFile) return
    const locale = settings.get().locale
    try {
      writeFallbackHtml(fallbackFile, {
        code,
        reason,
        logsDir,
        dataDir,
        title: mainT(locale, 'fallback.title'),
        heading: mainT(locale, 'fallback.heading'),
        description: mainT(locale, 'fallback.description'),
        retryLabel: mainT(locale, 'fallback.retry'),
        openLogsLabel: mainT(locale, 'fallback.openLogs'),
        openDataLabel: mainT(locale, 'fallback.openData'),
        copyLabel: mainT(locale, 'fallback.copy'),
        copiedLabel: mainT(locale, 'fallback.copied'),
        noUploadNote: mainT(locale, 'fallback.noUpload'),
      })
      void target.loadFile(fallbackFile)
    } catch (error) {
      reportError(error)
    }
    if (!target.isVisible()) target.show()
  }

  function reloadPrimaryWindow(): void {
    const target = BrowserWindow.getAllWindows()[0]
    if (target && !target.isDestroyed()) loadAppContent(target)
  }

  /** 第二实例启动时聚焦已有窗口（M5-01）；还没有窗口时什么也不做。 */
  function focusPrimaryWindow(): void {
    const window = BrowserWindow.getAllWindows()[0]
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  /** 通知点击时聚焦已有窗口；macOS 关闭全部窗口后仍可能无窗体，需新建。 */
  function focusOrCreateWindow(): BrowserWindow | undefined {
    let window = BrowserWindow.getAllWindows()[0]
    if (window === undefined) window = createWindow()
    if (window === undefined) return undefined
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return window
  }

  /**
   * 聚焦或新建窗口后再打开会话。新建窗口时渲染进程尚未连接网关，需等
   * `did-finish-load` 再发 `activity.open`，否则点击通知无效果。
   */
  function openActivitySessionWhenReady(open: () => void): void {
    const window = focusOrCreateWindow()
    if (window === undefined) return
    if (window.webContents.isLoading()) {
      window.webContents.once('did-finish-load', open)
    } else {
      open()
    }
  }

  /**
   * 空闲 IPC 度量（M11-01）：只在 `CAIRN_E2E_IPC_COUNT=1` 时累计渲染→主请求数，
   * e2e 通过 `app.evaluate` 读取；生产环境不安装计数器。
   */
  function recordRendererRequest(): void {
    const state = globalThis as { __cairnIpcRequests?: number }
    state.__cairnIpcRequests = (state.__cairnIpcRequests ?? 0) + 1
  }

  function createWindow(): BrowserWindow | undefined {
    if (!quitGuard.canCreateWindow()) return undefined
    const theme = resolveChromeTheme(settings.get().theme, nativeTheme.shouldUseDarkColors)
    const restored = restoreWindowState(
      windowState.get(),
      screen.getAllDisplays().map((display) => display.workArea),
    )
    const window = new BrowserWindow({
      width: restored.width,
      height: restored.height,
      ...(restored.x !== undefined && restored.y !== undefined
        ? { x: restored.x, y: restored.y }
        : {}),
      show: false,
      ...windowChromeOptions(process.platform, theme),
      webPreferences: secureWebPreferences(join(import.meta.dirname, '../preload/index.cjs')),
    })
    window.webContents.setZoomLevel(restored.zoomLevel)
    if (restored.maximized) window.maximize()

    const rememberWindowState = () => {
      if (window.isDestroyed()) return
      const bounds = window.getNormalBounds()
      windowState.update({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        maximized: window.isMaximized(),
        zoomLevel: window.webContents.getZoomLevel(),
      })
    }
    window.on('resize', rememberWindowState)
    window.on('move', rememberWindowState)
    window.on('close', () => {
      rememberWindowState()
      windowState.flush()
    })

    // 缩放：⌘+ / ⌘- / ⌘0（Windows/Linux 用 Ctrl），随窗口状态一起记住。
    window.webContents.on('before-input-event', (event, input) => {
      const action = zoomActionFor(input, process.platform)
      if (action === undefined) return
      event.preventDefault()
      window.webContents.setZoomLevel(nextZoomLevel(window.webContents.getZoomLevel(), action))
      rememberWindowState()
    })

    // Windows / Linux 上关闭窗口等于退出：有运行中的会话时先确认，避免误关中断回复。
    let closeConfirmed = false
    let closePromptOpen = false
    window.on('close', (event) => {
      if (closeConfirmed) return
      let running: number
      try {
        running = activity.list().counts.running
      } catch (error) {
        reportError(error)
        return
      }
      if (!shouldConfirmClose(process.platform, running)) return
      event.preventDefault()
      if (closePromptOpen) return
      closePromptOpen = true
      const locale = settings.get().locale
      void dialog
        .showMessageBox(window, {
          type: 'warning',
          title: app.getName(),
          message: mainT(locale, 'close.running', { running }),
          detail: mainT(locale, 'close.detail'),
          buttons: [mainT(locale, 'close.cancel'), mainT(locale, 'close.confirm')],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        .then(({ response }) => {
          closePromptOpen = false
          if (response !== 1 || window.isDestroyed()) return
          closeConfirmed = true
          window.close()
        })
        .catch((error) => {
          closePromptOpen = false
          reportError(error)
        })
    })

    const countIpcRequests = process.env['CAIRN_E2E_IPC_COUNT'] === '1'
    if (countIpcRequests) {
      const state = globalThis as { __cairnIpcRequests?: number }
      state.__cairnIpcRequests ??= 0
    }
    const connection = gateway.connect(
      createRendererChannel({
        ipcMain,
        contents: window.webContents,
        policy: navigationPolicy,
        onRejected: (reason, url) => reportError(new Error(`IPC rejected (${reason}): ${url}`)),
        ...(countIpcRequests ? { onRequest: recordRendererRequest } : {}),
      }),
    )
    window.once('closed', () => connection.close())
    window.on('maximize', () => {
      rememberWindowState()
      window.webContents.send(WINDOW_CONTROLS_CHANNEL.maximizedChanged, true)
    })
    window.on('unmaximize', () => {
      rememberWindowState()
      window.webContents.send(WINDOW_CONTROLS_CHANNEL.maximizedChanged, false)
    })
    window.once('ready-to-show', () => window.show())

    // M12-01：渲染进程崩溃恢复（首次自动重载，短时间二次崩溃显示兜底页）、加载失败与 15 秒超时兜底。
    let lastCrashAt = 0
    let showingFallback = false
    let loadTimer: ReturnType<typeof setTimeout> | undefined
    const clearLoadTimer = () => {
      if (loadTimer !== undefined) {
        clearTimeout(loadTimer)
        loadTimer = undefined
      }
    }
    const armLoadTimer = () => {
      clearLoadTimer()
      loadTimer = setTimeout(() => {
        if (window.isDestroyed() || showingFallback) return
        showingFallback = true
        reportError(new Error(`Renderer load timed out after ${LOAD_TIMEOUT_MS}ms`))
        showFallbackPage(window, 'CAIRN_RENDERER_LOAD_TIMEOUT', 'Window load timed out (15s)')
      }, LOAD_TIMEOUT_MS)
    }

    window.webContents.on('did-finish-load', () => {
      clearLoadTimer()
      if (showingFallback && !window.webContents.getURL().endsWith('fallback.html')) {
        showingFallback = false
      }
    })
    window.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return
        clearLoadTimer()
        if (showingFallback) return
        showingFallback = true
        reportError(
          new Error(`Renderer did-fail-load (${errorCode}): ${errorDescription} [${validatedURL}]`),
        )
        showFallbackPage(
          window,
          `CAIRN_LOAD_FAILED_${errorCode}`,
          errorDescription || 'Failed to load UI',
        )
      },
    )
    window.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      clearLoadTimer()
      const now = Date.now()
      reportError(
        new Error(`Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`),
      )
      if (now - lastCrashAt > RENDERER_CRASH_WINDOW_MS) {
        lastCrashAt = now
        showingFallback = false
        armLoadTimer()
        window.webContents.reload()
        return
      }
      showingFallback = true
      showFallbackPage(
        window,
        'CAIRN_RENDERER_CRASHED',
        `${details.reason} (exitCode=${details.exitCode})`,
      )
    })
    window.once('closed', clearLoadTimer)

    armLoadTimer()
    loadAppContent(window)
    return window
  }

  /**
   * 开发期计时：等界面写出 `data-cairn-ready`（新对话页可输入），记下真正可交互的时间。
   * 只在开启启动计时时轮询，生产构建完全不执行。
   */
  async function markRendererReady(window: BrowserWindow): Promise<void> {
    if (!isTracing()) return
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && !window.isDestroyed()) {
      const ready = (await window.webContents
        .executeJavaScript("document.documentElement.dataset.cairnReady ?? ''")
        .catch(() => '')) as string
      if (ready !== '') {
        mark(`renderer_ready=${ready}ms`)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    reportError(
      new Error(
        `Child process gone (${details.type}${details.name ? `:${details.name}` : ''}): ${details.reason} (exitCode=${details.exitCode})`,
      ),
    )
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  return {
    focusPrimaryWindow,
    createWindow,
    markRendererReady,
    openActivitySessionWhenReady,
    reloadPrimaryWindow,
  }
}
