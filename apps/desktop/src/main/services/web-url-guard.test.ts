import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lookup } from 'node:dns/promises'
import {
  WebUrlErrorCode,
  assertPublicWebUrl,
  isBlockedHostname,
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
  parseWebUrl,
} from './web-url-guard.js'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))

const mockedLookup = vi.mocked(lookup)
beforeEach(() => {
  mockedLookup.mockReset()
})

const resolvesTo =
  (...addresses: string[]) =>
  async () =>
    addresses

describe('web-url-guard（M13-01 SSRF 防护）', () => {
  it('accepts absolute http / https URLs', () => {
    expect(parseWebUrl(' https://example.com/docs?q=1 ').toString()).toBe(
      'https://example.com/docs?q=1',
    )
    expect(parseWebUrl('http://example.com').protocol).toBe('http:')
  })

  it('rejects non-http(s), relative, credentialed and empty URLs', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['', WebUrlErrorCode.Invalid],
      ['   ', WebUrlErrorCode.Invalid],
      ['/relative/path', WebUrlErrorCode.Invalid],
      ['file:///etc/passwd', WebUrlErrorCode.Invalid],
      ['ftp://example.com/x', WebUrlErrorCode.Invalid],
      ['javascript:alert(1)', WebUrlErrorCode.Invalid],
      ['data:text/plain,hello', WebUrlErrorCode.Invalid],
      ['https://user:pass@example.com/', WebUrlErrorCode.Blocked],
    ]
    for (const [raw, code] of cases) {
      expect(() => parseWebUrl(raw), raw).toThrowError(expect.objectContaining({ code }))
    }
  })

  it('rejects localhost hostnames', () => {
    for (const host of ['localhost', 'LOCALHOST.', 'api.localhost', 'a.b.localhost']) {
      expect(isBlockedHostname(host)).toBe(true)
    }
    expect(isBlockedHostname('localhost.example.com')).toBe(false)
  })

  it('blocks private, loopback, link-local and reserved IPv4 addresses', () => {
    for (const address of [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '192.0.2.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      expect(isBlockedIp(address), address).toBe(true)
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1']) {
      expect(isBlockedIp(address), address).toBe(false)
    }
  })

  it('blocks loopback, unique-local, link-local, multicast and mapped IPv6', () => {
    for (const address of [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fe80::1%en0',
      'ff02::1',
      '2001:db8::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      '::127.0.0.1',
    ]) {
      expect(isBlockedIp(address), address).toBe(true)
    }
    for (const address of ['2001:4860:4860::8888', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isBlockedIp(address), address).toBe(false)
    }
  })

  it('rejects IP literals that point at private ranges before any fetch', async () => {
    await expect(assertPublicWebUrl('http://127.0.0.1:3000/')).rejects.toMatchObject({
      code: WebUrlErrorCode.Blocked,
    })
    await expect(assertPublicWebUrl('http://[::1]/')).rejects.toMatchObject({
      code: WebUrlErrorCode.Blocked,
    })
    await expect(
      assertPublicWebUrl('https://public.example/', { resolve: resolvesTo('10.0.0.5') }),
    ).rejects.toMatchObject({ code: WebUrlErrorCode.Blocked })
  })

  it('accepts domains that resolve only to public addresses', async () => {
    await expect(
      assertPublicWebUrl('https://public.example/', {
        resolve: resolvesTo('93.184.216.34', '2606:4700:4700::1111'),
      }),
    ).resolves.toBeInstanceOf(URL)
  })

  it('rejects empty, overly long and localhost URLs', () => {
    expect(() => parseWebUrl('')).toThrowError(
      expect.objectContaining({ code: WebUrlErrorCode.Invalid }),
    )
    expect(() => parseWebUrl(`https://example.com/${'a'.repeat(5000)}`)).toThrowError(
      expect.objectContaining({ code: WebUrlErrorCode.Invalid }),
    )
    expect(() => parseWebUrl('http://localhost:3000/a')).toThrowError(
      expect.objectContaining({ code: WebUrlErrorCode.Blocked }),
    )
  })

  it('validates malformed IPv4 and IPv6 syntax without throwing', () => {
    for (const bad of ['1.2.3', '1.2.3.256', '1.2.3.a', 'a.b.c.d', '256.1.1.1']) {
      expect(isBlockedIpv4(bad), bad).toBe(false)
    }
    expect(isBlockedIp('not-an-ip')).toBe(false)
    for (const bad of [
      '',
      '1::2::3',
      ':::1',
      'gggg::1',
      '1:2:3',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7::8',
      '1:2:3:4:5:6:1.2.3.4:7',
      '1:2:3:4:5:6:999.1.1.1',
    ]) {
      expect(isBlockedIpv6(bad), bad).toBe(false)
    }
    expect(isBlockedIpv6('1:2:3:4:5:6:1.2.3.4')).toBe(false)
    expect(isBlockedIpv6('1:2:3:4:5:6:7:8')).toBe(false)
    expect(isBlockedIpv6('::ffff:8.8.8.8')).toBe(false)
    expect(isBlockedIpv6('::ffff:127.0.0.1')).toBe(true)
  })

  it('accepts a public IP literal without DNS resolution', async () => {
    await expect(assertPublicWebUrl('https://8.8.8.8/')).resolves.toBeInstanceOf(URL)
  })

  it('uses the default DNS resolver for domains', async () => {
    mockedLookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
    await expect(assertPublicWebUrl('https://public.example/')).resolves.toBeInstanceOf(URL)
    mockedLookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never)
    await expect(assertPublicWebUrl('https://local.example/')).rejects.toMatchObject({
      code: WebUrlErrorCode.Blocked,
    })
    mockedLookup.mockRejectedValueOnce(new Error('ENOTFOUND'))
    await expect(assertPublicWebUrl('https://missing.example/')).rejects.toMatchObject({
      code: WebUrlErrorCode.Invalid,
    })
  })

  it('rejects unresolvable domains', async () => {
    await expect(
      assertPublicWebUrl('https://missing.example/', { resolve: resolvesTo() }),
    ).rejects.toMatchObject({ code: WebUrlErrorCode.Invalid })
    await expect(
      assertPublicWebUrl('https://broken.example/', {
        resolve: async () => {
          throw new Error('ENOTFOUND')
        },
      }),
    ).rejects.toMatchObject({ code: WebUrlErrorCode.Invalid })
  })
})
