/**
 * 网页工具的 URL 安全守卫（M13-01）：只允许公开的 http / https 地址，拦截内嵌凭据、
 * 回环 / 私网 / 链路本地 / 保留地址与 localhost，并在发起请求前解析一次 DNS。
 *
 * 这里不做网络请求；`web-service.ts` 在每一跳重定向时重新调用本模块，避免跳到内网。
 * 使用 Electron `net.fetch` 时无法拿到 socket 的 `remoteAddress`，因此仍存在极窄的
 * DNS rebinding 窗口；这是继承系统代理与企业证书的代价，已在 M13 计划中记录。
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export const WebUrlErrorCode = {
  Invalid: 'web.invalid_url',
  Blocked: 'web.blocked_url',
} as const

export type WebUrlErrorCodeValue = (typeof WebUrlErrorCode)[keyof typeof WebUrlErrorCode]

export class WebUrlError extends Error {
  readonly code: WebUrlErrorCodeValue

  constructor(code: WebUrlErrorCodeValue, message: string) {
    super(message)
    this.name = 'WebUrlError'
    this.code = code
  }
}

export interface WebUrlGuardOptions {
  /** 测试注入；默认使用 `node:dns/promises` 的 `lookup`。 */
  readonly resolve?: (hostname: string) => Promise<readonly string[]>
}

const DEFAULT_RESOLVE = async (hostname: string): Promise<readonly string[]> => {
  const addresses = await lookup(hostname, { all: true, verbatim: true })
  return addresses.map((entry) => entry.address)
}

/** 去掉 IPv6 方括号、尾点与大小写差异，便于比较。 */
const normalizeHost = (hostname: string): string =>
  hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()

export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHost(hostname)
  return host === 'localhost' || host.endsWith('.localhost') || host === ''
}

const ipv4Parts = (address: string): readonly number[] | undefined => {
  const parts = address.split('.')
  if (parts.length !== 4) return undefined
  const values: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined
    const value = Number(part)
    if (value > 255) return undefined
    values.push(value)
  }
  return values
}

const inIpv4Range = (value: number, base: number, prefix: number): boolean => {
  const mask = (0xffffffff << (32 - prefix)) >>> 0
  return (value & mask) === (base & mask)
}

const ipv4Number = (parts: readonly number[]): number =>
  (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0

/** 拦截私网、回环、链路本地、CGNAT、组播与保留网段。 */
export function isBlockedIpv4(address: string): boolean {
  const parts = ipv4Parts(address)
  if (!parts) return false
  const value = ipv4Number(parts)
  const ranges: readonly (readonly [number, number])[] = [
    [0x00000000, 8], // 0.0.0.0/8
    [0x0a000000, 8], // 10.0.0.0/8
    [0x64400000, 10], // 100.64.0.0/10 CGNAT
    [0x7f000000, 8], // 127.0.0.0/8
    [0xa9fe0000, 16], // 169.254.0.0/16 link-local
    [0xac100000, 12], // 172.16.0.0/12
    [0xc0a80000, 16], // 192.168.0.0/16
    [0xc0000000, 24], // 192.0.0.0/24 IETF
    [0xc0000200, 24], // 192.0.2.0/24 TEST-NET-1
    [0xc6120000, 15], // 198.18.0.0/15 benchmark
    [0xc6336400, 24], // 198.51.100.0/24 TEST-NET-2
    [0xcb007100, 24], // 203.0.113.0/24 TEST-NET-3
    [0xe0000000, 4], // 224.0.0.0/4 multicast
    [0xf0000000, 4], // 240.0.0.0/4 reserved
  ]
  return ranges.some(([base, prefix]) => inIpv4Range(value, base, prefix)) || value === 0xffffffff
}

/** 把 IPv6 解析成 8 个 16 位分组；支持 `::` 与结尾的 IPv4 写法。 */
const ipv6Groups = (address: string): readonly number[] | undefined => {
  const raw = address.split('%')[0]!
  if (raw === '') return undefined
  const halves = raw.split('::')
  if (halves.length > 2) return undefined
  const parseSide = (side: string): number[] | undefined => {
    if (side === '') return []
    const parts = side.split(':')
    const groups: number[] = []
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!
      if (part === '') return undefined
      if (part.includes('.')) {
        if (index !== parts.length - 1) return undefined
        const v4 = ipv4Parts(part)
        if (!v4) return undefined
        groups.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!)
        continue
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return undefined
      groups.push(Number.parseInt(part, 16))
    }
    return groups
  }
  const left = parseSide(halves[0]!)
  const right = halves.length === 2 ? parseSide(halves[1]!) : []
  if (!left || !right) return undefined
  if (halves.length === 1) return left.length === 8 ? left : undefined
  const zeros = 8 - left.length - right.length
  if (zeros < 1) return undefined
  return [...left, ...Array.from({ length: zeros }, () => 0), ...right]
}

export function isBlockedIpv6(address: string): boolean {
  const groups = ipv6Groups(address)
  if (!groups) return false
  const first = groups[0]!
  const second = groups[1]!
  // :: 与 ::1
  if (groups.every((group) => group === 0)) return true
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true
  // IPv4 映射 / 兼容地址：检查内嵌的 IPv4。
  const mapped =
    groups.slice(0, 5).every((group) => group === 0) &&
    (groups[5] === 0xffff || (groups[5] === 0 && groups[6] !== 0))
  if (mapped) {
    const embedded = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`
    return isBlockedIpv4(embedded)
  }
  // fc00::/7 唯一本地地址
  if ((first & 0xfe00) === 0xfc00) return true
  // fe80::/10 链路本地
  if ((first & 0xffc0) === 0xfe80) return true
  // ff00::/8 组播
  if ((first & 0xff00) === 0xff00) return true
  // 2001:db8::/32 文档地址
  if (first === 0x2001 && second === 0x0db8) return true
  return false
}

export function isBlockedIp(address: string): boolean {
  const normalized = normalizeHost(address)
  const version = isIP(normalized)
  if (version === 4) return isBlockedIpv4(normalized)
  if (version === 6) return isBlockedIpv6(normalized)
  return false
}

/** 只接受绝对 http / https URL，拒绝内嵌用户名 / 密码与明显的内网主机名。 */
export function parseWebUrl(raw: string): URL {
  const value = raw.trim()
  if (value === '' || value.length > 4096) {
    throw new WebUrlError(WebUrlErrorCode.Invalid, 'URL is empty or too long.')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new WebUrlError(WebUrlErrorCode.Invalid, 'URL must be absolute.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebUrlError(WebUrlErrorCode.Invalid, 'Only http and https URLs are allowed.')
  }
  if (url.username !== '' || url.password !== '') {
    throw new WebUrlError(
      WebUrlErrorCode.Blocked,
      'URLs with embedded credentials are not allowed.',
    )
  }
  if (isBlockedHostname(url.hostname)) {
    throw new WebUrlError(WebUrlErrorCode.Blocked, 'Localhost URLs are not allowed.')
  }
  return url
}

/** 解析并检查主机；字面量 IP 直接判定，域名解析出的所有地址都必须公开。 */
export async function assertPublicWebUrl(
  raw: string,
  options: WebUrlGuardOptions = {},
): Promise<URL> {
  const url = parseWebUrl(raw)
  const host = normalizeHost(url.hostname)
  if (isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      throw new WebUrlError(
        WebUrlErrorCode.Blocked,
        'Private or reserved IP addresses are not allowed.',
      )
    }
    return url
  }
  const resolve = options.resolve ?? DEFAULT_RESOLVE
  let addresses: readonly string[]
  try {
    addresses = await resolve(host)
  } catch {
    throw new WebUrlError(WebUrlErrorCode.Invalid, 'Could not resolve the URL hostname.')
  }
  if (addresses.length === 0) {
    throw new WebUrlError(WebUrlErrorCode.Invalid, 'Could not resolve the URL hostname.')
  }
  if (addresses.some((address) => isBlockedIp(address))) {
    throw new WebUrlError(
      WebUrlErrorCode.Blocked,
      'The URL resolves to a private or reserved address.',
    )
  }
  return url
}
