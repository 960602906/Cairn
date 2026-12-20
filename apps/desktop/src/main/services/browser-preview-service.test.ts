import { createServer } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import {
  BrowserPreviewErrorCode,
  createBrowserPreviewService,
  waitForLocalPort,
  type PreviewBrowserLike,
  type PreviewNativeImageLike,
  type PreviewWebContentsLike,
  type PreviewWindowLike,
} from './browser-preview-service.js'

function fakeImage(
  width: number,
  height: number,
  png: Uint8Array = new Uint8Array([1, 2, 3]),
  jpeg: Uint8Array = new Uint8Array([4, 5]),
): PreviewNativeImageLike {
  return {
    getSize: () => ({ width, height }),
    resize: vi.fn((options: { width?: number; height?: number }) =>
      fakeImage(options.width ?? width, options.height ?? height, png, jpeg),
    ),
    toPNG: vi.fn(() => png),
    toJPEG: vi.fn(() => jpeg),
  } as PreviewNativeImageLike
}

type Emit = (event: string, ...args: unknown[]) => void

function fakeWindow(
  options: {
    image?: PreviewNativeImageLike
    imageError?: unknown
    stateError?: unknown
    rawState?: unknown
    pageState?: { title?: unknown; domText?: unknown; errors?: unknown }
    loadError?: unknown
    loadSyncError?: unknown
    loadPending?: boolean
    installError?: unknown
    onLoad?: (emit: Emit, contents: PreviewWebContentsLike) => void
  } = {},
) {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  const emit: Emit = (event, ...args) => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  const contents: PreviewWebContentsLike = {
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return contents
    },
    setWindowOpenHandler: vi.fn(),
    loadURL: vi.fn(() => {
      emit('dom-ready')
      options.onLoad?.(emit, contents)
      if (options.loadSyncError !== undefined) throw options.loadSyncError
      if (options.loadPending) return new Promise<void>(() => undefined)
      if (options.loadError !== undefined) return Promise.reject(options.loadError)
      return Promise.resolve()
    }),
    executeJavaScript: vi.fn(async (code: string) => {
      if (!code.includes('JSON.stringify')) {
        if (options.installError !== undefined) throw options.installError
        return undefined
      }
      if (options.stateError !== undefined) throw options.stateError
      if (options.rawState !== undefined) return options.rawState
      return JSON.stringify(
        options.pageState ?? { title: 'Demo', domText: '  Hello preview  ', errors: [] },
      )
    }),
    capturePage: vi.fn(async () => {
      if (options.imageError !== undefined) throw options.imageError
      return options.image ?? fakeImage(2000, 1000)
    }),
    setAudioMuted: vi.fn(),
  } as unknown as PreviewWebContentsLike
  const window: PreviewWindowLike = { webContents: contents, destroy: vi.fn() }
  return { window, contents, emit }
}

function setup(
  browserOptions: Parameters<typeof fakeWindow>[0] = {},
  serviceOptions: Partial<Parameters<typeof createBrowserPreviewService>[0]> = {},
) {
  const fake = fakeWindow(browserOptions)
  const createWindow = vi.fn(() => fake.window)
  const createBrowser = vi.fn(async (): Promise<PreviewBrowserLike> => ({ createWindow }))
  const blobs = { put: vi.fn(async () => 'b'.repeat(64)) }
  const service = createBrowserPreviewService({
    blobs,
    createBrowser,
    settleMs: 0,
    ...serviceOptions,
  })
  return { service, createBrowser, createWindow, blobs, fake }
}

describe('browser-preview-service（M13-07）', () => {
  it('collects console messages, failures, page errors, DOM text and resized screenshot', async () => {
    const { service, createBrowser, createWindow, blobs, fake } = setup(
      {
        image: fakeImage(2000, 1000, new Uint8Array([1, 2, 3])),
        pageState: {
          title: 'Demo',
          domText: `  ${'x'.repeat(30)}  `,
          errors: ['Uncaught boom', 42],
        },
        onLoad: (emit) => {
          emit('console-message', {}, 1, 'info ignored', 1, 'a.js')
          emit('console-message', {}, 2, 'legacy warning', 4, 'a.js')
          emit(
            'console-message',
            {},
            { level: 'error', message: 'new error', lineNumber: 7, sourceId: 'b.js' },
          )
          emit('console-message', {}, { level: 'info', message: 'ignored' })
          emit('console-message', {}, { level: 'warning', message: '' })
          emit('did-fail-load', {}, -1, 'subframe ignored', 'http://localhost:3000/x', false)
          emit('did-fail-load', {}, -2, 'main failed', 'http://localhost:3000/', true)
          emit('render-process-gone', {}, { reason: 'crashed' })
          const prevent = vi.fn()
          emit('will-navigate', { url: 'http://evil.example/', preventDefault: prevent })
          expect(prevent).toHaveBeenCalled()
        },
      },
      { domLimit: 20 },
    )
    const result = await service.preview({ url: 'http://localhost:3000/' })
    expect(result.url).toBe('http://localhost:3000/')
    expect(result.title).toBe('Demo')
    expect(result.domText).toBe(`${'x'.repeat(20)}\n... (truncated)`)
    expect(result.consoleEntries).toEqual([
      { level: 'warning', message: 'legacy warning', line: 4, source: 'a.js' },
      { level: 'error', message: 'new error', line: 7, source: 'b.js' },
      { level: 'warning', message: '' },
      { level: 'error', message: 'Uncaught boom', source: 'page' },
      { level: 'error', message: '42', source: 'page' },
    ])
    expect(result.failures).toEqual([
      'Failed to load http://localhost:3000/: main failed (-2)',
      'Renderer process gone: crashed',
      'Blocked navigate: http://evil.example/',
    ])
    expect(result.screenshot).toEqual({
      blobRef: 'b'.repeat(64),
      mimeType: 'image/png',
      data: 'AQID',
      width: 1280,
      height: 640,
    })
    expect(blobs.put).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]))
    expect(fake.contents.setAudioMuted).toHaveBeenCalledWith(true)
    expect(fake.window.destroy).toHaveBeenCalled()
    expect(createBrowser).toHaveBeenCalledTimes(1)
    expect(createWindow).toHaveBeenCalledTimes(1)

    await service.preview({ url: 'http://localhost:3000/again' })
    expect(createBrowser).toHaveBeenCalledTimes(1)
    expect(createWindow).toHaveBeenCalledTimes(2)
  })

  it('falls back to JPEG, then omits the screenshot when encoding or capture fails', async () => {
    const jpeg = setup(
      {
        image: fakeImage(200, 100, new Uint8Array([1, 2, 3, 4]), new Uint8Array([9, 8])),
      },
      { maxScreenshotEdge: 100, maxScreenshotBytes: 3 },
    )
    const result = await jpeg.service.preview({ url: 'http://127.0.0.1:5173/' })
    expect(result.screenshot).toMatchObject({
      mimeType: 'image/jpeg',
      data: 'CQg=',
      width: 100,
      height: 50,
    })

    const oversized = setup(
      {
        image: fakeImage(10, 10, new Uint8Array([1, 2, 3, 4]), new Uint8Array([1, 2, 3, 4])),
      },
      { maxScreenshotBytes: 2 },
    )
    const noShot = await oversized.service.preview({ url: 'http://127.0.0.1:5173/' })
    expect(noShot.screenshot).toBeUndefined()
    expect(noShot.failures.join('\n')).toContain('Screenshot unavailable')
    expect(noShot.failures.join('\n')).toContain('exceeds 2 bytes')

    const captureFailed = setup({ imageError: new Error('capture exploded') })
    const failedShot = await captureFailed.service.preview({ url: 'http://127.0.0.1:5173/' })
    expect(failedShot.screenshot).toBeUndefined()
    expect(failedShot.failures).toContain('Screenshot unavailable: capture exploded')
  })

  it('degrades gracefully on load failures, timeouts and unreadable page state', async () => {
    const loadedWithError = setup({ loadError: new Error('ERR_CONNECTION_REFUSED') })
    const loadResult = await loadedWithError.service.preview({ url: 'http://localhost:3000/' })
    expect(loadResult.failures).toContain(
      'Failed to load http://localhost:3000/: ERR_CONNECTION_REFUSED',
    )
    expect(loadResult.title).toBe('Demo')
    expect(loadResult.screenshot).toBeDefined()

    const timedOut = setup({ loadPending: true }, { loadTimeoutMs: 20 })
    const timeoutResult = await timedOut.service.preview({ url: 'http://localhost:3000/' })
    expect(timeoutResult.failures.join('\n')).toContain(BrowserPreviewErrorCode.Timeout)

    const stateFailed = setup({ stateError: new Error('page gone') })
    const stateResult = await stateFailed.service.preview({ url: 'http://localhost:3000/' })
    expect(stateResult.failures).toContain('Could not read page state: page gone')
    expect(stateResult.title).toBe('')
    expect(stateResult.domText).toBe('')

    const badJson = setup({ rawState: 'not json' })
    const badJsonResult = await badJson.service.preview({ url: 'http://localhost:3000/' })
    expect(badJsonResult.title).toBe('')
    const nonObject = setup({ rawState: 42 })
    expect((await nonObject.service.preview({ url: 'http://localhost:3000/' })).title).toBe('')

    const capped = setup(
      {
        pageState: { title: 1, domText: 2, errors: ['page error ignored when full'] },
        onLoad: (emit) => {
          emit('console-message', {}, 3, 'first')
          emit('console-message', {}, 3, 'second')
        },
      },
      { consoleLimit: 1 },
    )
    const cappedResult = await capped.service.preview({ url: 'http://localhost:3000/' })
    expect(cappedResult.consoleEntries).toEqual([{ level: 'error', message: 'first' }])
    expect(cappedResult.title).toBe('')
    expect(cappedResult.domText).toBe('')
  })

  it('enforces safe mode, URL guard and optional port wait', async () => {
    const safe = setup({}, { safeMode: () => true })
    await expect(safe.service.preview({ url: 'http://localhost:3000/' })).rejects.toMatchObject({
      code: BrowserPreviewErrorCode.Disabled,
    })
    expect(safe.createBrowser).not.toHaveBeenCalled()

    const guarded = setup()
    for (const url of ['https://example.com', 'http://169.254.169.254/', 'file:///etc/passwd']) {
      await expect(guarded.service.preview({ url })).rejects.toMatchObject({
        code: BrowserPreviewErrorCode.InvalidUrl,
      })
    }
    expect(guarded.createBrowser).not.toHaveBeenCalled()

    const waitForPort = vi.fn(async () => undefined)
    const waiting = setup({}, { waitForPort })
    await waiting.service.preview({ url: 'http://localhost:3000/', waitTimeoutMs: 500 })
    expect(waitForPort).toHaveBeenCalledWith('http://localhost:3000/', 500)
    await waiting.service.preview({ url: 'http://localhost:3000/', waitTimeoutMs: 0 })
    expect(waitForPort).toHaveBeenCalledTimes(1)

    const portTimeout = vi.fn(async () => {
      throw new RpcError(BrowserPreviewErrorCode.PortTimeout, { timeoutMs: 10 })
    })
    const failingWait = setup({}, { waitForPort: portTimeout })
    await expect(
      failingWait.service.preview({ url: 'http://localhost:3000/', waitTimeoutMs: 10 }),
    ).rejects.toMatchObject({ code: BrowserPreviewErrorCode.PortTimeout })
  })

  it('reports browser/window creation failures and can retry after a failed factory', async () => {
    const blobs = { put: vi.fn(async () => 'b'.repeat(64)) }
    const createBrowser = vi
      .fn()
      .mockRejectedValueOnce(new Error('electron boot failed'))
      .mockResolvedValue({
        createWindow: async () => {
          throw new Error('window failed')
        },
      })
    const service = createBrowserPreviewService({ blobs, createBrowser, settleMs: 0 })
    await expect(service.preview({ url: 'http://localhost:3000/' })).rejects.toMatchObject({
      code: BrowserPreviewErrorCode.Failed,
    })
    await expect(service.preview({ url: 'http://localhost:3000/' })).rejects.toMatchObject({
      code: BrowserPreviewErrorCode.Failed,
    })

    const rejectingFactory = createBrowserPreviewService({
      blobs,
      createBrowser: async () => {
        throw 'plain failure'
      },
    })
    await expect(rejectingFactory.preview({ url: 'http://localhost:3000/' })).rejects.toMatchObject(
      {
        code: BrowserPreviewErrorCode.Failed,
      },
    )

    const rejectingWindow = createBrowserPreviewService({
      blobs,
      createBrowser: async () => ({
        createWindow: () => {
          throw 'plain window failure'
        },
      }),
      settleMs: 0,
    })
    await expect(rejectingWindow.preview({ url: 'http://localhost:3000/' })).rejects.toMatchObject({
      code: BrowserPreviewErrorCode.Failed,
    })
  })

  it('handles non-string diagnostics, missing details and blocked webviews', async () => {
    const { service } = setup({
      onLoad: (emit) => {
        emit('console-message', {}, { level: 'error', message: 123, lineNumber: 'x', sourceId: '' })
        emit('console-message', {}, 3, 456, undefined, '')
        emit('did-fail-load', {}, undefined, undefined, '', true)
        emit('render-process-gone', {})
        emit('will-attach-webview', { preventDefault: vi.fn() })
      },
      pageState: { title: 'T', domText: 'D', errors: [] },
    })
    const result = await service.preview({ url: 'http://localhost:3000/' })
    expect(result.consoleEntries).toEqual([
      { level: 'error', message: '123' },
      { level: 'error', message: '456' },
    ])
    expect(result.failures).toEqual([
      'Failed to load http://localhost:3000/: error ()',
      'Renderer process gone: unknown',
      'Blocked webview: window',
    ])
  })

  it('uses the real loopback probe and non-zero settle when using defaults', async () => {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address() as { port: number }
    const fake = fakeWindow()
    const blobs = { put: vi.fn(async () => 'b'.repeat(64)) }
    const service = createBrowserPreviewService({
      blobs,
      createBrowser: async () => ({ createWindow: () => fake.window }),
      settleMs: 5,
    })
    try {
      const result = await service.preview({
        url: `http://127.0.0.1:${address.port}/`,
        waitTimeoutMs: 500,
      })
      expect(result.screenshot?.blobRef).toBe('b'.repeat(64))
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    const stringErrors = setup({
      loadError: 'string load failure',
      stateError: 'string state failure',
      imageError: 'string capture failure',
    })
    const failed = await stringErrors.service.preview({ url: 'http://localhost:3000/' })
    expect(failed.failures).toEqual([
      'Failed to load http://localhost:3000/: string load failure',
      'Could not read page state: string state failure',
      'Screenshot unavailable: string capture failure',
    ])
  })

  it('handles install hook failures, sync load throws, empty messages and non-array errors', async () => {
    const { service, fake } = setup({
      installError: new Error('hook install failed'),
      loadSyncError: new Error('sync boom'),
      onLoad: (emit) => {
        emit('console-message', {}, { level: 'error' })
        emit('console-message', {}, 3)
      },
      pageState: { title: 'T', domText: 'D', errors: 'not-array' },
    })
    const result = await service.preview({ url: 'http://localhost:3000/' })
    expect(result.consoleEntries).toEqual([
      { level: 'error', message: '' },
      { level: 'error', message: '' },
    ])
    expect(result.failures).toContain('Failed to load http://localhost:3000/: sync boom')
    expect(result.title).toBe('T')
    expect(fake.window.destroy).toHaveBeenCalled()
  })
})

describe('waitForLocalPort（M13-07）', () => {
  it('resolves when a loopback server accepts connections and times out otherwise', async () => {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address() as { port: number }
    await expect(
      waitForLocalPort(`http://127.0.0.1:${address.port}/`, 500),
    ).resolves.toBeUndefined()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await expect(waitForLocalPort(`http://127.0.0.1:${address.port}/`, 120)).rejects.toMatchObject({
      code: BrowserPreviewErrorCode.PortTimeout,
    })
    await waitForLocalPort('not a valid url', 30).catch(() => undefined)
  })
})
