import http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { buildSeatbeltProfile, sandboxExecution } from '@cairn/shell'
import {
  startSandboxNetworkProxy,
  type SandboxNetworkBlockedEvent,
  type SandboxNetworkProxy,
} from './sandbox-network-proxy.js'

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

    expect(blocked.map((b) => b.reason)).toEqual([
      'domain_not_allowed',
      'port_not_allowed',
      'ip_literal_blocked',
      'private_ip_blocked',
      'dns_failed',
    ])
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
