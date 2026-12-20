/**
 * 主进程离屏浏览器预览服务（M13-07）：
 * - 使用独立隔离的内存 session 与隐藏 BrowserWindow，不共享主应用 cookie / storage；
 * - 只允许 `http://127.0.0.1:*` 与 `http://localhost:*`，导航与弹窗由 `hardenPreviewWebContents` 拦截；
 * - 采集 console warning/error、加载失败、渲染进程退出与未捕获页面异常，提取精简 DOM 文本；
 * - `capturePage()` 缩放后写入 blob 存储（ADR-0052），返回 `{ blobRef, mimeType, data }`；
 * - 截图或页面状态失败时降级为文本摘要；安全模式下禁用。
 */
import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import {
  isAllowedPreviewUrl,
  RpcError,
  type BrowserPreviewResult,
  type PreviewConsoleEntry,
} from '@cairn/protocol'
import { hardenPreviewWebContents } from '../security.js'
import type { BlobStore } from './blob-store.js'

export const BrowserPreviewErrorCode = {
  Disabled: 'browser_preview.disabled',
  InvalidUrl: 'browser_preview.invalid_url',
  PortTimeout: 'browser_preview.port_timeout',
  Timeout: 'browser_preview.timeout',
  Failed: 'browser_preview.failed',
} as const

export interface PreviewNativeImageLike {
  getSize(): { readonly width: number; readonly height: number }
  resize(options: { readonly width?: number; readonly height?: number }): PreviewNativeImageLike
  toPNG(): Uint8Array
  toJPEG(quality: number): Uint8Array
}

export interface PreviewWebContentsLike {
  on(
    event: 'will-navigate' | 'will-redirect',
    listener: (event: { preventDefault(): void; readonly url: string }) => void,
  ): unknown
  on(event: 'will-attach-webview', listener: (event: { preventDefault(): void }) => void): unknown
  on(
    event: 'console-message' | 'did-fail-load' | 'render-process-gone' | 'dom-ready',
    listener: (...args: unknown[]) => void,
  ): unknown
  setWindowOpenHandler(handler: (details: { readonly url: string }) => { action: 'deny' }): void
  loadURL(url: string): Promise<void>
  executeJavaScript(code: string): Promise<unknown>
  capturePage(): Promise<PreviewNativeImageLike>
  setAudioMuted?(muted: boolean): void
}

export interface PreviewWindowLike {
  readonly webContents: PreviewWebContentsLike
  destroy(): void
}

export interface PreviewBrowserLike {
  createWindow(): PreviewWindowLike | Promise<PreviewWindowLike>
}

export interface BrowserPreviewServiceOptions {
  readonly blobs: Pick<BlobStore, 'put'>
  readonly safeMode?: () => boolean
  readonly createBrowser?: () => Promise<PreviewBrowserLike> | PreviewBrowserLike
  readonly waitForPort?: (url: string, timeoutMs: number) => Promise<void>
  readonly loadTimeoutMs?: number
  readonly settleMs?: number
  readonly consoleLimit?: number
  readonly domLimit?: number
  readonly maxScreenshotEdge?: number
  readonly maxScreenshotBytes?: number
}

export interface BrowserPreviewService {
  preview(params: {
    url: string
    waitTimeoutMs?: number | undefined
  }): Promise<BrowserPreviewResult>
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const INSTALL_ERROR_HOOK = `(() => {
  if (window.__cairnPreviewErrors) return;
  window.__cairnPreviewErrors = [];
  window.addEventListener('error', (event) => {
    window.__cairnPreviewErrors.push(String(event.message || (event.error && event.error.message) || 'Uncaught error'));
  });
  window.addEventListener('unhandledrejection', (event) => {
    window.__cairnPreviewErrors.push('Unhandled rejection: ' + String(event.reason));
  });
})()`

const READ_PAGE_STATE = `JSON.stringify({
  title: document.title || '',
  domText: document.body && document.body.innerText ? document.body.innerText : '',
  errors: Array.isArray(window.__cairnPreviewErrors) ? window.__cairnPreviewErrors : []
})`

function normalizeConsoleLevel(value: unknown): 'warning' | 'error' | undefined {
  if (value === 2 || value === 'warning' || value === 'warn') return 'warning'
  if (value === 3 || value === 'error') return 'error'
  return undefined
}

function parseConsoleEntry(args: readonly unknown[]): PreviewConsoleEntry | undefined {
  const second = args[1]
  let level: 'warning' | 'error' | undefined
  let message: string
  let line: number | undefined
  let source: string | undefined
  if (second !== null && typeof second === 'object') {
    const details = second as {
      level?: unknown
      message?: unknown
      lineNumber?: unknown
      sourceId?: unknown
    }
    level = normalizeConsoleLevel(details.level)
    message = typeof details.message === 'string' ? details.message : String(details.message ?? '')
    line = typeof details.lineNumber === 'number' ? details.lineNumber : undefined
    source =
      typeof details.sourceId === 'string' && details.sourceId !== '' ? details.sourceId : undefined
  } else {
    level = normalizeConsoleLevel(second)
    message = typeof args[2] === 'string' ? args[2] : String(args[2] ?? '')
    line = typeof args[3] === 'number' ? args[3] : undefined
    source = typeof args[4] === 'string' && args[4] !== '' ? args[4] : undefined
  }
  if (level === undefined) return undefined
  return {
    level,
    message: message.slice(0, 4_000),
    ...(line === undefined ? {} : { line }),
    ...(source === undefined ? {} : { source }),
  }
}

function parsePageState(value: unknown): { title: string; domText: string; errors: string[] } {
  let data: unknown = value
  if (typeof value === 'string') {
    try {
      data = JSON.parse(value)
    } catch {
      return { title: '', domText: '', errors: [] }
    }
  }
  if (data === null || typeof data !== 'object') {
    return { title: '', domText: '', errors: [] }
  }
  const record = data as { title?: unknown; domText?: unknown; errors?: unknown }
  return {
    title: typeof record.title === 'string' ? record.title : '',
    domText: typeof record.domText === 'string' ? record.domText : '',
    errors: Array.isArray(record.errors) ? record.errors.map((item) => String(item)) : [],
  }
}

function encodeScreenshot(
  image: PreviewNativeImageLike,
  maxEdge: number,
  maxBytes: number,
): { bytes: Uint8Array; mimeType: string; width: number; height: number } {
  let current = image
  let { width, height } = current.getSize()
  if (Math.max(width, height) > maxEdge) {
    const scale = maxEdge / Math.max(width, height)
    current = current.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    })
    ;({ width, height } = current.getSize())
  }
  let mimeType = 'image/png'
  let bytes = current.toPNG()
  if (bytes.length > maxBytes) {
    mimeType = 'image/jpeg'
    bytes = current.toJPEG(72)
  }
  if (bytes.length > maxBytes) {
    throw new Error(`encoded screenshot exceeds ${maxBytes} bytes`)
  }
  return { bytes, mimeType, width, height }
}

function probePort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    let done = false
    const finish = (connected: boolean) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(connected)
    }
    socket.setTimeout(Math.max(50, timeoutMs), () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

/** 等待目标回环 HTTP 端口可连接；超时后抛 `browser_preview.port_timeout`。 */
export async function waitForLocalPort(url: string, timeoutMs: number): Promise<void> {
  const match = /^http:\/\/(localhost|127\.0\.0\.1)(?::(\d+))?/i.exec(url)
  const host = match?.[1] ?? '127.0.0.1'
  const port = Number(match?.[2] ?? '80')
  const deadline = Date.now() + Math.max(1, timeoutMs)
  for (;;) {
    if (await probePort(host, port, Math.max(50, deadline - Date.now()))) return
    if (Date.now() >= deadline) {
      throw new RpcError(BrowserPreviewErrorCode.PortTimeout, { url, timeoutMs })
    }
    await sleep(100)
  }
}

/** 预览专用浏览器（真实 Electron 实现）：独立内存 session、隐藏窗口与最小权限。 */
export async function createElectronPreviewBrowser(): Promise<PreviewBrowserLike> {
  const { BrowserWindow, session } = await import('electron')
  const partition = `cairn-preview-${randomUUID()}`
  const previewSession = session.fromPartition(partition)
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  previewSession.setPermissionCheckHandler(() => false)
  return {
    createWindow() {
      const window = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        paintWhenInitiallyHidden: true,
        webPreferences: {
          partition,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          webviewTag: false,
          navigateOnDragDrop: false,
          safeDialogs: true,
          spellcheck: false,
          backgroundThrottling: false,
        },
      })
      return window as unknown as PreviewWindowLike
    },
  }
}

export function createBrowserPreviewService(
  options: BrowserPreviewServiceOptions,
): BrowserPreviewService {
  const loadTimeoutMs = options.loadTimeoutMs ?? 15_000
  const settleMs = options.settleMs ?? 150
  const consoleLimit = options.consoleLimit ?? 50
  const domLimit = options.domLimit ?? 4_000
  const maxEdge = options.maxScreenshotEdge ?? 1280
  const maxBytes = options.maxScreenshotBytes ?? 1_500_000
  let browser: PreviewBrowserLike | undefined
  let creating: Promise<PreviewBrowserLike> | undefined

  const getBrowser = async (): Promise<PreviewBrowserLike> => {
    if (browser !== undefined) return browser
    const factory = options.createBrowser ?? createElectronPreviewBrowser
    creating ??= Promise.resolve(factory()).then(
      (created) => {
        browser = created
        return created
      },
      (error: unknown) => {
        creating = undefined
        throw error
      },
    )
    return creating
  }

  return {
    async preview(params) {
      if (options.safeMode?.()) {
        throw new RpcError(BrowserPreviewErrorCode.Disabled, { url: params.url })
      }
      if (!isAllowedPreviewUrl(params.url)) {
        throw new RpcError(BrowserPreviewErrorCode.InvalidUrl, { url: params.url })
      }
      if ((params.waitTimeoutMs ?? 0) > 0) {
        await (options.waitForPort ?? waitForLocalPort)(params.url, params.waitTimeoutMs!)
      }
      let previewBrowser: PreviewBrowserLike
      try {
        previewBrowser = await getBrowser()
      } catch (error) {
        throw new RpcError(BrowserPreviewErrorCode.Failed, {
          detail: error instanceof Error ? error.message : String(error),
        })
      }
      let window: PreviewWindowLike
      try {
        window = await previewBrowser.createWindow()
      } catch (error) {
        throw new RpcError(BrowserPreviewErrorCode.Failed, {
          detail: error instanceof Error ? error.message : String(error),
        })
      }
      const contents = window.webContents
      const consoleEntries: PreviewConsoleEntry[] = []
      const failures: string[] = []
      try {
        contents.setAudioMuted?.(true)
        hardenPreviewWebContents(contents, {
          onBlocked: (kind, url) => failures.push(`Blocked ${kind}: ${url || 'window'}`),
        })
        contents.on('console-message', (...args: unknown[]) => {
          if (consoleEntries.length >= consoleLimit) return
          const entry = parseConsoleEntry(args)
          if (entry !== undefined) consoleEntries.push(entry)
        })
        contents.on('did-fail-load', (...args: unknown[]) => {
          const code = args[1]
          const description = args[2]
          const validatedURL = args[3]
          const isMainFrame = args[4]
          if (isMainFrame === false) return
          failures.push(
            `Failed to load ${typeof validatedURL === 'string' && validatedURL !== '' ? validatedURL : params.url}: ${
              typeof description === 'string' ? description : 'error'
            } (${String(code ?? '')})`,
          )
        })
        contents.on('render-process-gone', (...args: unknown[]) => {
          const details = args[1] as { readonly reason?: unknown } | undefined
          failures.push(`Renderer process gone: ${String(details?.reason ?? 'unknown')}`)
        })
        contents.on('dom-ready', () => {
          void contents.executeJavaScript(INSTALL_ERROR_HOOK).catch(() => undefined)
        })
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            contents.loadURL(params.url),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new RpcError(BrowserPreviewErrorCode.Timeout, { timeoutMs: loadTimeoutMs }),
                  ),
                loadTimeoutMs,
              )
            }),
          ])
        } catch (error) {
          failures.push(
            `Failed to load ${params.url}: ${error instanceof Error ? error.message : String(error)}`,
          )
        } finally {
          if (timer !== undefined) clearTimeout(timer)
        }
        if (settleMs > 0) await sleep(settleMs)
        let title = ''
        let domText = ''
        try {
          const state = parsePageState(await contents.executeJavaScript(READ_PAGE_STATE))
          title = state.title
          domText = state.domText.trim()
          if (domText.length > domLimit) domText = `${domText.slice(0, domLimit)}\n... (truncated)`
          for (const message of state.errors) {
            if (consoleEntries.length >= consoleLimit) break
            consoleEntries.push({
              level: 'error',
              message: message.slice(0, 4_000),
              source: 'page',
            })
          }
        } catch (error) {
          failures.push(
            `Could not read page state: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        let screenshot: BrowserPreviewResult['screenshot']
        try {
          const image = await contents.capturePage()
          const encoded = encodeScreenshot(image, maxEdge, maxBytes)
          const blobRef = await options.blobs.put(encoded.bytes)
          screenshot = {
            blobRef,
            mimeType: encoded.mimeType,
            data: Buffer.from(encoded.bytes).toString('base64'),
            width: encoded.width,
            height: encoded.height,
          }
        } catch (error) {
          failures.push(
            `Screenshot unavailable: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return {
          url: params.url,
          title,
          domText,
          consoleEntries: consoleEntries.slice(0, consoleLimit),
          failures,
          ...(screenshot === undefined ? {} : { screenshot }),
        }
      } finally {
        try {
          window.destroy()
        } catch {
          // 窗口已关闭
        }
      }
    },
  }
}
