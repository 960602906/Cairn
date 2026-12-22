/**
 * HMAC-SHA256 签名出站 Webhook 适配器（ADR-0073，M16-02）。
 *
 * - 仅允许 `http:` / `https:` 协议；
 * - 附加 `X-Cairn-Timestamp` 与 `X-Cairn-Signature-256: sha256=<hmac>` 防篡改与防重放；
 * - 指数退避重试（最多 3 次，单次超时 8 s），失败只返回状态记录，绝不抛异常崩溃主流程。
 */
import { createHmac } from 'node:crypto'
import type { ChannelNotificationPayload } from '@cairn/protocol'

export interface WebhookDeliveryResult {
  readonly ok: boolean
  readonly statusCode?: number
  readonly error?: string
}

export interface DeliverWebhookInput {
  readonly url: string
  readonly secret?: string | undefined
  readonly payload: ChannelNotificationPayload
  readonly maxAttempts?: number
  readonly timeoutMs?: number
  readonly retryBaseDelayMs?: number
  readonly now?: () => number
  readonly fetchImpl?: typeof fetch
}

/** 计算 `X-Cairn-Signature-256` 签名值：`sha256=<hex(HMAC_SHA256(secret, "${ts}.${body}"))>`。 */
export function signWebhookPayload(secret: string, timestampSec: number, body: string): string {
  const mac = createHmac('sha256', secret).update(`${timestampSec}.${body}`, 'utf8').digest('hex')
  return `sha256=${mac}`
}

export function validateWebhookUrl(rawUrl: string): URL | undefined {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    return parsed
  } catch {
    return undefined
  }
}

export async function deliverWebhook(input: DeliverWebhookInput): Promise<WebhookDeliveryResult> {
  const parsed = validateWebhookUrl(input.url)
  if (!parsed) {
    return { ok: false, error: 'Invalid webhook URL protocol' }
  }
  const fetchFn = input.fetchImpl ?? fetch
  const now = input.now ?? (() => Date.now())
  const maxAttempts = Math.max(1, Math.min(5, input.maxAttempts ?? 3))
  const timeoutMs = Math.max(500, Math.min(30_000, input.timeoutMs ?? 8_000))
  const baseDelayMs = Math.max(0, input.retryBaseDelayMs ?? 200)

  const body = JSON.stringify(input.payload)
  let lastError = 'delivery_failed'
  let lastStatus: number | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const timestampSec = Math.floor(now() / 1_000)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Cairn-Timestamp': String(timestampSec),
      'X-Cairn-Event': input.payload.eventType,
    }
    if (input.secret) {
      headers['X-Cairn-Signature-256'] = signWebhookPayload(input.secret, timestampSec, body)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchFn(parsed.toString(), {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      })
      lastStatus = res.status
      if (res.ok) {
        return { ok: true, statusCode: res.status }
      }
      lastError = `HTTP ${res.status}`
      // 4xx（非 429）客户端错误不重试
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        return { ok: false, statusCode: res.status, error: lastError }
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    } finally {
      clearTimeout(timer)
    }

    if (attempt < maxAttempts && baseDelayMs > 0) {
      await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** (attempt - 1)))
    }
  }

  return {
    ok: false,
    ...(lastStatus === undefined ? {} : { statusCode: lastStatus }),
    error: lastError.slice(0, 480),
  }
}
