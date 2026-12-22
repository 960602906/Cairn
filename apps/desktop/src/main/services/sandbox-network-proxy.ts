/**
 * 主进程内置沙箱网络域名白名单本地 HTTP/CONNECT 代理（ADR-0071，M15-07）。
 *
 * - 仅监听 `127.0.0.1:0`（OS 分配临时端口）；
 * - 每次启动生成高熵随机 `Proxy-Authorization` 凭据（防止本机未授权进程蹭用）；
 * - 仅允许目标端口 80 / 443；
 * - 严格按 `isDomainAllowed` 校验目标主机名，拒绝 IP 字面量与未命中域名（返回 403 并触发 `onBlocked`）；
 * - 建连前先做 DNS 解析并校验全部解析 IP，拒绝私网/回环/链路本地/云元数据 IP（防 SSRF）。
 */
import { randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import net, { isIP } from 'node:net'
import { isDomainAllowed } from '@cairn/core'
import { isBlockedIp } from './web-url-guard.js'

const ALLOWED_PORTS = new Set([80, 443])

export interface SandboxNetworkBlockedEvent {
  readonly host: string
  readonly port: number
  readonly method: string
  readonly reason: string
}

export interface SandboxNetworkProxyOptions {
  readonly allowedDomains: () => readonly string[]
  readonly onBlocked?: (event: SandboxNetworkBlockedEvent) => void
  /** 测试可注入 DNS 解析，避免依赖真实外网。 */
  readonly resolveHost?: (host: string) => Promise<readonly string[]>
}

export interface SandboxNetworkProxy {
  readonly port: number
  readonly token: string
  /** 返回供子进程注入的代理环境变量（含随机认证令牌）。 */
  env(): Record<string, string>
  close(): Promise<void>
}

function parseProxyAuth(header: string | undefined): string | undefined {
  if (!header || !header.startsWith('Basic ')) return undefined
  try {
    return Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
  } catch {
    return undefined
  }
}

function parseConnectTarget(raw: string): { host: string; port: number } | undefined {
  const lastColon = raw.lastIndexOf(':')
  if (lastColon <= 0) return undefined
  const host = raw
    .slice(0, lastColon)
    .replace(/^\[|\]$/g, '')
    .trim()
  const port = Number(raw.slice(lastColon + 1))
  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  return { host, port }
}

async function defaultResolveHost(host: string): Promise<readonly string[]> {
  const records = await dnsLookup(host, { all: true })
  return records.map((r) => r.address)
}

export async function startSandboxNetworkProxy(
  options: SandboxNetworkProxyOptions,
): Promise<SandboxNetworkProxy> {
  const token = randomBytes(16).toString('hex')
  const expectedAuth = `cairn:${token}`
  const resolveHost = options.resolveHost ?? defaultResolveHost

  const checkDestination = async (
    host: string,
    port: number,
    method: string,
  ): Promise<{ ok: true; ip: string } | { ok: false; reason: string }> => {
    if (!ALLOWED_PORTS.has(port)) {
      const reason = 'port_not_allowed'
      options.onBlocked?.({ host, port, method, reason })
      return { ok: false, reason }
    }
    if (isIP(host) !== 0) {
      const reason = 'ip_literal_blocked'
      options.onBlocked?.({ host, port, method, reason })
      return { ok: false, reason }
    }
    if (!isDomainAllowed(host, options.allowedDomains())) {
      const reason = 'domain_not_allowed'
      options.onBlocked?.({ host, port, method, reason })
      return { ok: false, reason }
    }
    let addresses: readonly string[]
    try {
      addresses = await resolveHost(host)
    } catch {
      const reason = 'dns_failed'
      options.onBlocked?.({ host, port, method, reason })
      return { ok: false, reason }
    }
    if (addresses.length === 0 || addresses.some((ip) => isBlockedIp(ip))) {
      const reason = 'private_ip_blocked'
      options.onBlocked?.({ host, port, method, reason })
      return { ok: false, reason }
    }
    return { ok: true, ip: addresses[0]! }
  }

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const auth = parseProxyAuth(req.headers['proxy-authorization'])
    if (auth !== expectedAuth) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="cairn-sandbox"' })
      res.end('Proxy Authentication Required')
      return
    }
    let parsed: URL
    try {
      parsed = new URL(req.url ?? '')
    } catch {
      res.writeHead(400)
      res.end('Bad Request')
      return
    }
    const host = parsed.hostname
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    const method = req.method ?? 'GET'
    void checkDestination(host, port, method).then((verdict) => {
      if (!verdict.ok) {
        res.writeHead(403)
        res.end(`Blocked by sandbox allowlist: ${verdict.reason}`)
        return
      }
      const headers = { ...req.headers }
      delete headers['proxy-authorization']
      delete headers['proxy-connection']
      const upstream = http.request(
        {
          host: verdict.ip,
          port,
          method,
          path: `${parsed.pathname}${parsed.search}`,
          headers: { ...headers, host: parsed.host },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers)
          upRes.pipe(res)
        },
      )
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502)
        res.end('Bad Gateway')
      })
      req.pipe(upstream)
    })
  })

  server.on('connect', (req, clientSocket, head) => {
    const auth = parseProxyAuth(req.headers['proxy-authorization'])
    if (auth !== expectedAuth) {
      clientSocket.write(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="cairn-sandbox"\r\n\r\n',
      )
      clientSocket.destroy()
      return
    }
    const target = parseConnectTarget(req.url ?? '')
    if (!target) {
      clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
      clientSocket.destroy()
      return
    }
    void checkDestination(target.host, target.port, 'CONNECT').then((verdict) => {
      if (!verdict.ok) {
        clientSocket.write(`HTTP/1.1 403 Forbidden\r\n\r\nBlocked: ${verdict.reason}`)
        clientSocket.destroy()
        return
      }
      const upstream = net.connect(target.port, verdict.ip, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on('error', () => {
        clientSocket.destroy()
      })
      clientSocket.on('error', () => {
        upstream.destroy()
      })
    })
  })

  await new Promise<void>((resolveReady, rejectReady) => {
    server.once('error', rejectReady)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectReady)
      resolveReady()
    })
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    server.close()
    throw new Error('Failed to bind sandbox network proxy')
  }
  const port = addr.port

  return {
    port,
    token,
    env() {
      const url = `http://cairn:${token}@127.0.0.1:${port}`
      return {
        HTTP_PROXY: url,
        HTTPS_PROXY: url,
        http_proxy: url,
        https_proxy: url,
        NO_PROXY: 'localhost,127.0.0.1',
        no_proxy: 'localhost,127.0.0.1',
      }
    },
    close() {
      return new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
      })
    },
  }
}
