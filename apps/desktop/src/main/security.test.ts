import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  buildContentSecurityPolicy,
  hardenPreviewWebContents,
  hardenWebContents,
  isAppUrl,
  isExternalUrl,
  isPermissionAllowed,
  restrictPermissions,
  secureWebPreferences,
  type SessionLike,
  type WebContentsLike,
} from './security.js'

describe('secureWebPreferences', () => {
  it('isolates the renderer from Node', () => {
    expect(secureWebPreferences('/app/preload/index.cjs')).toEqual({
      preload: '/app/preload/index.cjs',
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
    })
  })
})

describe('buildContentSecurityPolicy', () => {
  const directives = (csp: string) =>
    Object.fromEntries(
      csp.split('; ').map((d) => {
        const [name, ...values] = d.split(' ')
        return [name, values]
      }),
    )

  it('allows only bundled scripts in production', () => {
    const csp = directives(buildContentSecurityPolicy({ dev: false }))
    expect(csp['default-src']).toEqual(["'self'"])
    expect(csp['script-src']).toEqual(["'self'"])
    expect(csp['connect-src']).toEqual(["'self'"])
    expect(csp['object-src']).toEqual(["'none'"])
    expect(csp['frame-src']).toEqual(['cairn-sandbox:'])
    expect(csp['base-uri']).toEqual(["'none'"])
    expect(csp['form-action']).toEqual(["'none'"])
    expect(JSON.stringify(csp)).not.toContain('unsafe-eval')
  })

  it('relaxes scripts and connections for the dev server only', () => {
    const csp = directives(buildContentSecurityPolicy({ dev: true }))
    expect(csp['script-src']).toEqual(["'self'", "'unsafe-inline'"])
    expect(csp['connect-src']).toEqual(["'self'", 'ws://localhost:*', 'http://localhost:*'])
    expect(JSON.stringify(csp)).not.toContain('unsafe-eval')
  })
})

const policy = { rendererUrl: 'file:///C:/app/out/renderer/index.html' }
const devPolicy = { ...policy, devServerUrl: 'http://localhost:5173/' }

describe('isAppUrl', () => {
  it('accepts the renderer page with any query or hash', () => {
    expect(isAppUrl('file:///C:/app/out/renderer/index.html', policy)).toBe(true)
    expect(isAppUrl('file:///C:/app/out/renderer/index.html?x=1#/sessions', policy)).toBe(true)
    expect(
      isAppUrl('file:///C:/app/data/fallback.html', {
        ...policy,
        fallbackUrl: 'file:///C:/app/data/fallback.html',
      }),
    ).toBe(true)
  })

  it('compares file URLs case-insensitively on Windows', () => {
    const rendererUrl = 'file:///C:/App/out/renderer/index.html'
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      expect(isAppUrl('file:///c:/app/out/renderer/index.html', { rendererUrl })).toBe(true)
    } finally {
      platform.mockRestore()
    }
  })

  it('rejects other files, remote pages and malformed URLs', () => {
    expect(isAppUrl('file:///C:/Windows/System32/drivers/etc/hosts', policy)).toBe(false)
    expect(isAppUrl('https://example.com/', policy)).toBe(false)
    expect(isAppUrl('http://localhost:5173/', policy)).toBe(false)
    expect(isAppUrl('not a url', policy)).toBe(false)
    expect(isAppUrl('file:///x', { rendererUrl: 'nope' })).toBe(false)
  })

  it('accepts the dev server origin in development', () => {
    expect(isAppUrl('http://localhost:5173/index.html', devPolicy)).toBe(true)
    expect(isAppUrl('http://localhost:5174/', devPolicy)).toBe(false)
    expect(isAppUrl('https://evil.example/', devPolicy)).toBe(false)
    expect(isAppUrl('http://localhost:5173/', { ...policy, devServerUrl: '::bad' })).toBe(false)
  })

  it('rejects file URLs whose path cannot be decoded', () => {
    expect(isAppUrl('file:///C:/app%2Fout/renderer/index.html', policy)).toBe(false)
  })

  it('treats aliases of the renderer file as the same page', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cairn-security-'))
    try {
      const rendererDir = path.join(root, 'renderer-directory')
      mkdirSync(rendererDir)
      const rendererFile = path.join(rendererDir, 'index.html')
      writeFileSync(rendererFile, '<html></html>')
      const rendererUrl = pathToFileURL(rendererFile).href

      const alias = path.join(root, 'renderer-alias')
      if (process.platform === 'win32') {
        // Chromium 报告的页面可能用 8.3 短路径，主进程入口用长路径（或反过来）。
        const shortName = shortWindowsPath(rendererFile)
        expect(isAppUrl(pathToFileURL(shortName).href, { rendererUrl })).toBe(true)
        expect(isAppUrl(rendererUrl, { rendererUrl: pathToFileURL(shortName).href })).toBe(true)
      } else {
        symlinkSync(rendererDir, alias, 'dir')
        const aliasUrl = pathToFileURL(path.join(alias, 'index.html')).href
        expect(isAppUrl(aliasUrl, { rendererUrl })).toBe(true)
        expect(isAppUrl(rendererUrl, { rendererUrl: aliasUrl })).toBe(true)
      }

      const sibling = path.join(root, 'other.html')
      writeFileSync(sibling, '<html></html>')
      expect(isAppUrl(pathToFileURL(sibling).href, { rendererUrl })).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/** 用 `cmd` 的 `%~sI` 取 Windows 8.3 短路径；卷上没有短名时返回原路径。 */
function shortWindowsPath(file: string): string {
  const result = spawnSync(`for %I in ("${file}") do @echo %~sI`, {
    shell: true,
    encoding: 'utf8',
  })
  const short = result.stdout.trim()
  return short === '' ? file : short
}

describe('isExternalUrl', () => {
  it('allows http and https only', () => {
    expect(isExternalUrl('https://github.com/')).toBe(true)
    expect(isExternalUrl('http://example.com/')).toBe(true)
    expect(isExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isExternalUrl('ms-settings:privacy')).toBe(false)
    expect(isExternalUrl('nonsense')).toBe(false)
  })
})

function fakeContents() {
  const listeners = new Map<string, (event: never) => void>()
  let openHandler: ((details: { url: string }) => { action: 'deny' }) | undefined
  const contents = {
    on: (name: string, listener: (event: never) => void) => listeners.set(name, listener),
    setWindowOpenHandler: (handler: typeof openHandler) => {
      openHandler = handler
    },
  } as unknown as WebContentsLike
  const fire = (name: string, url = '') => {
    const event = { url, preventDefault: vi.fn() }
    listeners.get(name)?.(event as never)
    return event.preventDefault.mock.calls.length > 0
  }
  return { contents, fire, open: (url: string) => openHandler?.({ url }) }
}

describe('hardenPreviewWebContents（M13-07）', () => {
  it('allows loopback HTTP navigation and blocks everything else', () => {
    const { contents, fire } = fakeContents()
    const onBlocked = vi.fn()
    hardenPreviewWebContents(contents, { onBlocked })

    expect(fire('will-navigate', 'http://127.0.0.1:3000/page')).toBe(false)
    expect(fire('will-redirect', 'http://localhost:5173/')).toBe(false)
    expect(fire('will-redirect', 'http://localhost/')).toBe(false)
    expect(fire('will-navigate', '  http://localhost:3000/trimmed  ')).toBe(false)
    expect(fire('will-navigate', 'http://169.254.169.254/latest')).toBe(true)
    expect(fire('will-redirect', 'https://example.com')).toBe(true)
    expect(fire('will-navigate', 'file:///etc/passwd')).toBe(true)
    expect(fire('will-navigate', 'http://localhost:70000/')).toBe(true)
    expect(fire('will-navigate', 'http://localhost:3000/a b')).toBe(true)
    expect(fire('will-navigate', '   ')).toBe(true)
    expect(fire('will-attach-webview')).toBe(true)
    expect(onBlocked.mock.calls).toEqual([
      ['navigate', 'http://169.254.169.254/latest'],
      ['redirect', 'https://example.com'],
      ['navigate', 'file:///etc/passwd'],
      ['navigate', 'http://localhost:70000/'],
      ['navigate', 'http://localhost:3000/a b'],
      ['navigate', '   '],
      ['webview', ''],
    ])
  })

  it('denies all popup windows for preview contents', () => {
    const { contents, open } = fakeContents()
    const onBlocked = vi.fn()
    hardenPreviewWebContents(contents, { onBlocked })
    expect(open('http://localhost:3000/child')).toEqual({ action: 'deny' })
    expect(onBlocked).toHaveBeenCalledWith('window', 'http://localhost:3000/child')
  })
})

describe('hardenWebContents', () => {
  it('blocks navigation and redirects away from the app', () => {
    const { contents, fire } = fakeContents()
    const onBlocked = vi.fn()
    hardenWebContents(contents, { policy, openExternal: vi.fn(), onBlocked })

    expect(fire('will-navigate', 'file:///C:/app/out/renderer/index.html#/x')).toBe(false)
    expect(fire('will-navigate', 'https://evil.example/')).toBe(true)
    expect(fire('will-redirect', 'file:///C:/secret.txt')).toBe(true)
    expect(fire('will-attach-webview')).toBe(true)
    expect(onBlocked.mock.calls).toEqual([
      ['navigate', 'https://evil.example/'],
      ['redirect', 'file:///C:/secret.txt'],
      ['webview', ''],
    ])
  })

  it('denies new windows and opens web links in the system browser', () => {
    const { contents, open } = fakeContents()
    const openExternal = vi.fn()
    const onBlocked = vi.fn()
    hardenWebContents(contents, { policy, openExternal, onBlocked })

    expect(open('https://github.com/960602906')).toEqual({ action: 'deny' })
    expect(open('file:///C:/Windows/notepad.exe')).toEqual({ action: 'deny' })
    expect(openExternal.mock.calls).toEqual([['https://github.com/960602906']])
    expect(onBlocked).toHaveBeenCalledWith('window', 'file:///C:/Windows/notepad.exe')
  })

  it('works without a blocked-callback', () => {
    const { contents, fire, open } = fakeContents()
    hardenWebContents(contents, { policy, openExternal: vi.fn() })
    expect(fire('will-navigate', 'https://evil.example/')).toBe(true)
    expect(fire('will-attach-webview')).toBe(true)
    expect(open('about:blank')).toEqual({ action: 'deny' })
  })
})

describe('permissions', () => {
  it('denies everything except clipboard writes', () => {
    expect(isPermissionAllowed('clipboard-sanitized-write')).toBe(true)
    for (const p of ['media', 'geolocation', 'notifications', 'openExternal', 'clipboard-read']) {
      expect(isPermissionAllowed(p)).toBe(false)
    }

    let request: Parameters<SessionLike['setPermissionRequestHandler']>[0] | undefined
    let check: Parameters<SessionLike['setPermissionCheckHandler']>[0] | undefined
    restrictPermissions({
      setPermissionRequestHandler: (h) => (request = h),
      setPermissionCheckHandler: (h) => (check = h),
    })
    const callback = vi.fn()
    request?.(null, 'media', callback)
    request?.(null, 'clipboard-sanitized-write', callback)
    expect(callback.mock.calls).toEqual([[false], [true]])
    expect(check?.(null, 'geolocation')).toBe(false)
  })
})
