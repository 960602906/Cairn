import { describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => {
  const session = {
    setPermissionRequestHandler: vi.fn(
      (_contents: unknown, _permission: string, _callback: (granted: boolean) => void) => undefined,
    ),
    setPermissionCheckHandler: vi.fn((_contents: unknown, _permission: string) => false),
  }
  const fromPartition = vi.fn((_partition: string) => session)
  const constructed: unknown[] = []
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  const contents = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return contents
    },
    setWindowOpenHandler: vi.fn(),
    loadURL: vi.fn(async () => {
      emit('dom-ready')
    }),
    executeJavaScript: vi.fn(async (code: string) =>
      code.includes('JSON.stringify')
        ? JSON.stringify({ title: 'Electron preview', domText: 'Rendered', errors: [] })
        : undefined,
    ),
    capturePage: vi.fn(async () => ({
      getSize: () => ({ width: 100, height: 50 }),
      resize() {
        return this
      },
      toPNG: () => new Uint8Array([1, 2, 3]),
      toJPEG: () => new Uint8Array([4]),
    })),
    setAudioMuted: vi.fn(),
  }
  class BrowserWindow {
    readonly webContents = contents
    readonly options: unknown
    destroy = vi.fn()
    constructor(options: unknown) {
      this.options = options
      constructed.push(options)
    }
  }
  return {
    session,
    contents,
    constructed,
    BrowserWindow,
    fromPartition,
  }
})

vi.mock('electron', () => ({
  BrowserWindow: electronMock.BrowserWindow,
  session: { fromPartition: electronMock.fromPartition },
}))

describe('createElectronPreviewBrowser（M13-07）', () => {
  it('uses an isolated in-memory partition, hardened webPreferences and denies permissions', async () => {
    const { createElectronPreviewBrowser } = await import('./browser-preview-service.js')
    const browser = await createElectronPreviewBrowser()
    expect(electronMock.fromPartition).toHaveBeenCalledTimes(1)
    const partition = electronMock.fromPartition.mock.calls[0]?.[0] as string
    expect(partition).toMatch(/^cairn-preview-/)
    expect(partition.startsWith('persist:')).toBe(false)

    const requestHandler = electronMock.session.setPermissionRequestHandler.mock.calls[0]?.[0] as (
      contents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
    ) => void
    const callback = vi.fn()
    requestHandler(null, 'media', callback)
    expect(callback).toHaveBeenCalledWith(false)
    const checkHandler = electronMock.session.setPermissionCheckHandler.mock.calls[0]?.[0] as (
      contents: unknown,
      permission: string,
    ) => boolean
    expect(checkHandler(null, 'media')).toBe(false)

    const window = await browser.createWindow()
    expect(window.webContents).toBe(electronMock.contents)
    expect(electronMock.constructed[0]).toMatchObject({
      show: false,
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
  })

  it('uses the Electron browser as the default service factory', async () => {
    const { createBrowserPreviewService } = await import('./browser-preview-service.js')
    const blobs = { put: vi.fn(async () => 'c'.repeat(64)) }
    const service = createBrowserPreviewService({ blobs, settleMs: 0 })
    const result = await service.preview({ url: 'http://localhost:3000/' })
    expect(result.title).toBe('Electron preview')
    expect(result.domText).toBe('Rendered')
    expect(result.screenshot).toEqual({
      blobRef: 'c'.repeat(64),
      mimeType: 'image/png',
      data: 'AQID',
      width: 100,
      height: 50,
    })
  })
})
