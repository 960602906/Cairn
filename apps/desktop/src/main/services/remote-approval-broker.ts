/**
 * 远程审批一次性签名令牌与硬性权限天花板守卫（ADR-0073，M16-03）。
 *
 * 安全红线：
 * 1. 仅签发 256-bit 随机单次消费 `actionToken`（默认 TTL 15 分钟），绑定 `(approvalId, sessionId, channelId)`；
 * 2. `overridable === false` 的极高危系统拦截绝不签发远程审批令牌；
 * 3. 通道必须配置非空 `allowedSenderIds` 白名单且 `senderId` 命中才允许入站决议；
 * 4. 仅允许 `approve_once` / `deny` / `pause_goal` / `abort_run` / `nudge`，绝不生成持久化规则；
 * 5. 支持桌面端一键紧急暂停（`setPaused(true)` 立即吊销全部活跃令牌）与桌面先行处理后的自动失效。
 */
import { randomBytes } from 'node:crypto'
import {
  ApprovalDecisions,
  RemoteActionKindSchema,
  type ChannelConfig,
  type ChannelType,
  type RemoteActionKind,
  type RemoteControlStatus,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { ApprovalService } from './approval-service.js'

export const DEFAULT_REMOTE_TOKEN_TTL_MS = 15 * 60 * 1_000

interface IssuedToken {
  readonly token: string
  readonly approvalId: string
  readonly sessionId: string
  readonly channelId: string
  readonly expiresAt: number
}

export interface RemoteActionAudit {
  readonly channelId: string
  readonly channelType: ChannelType
  readonly senderId: string
  readonly action: RemoteActionKind
  readonly sessionId: string
  readonly approvalId: string
  readonly feedback?: string
  readonly ts: number
}

export interface RemoteApprovalBrokerOptions {
  readonly storage: Pick<Storage, 'notificationChannels'>
  readonly approvals: Pick<ApprovalService, 'resolve'>
  readonly onPauseGoal?: (sessionId: string) => void | Promise<void>
  readonly onAbortRun?: (sessionId: string) => void | Promise<void>
  readonly onNudge?: (sessionId: string, text: string, origin: string) => void | Promise<void>
  readonly onAudit?: (audit: RemoteActionAudit) => void
  readonly isSafeMode?: () => boolean
  readonly tokenTtlMs?: number
  readonly now?: () => number
}

export interface HandleRemoteActionInput {
  readonly token: string
  readonly channelId: string
  readonly senderId: string
  readonly approvalId: string
  readonly action: string
  readonly feedback?: string | undefined
}

export type HandleRemoteActionResult =
  | { readonly ok: true; readonly action: RemoteActionKind }
  | { readonly ok: false; readonly reason: string }

export interface RemoteApprovalBroker {
  issueToken(input: {
    readonly approvalId: string
    readonly sessionId: string
    readonly channelId: string
    readonly overridable?: boolean | undefined
  }): string | undefined
  handleAction(input: HandleRemoteActionInput): Promise<HandleRemoteActionResult>
  revokeApproval(approvalId: string): void
  status(): RemoteControlStatus
  setPaused(paused: boolean): RemoteControlStatus
}

export function createRemoteApprovalBroker(
  options: RemoteApprovalBrokerOptions,
): RemoteApprovalBroker {
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.tokenTtlMs ?? DEFAULT_REMOTE_TOKEN_TTL_MS
  const tokens = new Map<string, IssuedToken>()
  let paused = false

  const pruneExpired = () => {
    const current = now()
    for (const [key, item] of tokens) {
      if (item.expiresAt <= current) tokens.delete(key)
    }
  }

  return {
    issueToken({ approvalId, sessionId, channelId, overridable }) {
      pruneExpired()
      if (paused || options.isSafeMode?.()) return undefined
      if (overridable === false) return undefined
      const channel: ChannelConfig | undefined = options.storage.notificationChannels.get(channelId)
      if (!channel || !channel.enabled) return undefined
      if (!channel.allowedSenderIds || channel.allowedSenderIds.length === 0) return undefined
      const token = randomBytes(32).toString('hex')
      tokens.set(token, {
        token,
        approvalId,
        sessionId,
        channelId,
        expiresAt: now() + ttlMs,
      })
      return token
    },

    async handleAction(input) {
      pruneExpired()
      if (paused || options.isSafeMode?.()) {
        return { ok: false, reason: 'remote_control_paused' }
      }
      const parsedAction = RemoteActionKindSchema.safeParse(input.action)
      if (!parsedAction.success) {
        return { ok: false, reason: 'action_not_allowed' }
      }
      const action = parsedAction.data

      const channel = options.storage.notificationChannels.get(input.channelId)
      if (!channel || !channel.enabled) {
        return { ok: false, reason: 'channel_unavailable' }
      }
      if (!channel.allowedSenderIds || !channel.allowedSenderIds.includes(input.senderId)) {
        return { ok: false, reason: 'sender_not_allowed' }
      }

      const record = tokens.get(input.token)
      if (!record) {
        return { ok: false, reason: 'invalid_or_expired_token' }
      }
      if (record.expiresAt <= now()) {
        tokens.delete(input.token)
        return { ok: false, reason: 'token_expired' }
      }
      if (record.channelId !== input.channelId || record.approvalId !== input.approvalId) {
        return { ok: false, reason: 'token_scope_mismatch' }
      }

      // 单次消费：先删除令牌再结算，彻底防止重放攻击
      tokens.delete(input.token)

      try {
        if (action === 'approve_once') {
          options.approvals.resolve({
            sessionId: record.sessionId,
            approvalId: record.approvalId,
            decision: ApprovalDecisions.ALLOW_ONCE,
          })
        } else if (action === 'deny') {
          options.approvals.resolve({
            sessionId: record.sessionId,
            approvalId: record.approvalId,
            decision: ApprovalDecisions.DENY,
            ...(input.feedback?.trim() ? { feedback: input.feedback.trim().slice(0, 500) } : {}),
          })
        } else if (action === 'pause_goal') {
          await options.onPauseGoal?.(record.sessionId)
        } else if (action === 'abort_run') {
          await options.onAbortRun?.(record.sessionId)
        } else if (action === 'nudge') {
          const text = input.feedback?.trim().slice(0, 1_000)
          if (!text) return { ok: false, reason: 'empty_nudge' }
          await options.onNudge?.(record.sessionId, text, `remote:${channel.type}`)
        }
      } catch {
        return { ok: false, reason: 'already_resolved' }
      }

      options.onAudit?.({
        channelId: channel.channelId,
        channelType: channel.type,
        senderId: input.senderId,
        action,
        sessionId: record.sessionId,
        approvalId: record.approvalId,
        ...(input.feedback?.trim() ? { feedback: input.feedback.trim().slice(0, 500) } : {}),
        ts: now(),
      })
      return { ok: true, action }
    },

    revokeApproval(approvalId) {
      for (const [key, item] of tokens) {
        if (item.approvalId === approvalId) tokens.delete(key)
      }
    },

    status() {
      pruneExpired()
      return { paused, activeTokens: tokens.size }
    },

    setPaused(nextPaused) {
      paused = nextPaused
      if (paused) tokens.clear()
      pruneExpired()
      return { paused, activeTokens: tokens.size }
    },
  }
}
