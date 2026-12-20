import { describe, expect, it } from 'vitest'
import { BrowserPreviewResult, isAllowedPreviewUrl } from './browser-preview.js'

describe('isAllowedPreviewUrl（M13-07）', () => {
  it('allows only loopback HTTP URLs', () => {
    for (const url of [
      'http://127.0.0.1',
      'http://127.0.0.1/',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:65535/app?x=1#hash',
      'http://localhost',
      'http://localhost:8080/path',
      '  http://localhost:5173/  ',
      'HTTP://LOCALHOST:3000/',
    ]) {
      expect(isAllowedPreviewUrl(url), url).toBe(true)
    }
  })

  it('rejects non-loopback, non-http, credentials, bad ports and whitespace', () => {
    for (const url of [
      '',
      '   ',
      'https://localhost:3000',
      'http://example.com',
      'http://169.254.169.254/latest/meta-data',
      'http://192.168.1.1:3000',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://user:pass@localhost:3000',
      'http://localhost.evil.com:3000',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://localhost:abc',
      'http://localhost:3000/a b',
    ]) {
      expect(isAllowedPreviewUrl(url), url).toBe(false)
    }
  })

  it('validates preview result payloads', () => {
    const parsed = BrowserPreviewResult.parse({
      url: 'http://localhost:3000',
      title: 'Demo',
      domText: 'Hello',
      consoleEntries: [{ level: 'error', message: 'boom', line: 12, source: 'page' }],
      failures: [],
      screenshot: {
        blobRef: 'a'.repeat(64),
        mimeType: 'image/png',
        data: 'AAAA',
        width: 1280,
        height: 720,
      },
    })
    expect(parsed.consoleEntries[0]!.level).toBe('error')
    expect(
      BrowserPreviewResult.safeParse({
        ...parsed,
        consoleEntries: [{ level: 'info', message: 'x' }],
      }).success,
    ).toBe(false)
  })
})
