import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSqliteStorage } from '@cairn/storage'
import {
  createChannelService,
  sanitizeChannelPayload,
  type ChannelSendAdapter,
} from './channel-service.js'
import { deliverWebhook, signWebhookPayload } from './webhook-channel.js'

describe('channel-service & webhook-channel (ADR-0073, M16-02)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('redacts secrets and signs webhook payloads delivered to a real local HTTP receiver', async () => {
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        received.push({ headers: req.headers, body })
        res.writeHead(200)
        res.end('ok')
      })
    })
    await new Promise<void>((resolveReady) => server.listen(0, '127.0.0.1', resolveReady))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    const dbDir = mkdtempSync(join(tmpdir(), 'cairn-channels-'))
    dirs.push(dbDir)
    const storage = openSqliteStorage({ file: join(dbDir, 'cairn.db') })

    try {
      let safeMode = false
      const service = createChannelService({
        storage,
        credentials: {
          resolve: async (ref) =>
            ref === 'wh-secret' ? { apiKey: 'super-hmac-secret' } : undefined,
        },
        isSafeMode: () => safeMode,
        knownSecrets: () => ['sk-secret-token-999'],
        now: () => 1_700_000_000_000,
      })

      expect(() =>
        service.upsert({
          type: 'webhook',
          name: 'Bad',
          enabled: true,
          events: ['approval.requested'],
          endpointUrl: 'ftp://example.com',
        }),
      ).toThrow(/channels\.invalid_url/)

      const { channel } = service.upsert({
        type: 'webhook',
        name: 'Team Hook',
        enabled: true,
        events: ['approval.requested', 'schedule.finished'],
        projectIds: ['p1'],
        endpointUrl: `http://127.0.0.1:${port}/hook`,
        secretRef: 'wh-secret',
      })

      const logs = await service.notify({
        eventType: 'approval.requested',
        projectId: 'p1',
        summary: 'Approval needed with key sk-secret-token-999',
        toolName: 'run_command',
        ts: 1_700_000_000_000,
      })
      expect(logs).toHaveLength(1)
      expect(logs[0]?.ok).toBe(true)
      expect(received).toHaveLength(1)

      const req = received[0]!
      expect(req.body).not.toContain('sk-secret-token-999')
      expect(req.headers['x-cairn-timestamp']).toBe('1700000000')
      expect(req.headers['x-cairn-signature-256']).toBe(
        signWebhookPayload('super-hmac-secret', 1_700_000_000, req.body),
      )

      // Project filter skips non-matching project
      expect(
        await service.notify({
          eventType: 'approval.requested',
          projectId: 'p-other',
          summary: 'ignored',
          ts: 1_700_000_000_000,
        }),
      ).toEqual([])

      // Safe mode pauses outbound deliveries & test
      safeMode = true
      expect(
        await service.notify({
          eventType: 'approval.requested',
          projectId: 'p1',
          summary: 'paused',
          ts: 1_700_000_000_000,
        }),
      ).toEqual([])
      await expect(service.test(channel.channelId)).rejects.toThrow(/channels\.safe_mode_disabled/)
      safeMode = false

      const tested = await service.test(channel.channelId)
      expect(tested.delivery.ok).toBe(true)
      expect(tested.delivery.eventType).toBe('channels.test')
      expect(service.list().recentDeliveries.length).toBeGreaterThanOrEqual(2)

      service.remove(channel.channelId)
      expect(service.list().channels).toEqual([])
    } finally {
      storage.close()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('covers optional payload fields, credential failures, custom adapters, and delivery bounds', async () => {
    const dbDir = mkdtempSync(join(tmpdir(), 'cairn-channels-branches-'))
    dirs.push(dbDir)
    const storage = openSqliteStorage({ file: join(dbDir, 'cairn.db') })
    try {
      const svc = createChannelService({
        storage,
        credentials: { resolve: vi.fn(async () => undefined) },
        knownSecrets: () => ['top-secret'],
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 })),
        now: () => 1_700_000_000_000,
      })
      const sanitized = sanitizeChannelPayload(
        {
          eventType: 'approval.requested',
          projectName: '/Users/qinyang/top-secret',
          sessionTitle: 'top-secret',
          targetSummary: 'top-secret',
          summary: 'top-secret',
          ts: 1,
        },
        ['top-secret'],
      )
      expect(sanitized.projectName).not.toContain('top-secret')
      expect(sanitized.sessionTitle).not.toContain('top-secret')
      expect(sanitized.targetSummary).not.toContain('top-secret')

      const { channel } = svc.upsert({
        type: 'telegram',
        name: 'Custom',
        enabled: true,
        events: ['approval.requested'],
        secretRef: 'missing',
        allowedSenderIds: ['123'],
      })
      expect(channel.allowedSenderIds).toEqual(['123'])
      const customAdapter = vi.fn(async () => ({ ok: true as const, statusCode: 202 }))
      svc.registerAdapter('telegram', customAdapter)
      const [log] = await svc.notify({
        eventType: 'approval.requested',
        projectId: 'p1',
        summary: 'hello',
        ts: 1,
      })
      expect(log).toMatchObject({ ok: true, statusCode: 202 })
      expect(customAdapter).toHaveBeenCalledTimes(1)
      expect(svc.list().recentDeliveries[0]).toMatchObject({ statusCode: 202 })

      const throwing = vi.fn(async () => {
        throw new Error('plain failure')
      })
      svc.registerAdapter('slack', throwing)
      const { channel: slack } = svc.upsert({
        type: 'slack',
        name: 'Throwing',
        enabled: true,
        events: ['goal.failed'],
      })
      const { delivery: failed } = await svc.test(slack.channelId)
      expect(failed).toMatchObject({ ok: false, error: 'plain failure' })
      expect(failed.statusCode).toBeUndefined()

      const { channel: noAdapter } = svc.upsert({
        type: 'feishu',
        name: 'No Adapter',
        enabled: true,
        events: ['goal.failed'],
      })
      const { delivery: missingAdapter } = await svc.test(noAdapter.channelId)
      expect(missingAdapter.error ?? '').toContain('No adapter registered')

      const throwingString = vi.fn(async () => {
        throw 'plain string failure'
      })
      svc.registerAdapter('feishu', throwingString)
      const { channel: stringFailure } = svc.upsert({
        type: 'feishu',
        name: 'String Failure',
        enabled: true,
        events: ['goal.failed'],
      })
      const { delivery: stringLog } = await svc.test(stringFailure.channelId)
      expect(stringLog).toMatchObject({ ok: false, error: 'plain string failure' })
    } finally {
      storage.close()
    }
  })

  it('retries 5xx responses with backoff, stops immediately on 4xx, and truncates long summaries', async () => {
    const fetch500 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('err', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))

    const okAfterRetry = await deliverWebhook({
      url: 'https://hooks.example.com/test',
      payload: { eventType: 'goal.completed', summary: 'done', ts: 1 },
      fetchImpl: fetch500,
      retryBaseDelayMs: 1,
    })
    expect(okAfterRetry).toEqual({ ok: true, statusCode: 200 })
    expect(fetch500).toHaveBeenCalledTimes(2)

    const fetch400 = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad', { status: 400 }))
    const fail400 = await deliverWebhook({
      url: 'https://hooks.example.com/test',
      payload: { eventType: 'goal.failed', summary: 'bad', ts: 1 },
      fetchImpl: fetch400,
      retryBaseDelayMs: 1,
    })
    expect(fail400).toEqual({ ok: false, statusCode: 400, error: 'HTTP 400' })
    expect(fetch400).toHaveBeenCalledTimes(1)

    const sanitized = sanitizeChannelPayload(
      { eventType: 'run.failed', summary: 'x'.repeat(600), ts: 1 },
      [],
    )
    expect(sanitized.summary.length).toBe(500)
    expect(sanitized.summary.endsWith('…')).toBe(true)

    // Network error exhausts retries -> ok: false
    const fetchThrow = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'))
    const failNet = await deliverWebhook({
      url: 'https://hooks.example.com/test',
      payload: { eventType: 'goal.failed', summary: 'net', ts: 1 },
      fetchImpl: fetchThrow,
      retryBaseDelayMs: 1,
      maxAttempts: 2,
    })
    expect(failNet.ok).toBe(false)
    expect(failNet.error).toContain('ECONNREFUSED')

    const fetchString = vi.fn<typeof fetch>().mockRejectedValue('offline')
    const failString = await deliverWebhook({
      url: 'https://hooks.example.com/test',
      payload: { eventType: 'goal.failed', summary: 'net', ts: 1 },
      fetchImpl: fetchString,
      maxAttempts: 1,
    })
    expect(failString).toEqual({ ok: false, error: 'offline' })

    const fetchStatus = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }))
    const failStatus = await deliverWebhook({
      url: 'https://hooks.example.com/test',
      payload: { eventType: 'goal.failed', summary: 'net', ts: 1 },
      fetchImpl: fetchStatus,
      maxAttempts: 1,
      retryBaseDelayMs: 0,
    })
    expect(failStatus).toMatchObject({ ok: false, statusCode: 429, error: 'HTTP 429' })

    // ChannelService edge cases: missing channel on test(), disabled channel, non-matching event, desktop channel
    const dbDir2 = mkdtempSync(join(tmpdir(), 'cairn-channels-edge-'))
    dirs.push(dbDir2)
    const storage2 = openSqliteStorage({ file: join(dbDir2, 'cairn.db') })
    try {
      const svc2 = createChannelService({
        storage: storage2,
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 })),
      })
      await expect(svc2.test('missing-ch')).rejects.toThrow(/not_found/)

      // Disabled channel skipped
      svc2.upsert({
        type: 'webhook',
        name: 'Disabled',
        enabled: false,
        events: ['goal.completed'],
        endpointUrl: 'https://hooks.example.com/off',
      })
      // Active webhook channel
      const { channel: actCh } = svc2.upsert({
        type: 'webhook',
        name: 'Active Hook',
        enabled: true,
        events: ['goal.completed'],
        endpointUrl: 'https://hooks.example.com/on',
      })
      // Non-matching event skipped
      expect(await svc2.notify({ eventType: 'run.failed', summary: 'no match', ts: 1 })).toEqual([])
      // Matching event delivers
      const actLogs = await svc2.notify({
        eventType: 'goal.completed',
        summary: 'all done',
        ts: 2,
      })
      expect(actLogs).toHaveLength(1)
      expect(actLogs[0]?.ok).toBe(true)

      // Update existing channel
      svc2.upsert({
        channelId: actCh.channelId,
        type: 'webhook',
        name: 'Active Hook Renamed',
        enabled: true,
        events: ['goal.completed'],
        endpointUrl: 'https://hooks.example.com/on',
      })
      expect(svc2.list().channels.find((c) => c.channelId === actCh.channelId)?.name).toBe(
        'Active Hook Renamed',
      )
    } finally {
      storage2.close()
    }

    // Memory storage notificationChannels branches
    const { createMemoryStorage } = await import('@cairn/storage')
    const mem = createMemoryStorage()
    const created = mem.notificationChannels.upsert({
      channelId: 'm-ch-1',
      type: 'webhook',
      name: 'Mem Hook',
      enabled: true,
      events: ['approval.requested'],
      projectIds: ['p1'],
      endpointUrl: 'https://hooks.example.com/m',
      secretRef: 'sec-1',
      allowedSenderIds: ['u1'],
    })
    expect(mem.notificationChannels.get('m-ch-1')?.name).toBe('Mem Hook')
    expect(mem.notificationChannels.get('missing')).toBeUndefined()
    // Update preserves createdAt and clears optional fields
    const updated = mem.notificationChannels.upsert({
      channelId: 'm-ch-1',
      type: 'webhook',
      name: 'Mem Hook v2',
      enabled: false,
      events: ['goal.completed'],
    })
    expect(updated.createdAt).toBe(created.createdAt)
    expect(mem.notificationChannels.list()).toHaveLength(1)
    mem.notificationChannels.remove('m-ch-1')
    expect(mem.notificationChannels.list()).toEqual([])
  })

  it('covers missing webhook endpoints, throwing credentials, direct delivery, and the delivery cap', async () => {
    const { createMemoryStorage } = await import('@cairn/storage')
    const storage = createMemoryStorage()
    storage.notificationChannels.upsert({
      channelId: 'webhook-no-url',
      type: 'webhook',
      name: 'No URL',
      enabled: true,
      events: ['goal.completed'],
    })
    let safeMode = false
    const adapter = vi.fn<ChannelSendAdapter>(async () => ({ ok: true as const, statusCode: 200 }))
    const service = createChannelService({
      storage,
      isSafeMode: () => safeMode,
      credentials: {
        resolve: async () => {
          throw new Error('credential store unavailable')
        },
      },
      adapters: { telegram: adapter },
    })

    const missingEndpoint = await service.test('webhook-no-url')
    expect(missingEndpoint.delivery).toMatchObject({
      ok: false,
      error: 'Missing webhook endpointUrl',
    })

    const { channel } = service.upsert({
      type: 'telegram',
      name: 'Telegram',
      enabled: true,
      events: ['approval.requested'],
      secretRef: 'missing-secret',
    })
    const [notified] = await service.notify({
      eventType: 'approval.requested',
      summary: 'approval',
      ts: 1,
    })
    expect(notified).toMatchObject({ ok: true, statusCode: 200 })
    expect(adapter.mock.calls[0]?.[0].secret).toBeUndefined()

    const direct = await service.deliver(channel.channelId, {
      eventType: 'schedule.finished',
      summary: 'direct',
      ts: 2,
    })
    expect(direct.ok).toBe(true)
    await expect(
      service.deliver('missing-channel', {
        eventType: 'schedule.finished',
        summary: 'direct',
        ts: 3,
      }),
    ).rejects.toThrow(/channels\.not_found/)

    for (let index = 0; index < 25; index += 1) {
      await service.deliver(channel.channelId, {
        eventType: 'schedule.finished',
        summary: `burst ${index}`,
        ts: 4 + index,
      })
    }
    expect(service.list().recentDeliveries).toHaveLength(20)

    safeMode = true
    await expect(
      service.deliver(channel.channelId, {
        eventType: 'schedule.finished',
        summary: 'paused',
        ts: 99,
      }),
    ).rejects.toThrow(/channels\.safe_mode_disabled/)
  })
})
