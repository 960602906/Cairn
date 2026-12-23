import { describe, expect, it, vi } from 'vitest'
import { deliverWebhook, signWebhookPayload, validateWebhookUrl } from './webhook-channel.js'

describe('webhook-channel (M16-02)', () => {
  it('validates webhook URLs and signs payloads', () => {
    expect(validateWebhookUrl('ftp://x.com')).toBeUndefined()
    expect(validateWebhookUrl('https://hooks.example.com/x')?.href).toContain('https://')
    const sig = signWebhookPayload('secret', 1_700_000_000, '{"a":1}')
    expect(sig).toMatch(/^sha256=/)
  })

  it('delivers JSON payloads with retries and structured failures', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 }) as unknown as typeof fetch
    const ok = await deliverWebhook({
      url: 'https://hooks.example.com/cairn',
      secret: 'top-secret',
      payload: {
        eventType: 'approval.requested',
        summary: 'Approval required for run_command',
        ts: 1,
        toolName: 'run_command',
      },
      fetchImpl,
      retryBaseDelayMs: 0,
    })
    expect(ok).toEqual({ ok: true, statusCode: 200 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)

    const clientError = await deliverWebhook({
      url: 'https://hooks.example.com/cairn',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      fetchImpl: vi.fn(async () => ({ ok: false, status: 400 })) as unknown as typeof fetch,
    })
    expect(clientError.ok).toBe(false)

    const invalid = await deliverWebhook({
      url: 'not-a-url',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
    })
    expect(invalid).toMatchObject({ ok: false })

    const exhausted = await deliverWebhook({
      url: 'https://hooks.example.com/cairn',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      fetchImpl: vi.fn(async () => {
        throw new Error('network down')
      }) as unknown as typeof fetch,
      maxAttempts: 2,
      retryBaseDelayMs: 0,
    })
    expect(exhausted.ok).toBe(false)
    expect(exhausted.error).toContain('network')

    const rateLimited = await deliverWebhook({
      url: 'https://hooks.example.com/cairn',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      fetchImpl: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 429 })
        .mockResolvedValueOnce({ ok: true, status: 204 }) as unknown as typeof fetch,
      maxAttempts: 2,
      retryBaseDelayMs: 0,
    })
    expect(rateLimited).toEqual({ ok: true, statusCode: 204 })
  })

  it('uses the global fetch implementation when fetchImpl is omitted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 204 } as Response))
    await deliverWebhook({
      url: 'https://hooks.example.com/cairn',
      payload: { eventType: 'run.failed', summary: 'x', ts: 1 },
      maxAttempts: 1,
      retryBaseDelayMs: 0,
    })
    vi.unstubAllGlobals()
  })
})
