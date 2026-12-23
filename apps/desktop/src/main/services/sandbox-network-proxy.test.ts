import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import type * as WebUrlGuard from './web-url-guard.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSeatbeltProfile, sandboxExecution } from '@cairn/shell'
import {
  startSandboxNetworkProxy,
  type SandboxNetworkBlockedEvent,
  type SandboxNetworkProxy,
} from './sandbox-network-proxy.js'

vi.mock('./web-url-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof WebUrlGuard>()
  return {
    ...actual,
    isBlockedIp: (ip: string) => (ip === '127.0.0.1' ? false : actual.isBlockedIp(ip)),
  }
})

function httpViaProxy(
  proxyPort: number,
  targetUrl: string,
  auth?: string,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: proxyPort,
        method: 'GET',
        path: targetUrl,
        headers: auth ? { 'Proxy-Authorization': auth } : {},
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function connectViaProxy(proxyPort: number, target: string, auth?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, '127.0.0.1', () => {
      const authHeader = auth ? `Proxy-Authorization: ${auth}\r\n` : ''
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authHeader}\r\n`)
    })
    let data = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      data += chunk
      if (data.includes('\r\n\r\n')) {
        socket.destroy()
        resolve(data)
      }
    })
    socket.on('end', () => resolve(data))
    socket.on('error', reject)
  })
}

function rawConnect(proxyPort: number, target: string, auth: string): Promise<string> {
  return new Promise((resolve) => {
    let data = ''
    let settled = false
    const socket = net.connect(proxyPort, '127.0.0.1', () => {
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${auth}\r\n\r\n`,
      )
    })
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(data)
    }
    const timer = setTimeout(finish, 2_000)
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      data += chunk
    })
    socket.on('end', finish)
    socket.on('close', finish)
    socket.on('error', finish)
  })
}

describe('sandbox-network-proxy & three-platform enforcement (ADR-0071, M15-07)', () => {
  const proxies: SandboxNetworkProxy[] = []
  afterEach(async () => {
    for (const p of proxies.splice(0)) await p.close()
  })

  it('enforces auth, port 80/443, allowlist, IP literal blocking, and DNS SSRF guard', async () => {
    const blocked: SandboxNetworkBlockedEvent[] = []
    const proxy = await startSandboxNetworkProxy({
      allowedDomains: () => ['registry.npmjs.org', 'ssrf.example.com', 'nodns.example.com'],
      onBlocked: (ev) => blocked.push(ev),
      resolveHost: async (host) => {
        if (host === 'ssrf.example.com') return ['169.254.169.254']
        if (host === 'nodns.example.com') throw new Error('ENOTFOUND')
        return ['93.184.216.34']
      },
    })
    proxies.push(proxy)

    const validAuth = `Basic ${Buffer.from(`cairn:${proxy.token}`).toString('base64')}`
    const env = proxy.env()
    expect(env['HTTP_PROXY']).toBe(`http://cairn:${proxy.token}@127.0.0.1:${proxy.port}`)
    expect(env['HTTPS_PROXY']).toBe(env['HTTP_PROXY'])

    // 1. Missing auth -> 407
    const noAuthHttp = await httpViaProxy(proxy.port, 'http://registry.npmjs.org/')
    expect(noAuthHttp.statusCode).toBe(407)
    const noAuthConnect = await connectViaProxy(proxy.port, 'registry.npmjs.org:443')
    expect(noAuthConnect).toContain('407')

    // 2. Non-allowlisted domain -> 403 + blocked audit
    const deniedDomain = await httpViaProxy(proxy.port, 'http://evil.example.com/', validAuth)
    expect(deniedDomain.statusCode).toBe(403)
    expect(deniedDomain.body).toContain('domain_not_allowed')

    // 3. Disallowed port -> 403
    const deniedPort = await connectViaProxy(proxy.port, 'registry.npmjs.org:8443', validAuth)
    expect(deniedPort).toContain('403')
    expect(deniedPort).toContain('port_not_allowed')

    // 4. IP literal -> 403
    const deniedIp = await connectViaProxy(proxy.port, '127.0.0.1:443', validAuth)
    expect(deniedIp).toContain('403')
    expect(deniedIp).toContain('ip_literal_blocked')

    // 5. DNS resolving to metadata IP 169.254.169.254 -> 403 (SSRF protection)
    const deniedSsrf = await connectViaProxy(proxy.port, 'ssrf.example.com:443', validAuth)
    expect(deniedSsrf).toContain('403')
    expect(deniedSsrf).toContain('private_ip_blocked')

    // 6. DNS failure -> 403 fail-closed
    const deniedDns = await httpViaProxy(proxy.port, 'http://nodns.example.com/', validAuth)
    expect(deniedDns.statusCode).toBe(403)
    expect(deniedDns.body).toContain('dns_failed')

    // 7. Non-Basic auth -> 407
    const wrongScheme = await httpViaProxy(proxy.port, 'http://registry.npmjs.org/', 'Bearer abc')
    expect(wrongScheme.statusCode).toBe(407)

    // 8. Malformed HTTP URL -> 400
    const badUrl = await httpViaProxy(proxy.port, 'not-a-valid-url', validAuth)
    expect(badUrl.statusCode).toBe(400)

    // 9. Malformed CONNECT targets -> 400
    const badConnectNoColon = await connectViaProxy(proxy.port, 'registry.npmjs.org', validAuth)
    expect(badConnectNoColon).toContain('400')
    const badConnectPort = await connectViaProxy(proxy.port, 'registry.npmjs.org:99999', validAuth)
    expect(badConnectPort).toContain('400')

    // 10. IPv6 literal in CONNECT -> 403 ip_literal_blocked
    const deniedIpv6 = await connectViaProxy(proxy.port, '[::1]:443', validAuth)
    expect(deniedIpv6).toContain('403')
    expect(deniedIpv6).toContain('ip_literal_blocked')

    expect(blocked.map((b) => b.reason)).toEqual([
      'domain_not_allowed',
      'port_not_allowed',
      'ip_literal_blocked',
      'private_ip_blocked',
      'dns_failed',
      'ip_literal_blocked',
    ])
  })

  it('forwards allowed HTTP/HTTPS and CONNECT requests and handles empty DNS and upstream errors', async () => {
    const proxy = await startSandboxNetworkProxy({
      allowedDomains: () => ['registry.npmjs.org', 'empty.example.com'],
      resolveHost: async (host) => {
        if (host === 'empty.example.com') return []
        return ['93.184.216.34']
      },
    })
    proxies.push(proxy)
    const validAuth = `Basic ${Buffer.from(`cairn:${proxy.token}`).toString('base64')}`

    // Empty DNS result -> 403 private_ip_blocked (without onBlocked handler)
    const emptyDns = await httpViaProxy(proxy.port, 'https://empty.example.com/pkg', validAuth)
    expect(emptyDns.statusCode).toBe(403)
    expect(emptyDns.body).toContain('private_ip_blocked')

    // Allowed HTTP forwarding (mocked upstream response)
    const origRequest = http.request
    const reqSpy = vi
      .spyOn(http, 'request')
      .mockImplementationOnce((_opts: unknown, cb?: unknown) => {
        const fakeUpstream = new PassThrough() as unknown as http.ClientRequest
        const fakeResStream = new PassThrough()
        const fakeRes = fakeResStream as unknown as http.IncomingMessage
        fakeRes.statusCode = 200
        fakeRes.headers = { 'content-type': 'text/plain' }
        queueMicrotask(() => {
          ;(cb as (res: http.IncomingMessage) => void)(fakeRes)
          fakeResStream.end('proxied-ok')
        })
        return fakeUpstream
      })
      .mockImplementationOnce(() => {
        const fakeUpstream = new PassThrough() as unknown as http.ClientRequest
        queueMicrotask(() => {
          fakeUpstream.emit('error', new Error('ECONNREFUSED'))
        })
        return fakeUpstream
      })

    try {
      // Use real http.request to talk to proxy, mocked http.request is called inside proxy
      const okRes = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const req = origRequest(
          {
            host: '127.0.0.1',
            port: proxy.port,
            method: 'GET',
            path: 'http://registry.npmjs.org/cairn?v=1',
            headers: { 'Proxy-Authorization': validAuth },
          },
          (res) => {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', (c) => (body += c))
            res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }))
          },
        )
        req.on('error', reject)
        req.end()
      })
      expect(okRes).toEqual({ statusCode: 200, body: 'proxied-ok' })

      const errRes = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const req = origRequest(
          {
            host: '127.0.0.1',
            port: proxy.port,
            method: 'GET',
            path: 'http://registry.npmjs.org/fail',
            headers: { 'Proxy-Authorization': validAuth },
          },
          (res) => {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', (c) => (body += c))
            res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }))
          },
        )
        req.on('error', reject)
        req.end()
      })
      expect(errRes.statusCode).toBe(502)
      expect(errRes.body).toBe('Bad Gateway')
    } finally {
      reqSpy.mockRestore()
    }

    // Allowed CONNECT forwarding (mocked upstream socket) + error handling
    const origConnect = net.connect
    const netSpy = vi
      .spyOn(net, 'connect')
      .mockImplementationOnce((_port: unknown, _host?: unknown, cb?: unknown) => {
        const fakeSocket = new PassThrough() as unknown as net.Socket
        fakeSocket.destroy = vi.fn(() => fakeSocket)
        queueMicrotask(() => {
          ;(cb as () => void)()
          fakeSocket.end('tunnel-reply')
        })
        return fakeSocket
      })
      .mockImplementationOnce(() => {
        const fakeSocket = new EventEmitter() as unknown as net.Socket
        fakeSocket.destroy = vi.fn(() => fakeSocket)
        queueMicrotask(() => {
          fakeSocket.emit('error', new Error('ECONNRESET'))
        })
        return fakeSocket
      })

    try {
      const tunnelRes = await new Promise<string>((resolve, reject) => {
        const s = origConnect(proxy.port, '127.0.0.1', () => {
          s.write(
            `CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Authorization: ${validAuth}\r\n\r\nHELLO`,
          )
        })
        let data = ''
        s.setEncoding('utf8')
        s.on('data', (chunk) => {
          data += chunk
          if (data.includes('tunnel-reply')) {
            s.destroy()
            resolve(data)
          }
        })
        s.on('error', reject)
      })
      expect(tunnelRes).toContain('200 Connection Established')
      expect(tunnelRes).toContain('tunnel-reply')

      const closedOnErr = await new Promise<boolean>((resolve) => {
        const s = origConnect(proxy.port, '127.0.0.1', () => {
          s.write(
            `CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Authorization: ${validAuth}\r\n\r\n`,
          )
        })
        s.on('close', () => resolve(true))
        s.on('error', () => resolve(true))
      })
      expect(closedOnErr).toBe(true)
    } finally {
      netSpy.mockRestore()
    }
  })

  it('rejects malformed targets and URLs, handles empty DNS, and fails closed on upstream errors', async () => {
    const proxy = await startSandboxNetworkProxy({
      allowedDomains: () => ['local.example.com', 'empty.example.com'],
      resolveHost: async (host) => (host === 'empty.example.com' ? [] : ['127.0.0.1']),
    })
    proxies.push(proxy)
    const auth = `Basic ${Buffer.from(`cairn:${proxy.token}`).toString('base64')}`

    for (const target of [
      'example.com',
      '[]:443',
      'example.com:not-a-port',
      'example.com:0',
      'example.com:70000',
    ]) {
      expect(await rawConnect(proxy.port, target, auth), target).toContain('400')
    }

    const badUrl = await httpViaProxy(proxy.port, '/not-a-url', auth)
    expect(badUrl.statusCode).toBe(400)

    const explicitPort = await httpViaProxy(proxy.port, 'http://local.example.com:8080/', auth)
    expect(explicitPort.statusCode).toBe(403)
    expect(explicitPort.body).toContain('port_not_allowed')

    const emptyDns = await httpViaProxy(proxy.port, 'http://empty.example.com/', auth)
    expect(emptyDns.statusCode).toBe(403)
    expect(emptyDns.body).toContain('private_ip_blocked')

    // Allowed local IP: exercise the upstream request paths (no listener -> error handlers)
    const upstreamHttp = await httpViaProxy(proxy.port, 'http://local.example.com/', auth)
    expect(upstreamHttp.statusCode).not.toBe(403)
    expect(upstreamHttp.statusCode).not.toBe(400)

    const upstreamConnect = await rawConnect(proxy.port, 'local.example.com:443', auth)
    expect(upstreamConnect).not.toContain('403')
    expect(upstreamConnect).not.toContain('407')

    // https absolute-form uses the default 443 port
    const upstreamHttps = await httpViaProxy(proxy.port, 'https://local.example.com/', auth)
    expect(upstreamHttps.statusCode).not.toBe(403)

    // Default resolveHost selection path (no DNS lookup because the domain is blocked first)
    const defaultProxy = await startSandboxNetworkProxy({ allowedDomains: () => [] })
    proxies.push(defaultProxy)
    const defaultAuth = `Basic ${Buffer.from(`cairn:${defaultProxy.token}`).toString('base64')}`
    const denied = await httpViaProxy(defaultProxy.port, 'http://blocked.example/', defaultAuth)
    expect(denied.statusCode).toBe(403)
    expect(denied.body).toContain('domain_not_allowed')
  })

  it('returns 407 when proxy authorization is missing or malformed', async () => {
    const proxy = await startSandboxNetworkProxy({ allowedDomains: () => ['example.com'] })
    proxies.push(proxy)
    expect((await httpViaProxy(proxy.port, 'http://example.com/')).statusCode).toBe(407)
    expect((await httpViaProxy(proxy.port, 'http://example.com/', 'Basic %%%%')).statusCode).toBe(
      407,
    )
  })

  it('blocks IP-literal proxy targets and DNS failures', async () => {
    const blocked: SandboxNetworkBlockedEvent[] = []
    const proxy = await startSandboxNetworkProxy({
      allowedDomains: () => ['example.com', 'dns-fail.test'],
      onBlocked: (event) => blocked.push(event),
      resolveHost: async (host) => {
        if (host === 'dns-fail.test') throw new Error('ENOTFOUND')
        return ['93.184.216.34']
      },
    })
    proxies.push(proxy)
    const auth = `Basic ${Buffer.from(`cairn:${proxy.token}`).toString('base64')}`
    const ipLiteral = await httpViaProxy(proxy.port, 'http://93.184.216.34/', auth)
    expect(ipLiteral.statusCode).toBe(403)
    expect(ipLiteral.body).toContain('ip_literal_blocked')
    const dnsFail = await httpViaProxy(proxy.port, 'http://dns-fail.test/', auth)
    expect(dnsFail.statusCode).toBe(403)
    expect(dnsFail.body).toContain('dns_failed')
    expect(blocked.map((e) => e.reason)).toEqual(
      expect.arrayContaining(['ip_literal_blocked', 'dns_failed']),
    )
  })

  it('generates Seatbelt loopback proxy rule and reports honest networkEnforcement across platforms', () => {
    const sbpl = buildSeatbeltProfile({
      policy: { profile: 'workspace-write', network: 'allowlist', proxyPort: 45123 },
      tempDir: '/tmp/cairn-t',
      workspaceDir: '/tmp/cairn-w',
    })
    expect(sbpl).toContain('(allow network-outbound (remote ip "localhost:45123"))')
    expect(sbpl).not.toContain('(allow network*)')

    const sbplNoPort = buildSeatbeltProfile({
      policy: { profile: 'read-only', network: 'allowlist' },
      tempDir: '/tmp/cairn-t',
    })
    expect(sbplNoPort).toContain('(deny network*)')

    // macOS Seatbelt -> os-proxy-enforced
    expect(
      sandboxExecution(
        { profile: 'workspace-write', network: 'allowlist', proxyPort: 45123 },
        { available: true, mechanism: 'seatbelt', networkIsolated: true },
      ),
    ).toMatchObject({ networkIsolated: true, networkEnforcement: 'os-proxy-enforced' })

    // Linux Landlock -> honest proxy-env-only
    expect(
      sandboxExecution(
        { profile: 'workspace-write', network: 'allowlist', proxyPort: 45123 },
        { available: true, mechanism: 'landlock', networkIsolated: true },
      ),
    ).toMatchObject({ networkIsolated: false, networkEnforcement: 'proxy-env-only' })

    // Windows restricted-token -> honest proxy-env-only
    expect(
      sandboxExecution(
        { profile: 'workspace-write', network: 'allowlist', proxyPort: 45123 },
        { available: true, mechanism: 'restricted-token', networkIsolated: false },
      ),
    ).toMatchObject({ networkIsolated: false, networkEnforcement: 'proxy-env-only' })
  })
})
