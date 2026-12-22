import { describe, expect, it, vi } from 'vitest'
import { ApprovalDecisions, type HostApprovalRequest } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createApprovalService } from './approval-service.js'
import { createRemoteApprovalBroker, type RemoteActionAudit } from './remote-approval-broker.js'
import {
  buildTelegramCallbackData,
  processTelegramUpdates,
  sendTelegramNotification,
} from './telegram-channel.js'
import { handleSlackSocketEvent, sendSlackNotification } from './slack-channel.js'
import { handleFeishuCardAction, sendFeishuNotification } from './feishu-channel.js'

function makeApproval(overrides: Partial<HostApprovalRequest> = {}): HostApprovalRequest {
  return {
    approvalId: 'ap-1',
    toolCallId: 'tc-1',
    runId: 'r-1',
    agent: { id: 'builtin.coder', version: 1 },
    tool: { name: 'run_command', category: 'execute', trust: 'builtin' },
    input: { command: 'pnpm test' },
    targets: { command: 'pnpm test' },
    kind: 'tool',
    overridable: true,
    reasonCode: 'permission.default_ask',
    matchedRuleIds: [],
    ...overrides,
  }
}

describe('remote-approval-broker & Telegram/Slack/Feishu adapters (ADR-0073, M16-03)', () => {
  it('enforces token expiry, single-use replay guard, sender allowlist, non-overridable ceiling, and emergency pause', async () => {
    let clock = 10_000
    const storage = createMemoryStorage({ now: () => clock })
    storage.notificationChannels.upsert({
      channelId: 'ch-tg',
      type: 'telegram',
      name: 'My Telegram',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['user-1'],
    })
    storage.notificationChannels.upsert({
      channelId: 'ch-no-whitelist',
      type: 'telegram',
      name: 'Read-only TG',
      enabled: true,
      events: ['approval.requested'],
    })

    const approvals = createApprovalService({ permissions: { addRule: vi.fn() } })
    const audits: RemoteActionAudit[] = []
    const onPauseGoal = vi.fn()
    const onAbortRun = vi.fn()
    const onNudge = vi.fn()
    let safeMode = false

    const broker = createRemoteApprovalBroker({
      storage,
      approvals,
      onPauseGoal,
      onAbortRun,
      onNudge,
      onAudit: (a) => audits.push(a),
      isSafeMode: () => safeMode,
      tokenTtlMs: 60_000,
      now: () => clock,
    })

    // 1. Non-overridable guard & channels without allowedSenderIds NEVER get tokens
    expect(
      broker.issueToken({
        approvalId: 'ap-guard',
        sessionId: 's1',
        channelId: 'ch-tg',
        overridable: false,
      }),
    ).toBeUndefined()
    expect(
      broker.issueToken({
        approvalId: 'ap-1',
        sessionId: 's1',
        channelId: 'ch-no-whitelist',
        overridable: true,
      }),
    ).toBeUndefined()

    // 2. Valid token issued for allowlisted channel
    const token = broker.issueToken({
      approvalId: 'ap-1',
      sessionId: 's1',
      channelId: 'ch-tg',
      overridable: true,
    })!
    expect(token).toHaveLength(64)

    // 3. Disallowed action (e.g. allow_project / permanent rule) rejected
    expect(
      await broker.handleAction({
        token,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-1',
        action: 'allow_project',
      }),
    ).toEqual({ ok: false, reason: 'action_not_allowed' })

    // 4. Non-allowlisted sender rejected
    expect(
      await broker.handleAction({
        token,
        channelId: 'ch-tg',
        senderId: 'attacker-999',
        approvalId: 'ap-1',
        action: 'approve_once',
      }),
    ).toEqual({ ok: false, reason: 'sender_not_allowed' })

    // 5. Tampered approvalId rejected
    expect(
      await broker.handleAction({
        token,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-other',
        action: 'approve_once',
      }),
    ).toEqual({ ok: false, reason: 'token_scope_mismatch' })

    // 6. Real pending approval -> approve_once succeeds once, replay is rejected!
    const pendingPromise = approvals.request('s1', 'r1', makeApproval({ approvalId: 'ap-1' }))
    expect(
      await broker.handleAction({
        token,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-1',
        action: 'approve_once',
      }),
    ).toEqual({ ok: true, action: 'approve_once' })
    await expect(pendingPromise).resolves.toEqual({ decision: ApprovalDecisions.ALLOW_ONCE })
    expect(audits).toHaveLength(1)
    expect(audits[0]?.senderId).toBe('user-1')

    // Replay of same token -> rejected
    expect(
      await broker.handleAction({
        token,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-1',
        action: 'approve_once',
      }),
    ).toEqual({ ok: false, reason: 'invalid_or_expired_token' })

    // 7. Expired token rejected
    const expToken = broker.issueToken({
      approvalId: 'ap-2',
      sessionId: 's1',
      channelId: 'ch-tg',
    })!
    clock += 61_000
    expect(
      await broker.handleAction({
        token: expToken,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-2',
        action: 'deny',
      }),
    ).toEqual({ ok: false, reason: 'invalid_or_expired_token' })

    // 8. Desktop resolves first -> revokeApproval invalidates remote token
    const deskToken = broker.issueToken({
      approvalId: 'ap-3',
      sessionId: 's1',
      channelId: 'ch-tg',
    })!
    broker.revokeApproval('ap-3')
    expect(broker.status().activeTokens).toBe(0)
    expect(
      await broker.handleAction({
        token: deskToken,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-3',
        action: 'approve_once',
      }),
    ).toEqual({ ok: false, reason: 'invalid_or_expired_token' })

    // 9. Emergency pause revokes all tokens & blocks new actions
    const pauseToken = broker.issueToken({
      approvalId: 'ap-4',
      sessionId: 's1',
      channelId: 'ch-tg',
    })!
    expect(broker.setPaused(true)).toEqual({ paused: true, activeTokens: 0 })
    expect(
      await broker.handleAction({
        token: pauseToken,
        channelId: 'ch-tg',
        senderId: 'user-1',
        approvalId: 'ap-4',
        action: 'approve_once',
      }),
    ).toEqual({ ok: false, reason: 'remote_control_paused' })
    broker.setPaused(false)

    // 10. Safe mode blocks issuing & handling
    safeMode = true
    expect(
      broker.issueToken({ approvalId: 'ap-5', sessionId: 's1', channelId: 'ch-tg' }),
    ).toBeUndefined()
    safeMode = false
  })

  it('round-trips Telegram, Slack, and Feishu outbound cards and inbound action callbacks', async () => {
    const storage = createMemoryStorage()
    const tg = storage.notificationChannels.upsert({
      channelId: 'ch-tg',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['42'],
    })
    const sl = storage.notificationChannels.upsert({
      channelId: 'ch-sl',
      type: 'slack',
      name: 'Slack',
      enabled: true,
      events: ['approval.requested'],
      endpointUrl: 'C123',
      allowedSenderIds: ['U1'],
    })
    const fs = storage.notificationChannels.upsert({
      channelId: 'ch-fs',
      type: 'feishu',
      name: 'Feishu',
      enabled: true,
      events: ['approval.requested'],
      endpointUrl: 'https://open.feishu.cn/hook/test',
      allowedSenderIds: ['ou_1'],
    })

    const approvals = createApprovalService({ permissions: { addRule: vi.fn() } })
    const broker = createRemoteApprovalBroker({ storage, approvals })
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 }))

    // Telegram round-trip
    const tgToken = broker.issueToken({ approvalId: 'ap-tg', sessionId: 's1', channelId: 'ch-tg' })!
    const tgSend = await sendTelegramNotification({
      channel: tg,
      botToken: 'bot-tok',
      payload: {
        eventType: 'approval.requested',
        summary: 'Run pnpm test',
        approvalId: 'ap-tg',
        actionToken: tgToken,
        ts: 1,
      },
      fetchImpl: mockFetch,
    })
    expect(tgSend.ok).toBe(true)
    const tgPending = approvals.request('s1', 'r1', makeApproval({ approvalId: 'ap-tg' }))
    const nextOffset = await processTelegramUpdates({
      channelId: 'ch-tg',
      broker,
      updates: [
        {
          update_id: 100,
          callback_query: {
            id: 'cq-1',
            from: { id: 42 },
            data: buildTelegramCallbackData('approve_once', 'ap-tg', tgToken),
          },
        },
      ],
    })
    expect(nextOffset).toBe(101)
    await expect(tgPending).resolves.toEqual({ decision: ApprovalDecisions.ALLOW_ONCE })

    // Slack round-trip
    const slToken = broker.issueToken({ approvalId: 'ap-sl', sessionId: 's1', channelId: 'ch-sl' })!
    expect(
      (
        await sendSlackNotification({
          channel: sl,
          botToken: 'xoxb-1',
          payload: {
            eventType: 'approval.requested',
            summary: 'Edit file',
            approvalId: 'ap-sl',
            actionToken: slToken,
            ts: 2,
          },
          fetchImpl: mockFetch,
        })
      ).ok,
    ).toBe(true)
    const slPending = approvals.request('s1', 'r1', makeApproval({ approvalId: 'ap-sl' }))
    const slRes = await handleSlackSocketEvent({
      channelId: 'ch-sl',
      broker,
      envelope: {
        envelope_id: 'env-1',
        type: 'interactive',
        payload: {
          user: { id: 'U1' },
          actions: [{ action_id: 'deny', value: JSON.stringify({ id: 'ap-sl', t: slToken }) }],
        },
      },
    })
    expect(slRes.ack).toEqual({ envelope_id: 'env-1' })
    expect(slRes.result).toEqual({ ok: true, action: 'deny' })
    await expect(slPending).resolves.toEqual({ decision: ApprovalDecisions.DENY })

    // Feishu round-trip
    const fsToken = broker.issueToken({ approvalId: 'ap-fs', sessionId: 's1', channelId: 'ch-fs' })!
    expect(
      (
        await sendFeishuNotification({
          channel: fs,
          accessToken: 't-1',
          payload: {
            eventType: 'approval.requested',
            summary: 'Run build',
            approvalId: 'ap-fs',
            actionToken: fsToken,
            ts: 3,
          },
          fetchImpl: mockFetch,
        })
      ).ok,
    ).toBe(true)
    const fsPending = approvals.request('s1', 'r1', makeApproval({ approvalId: 'ap-fs' }))
    const fsRes = await handleFeishuCardAction({
      channelId: 'ch-fs',
      broker,
      event: {
        operator: { open_id: 'ou_1' },
        action: { value: { action: 'approve_once', approvalId: 'ap-fs', token: fsToken } },
      },
    })
    expect(fsRes).toEqual({ ok: true, action: 'approve_once' })
    await expect(fsPending).resolves.toEqual({ decision: ApprovalDecisions.ALLOW_ONCE })
  })

  it('covers feedback trimming, nudge validation, and adapter failure responses', async () => {
    const clock = 30_000
    const storage = createMemoryStorage({ now: () => clock })
    const channel = storage.notificationChannels.upsert({
      channelId: 'ch-feedback',
      type: 'telegram',
      name: 'Feedback TG',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['user-9'],
      endpointUrl: 'https://example.com/webhook',
    })
    const approvals = createApprovalService({ permissions: { addRule: vi.fn() } })
    const onNudge = vi.fn()
    const audits: RemoteActionAudit[] = []
    const broker = createRemoteApprovalBroker({
      storage,
      approvals,
      onNudge,
      onAudit: (a) => audits.push(a),
      now: () => clock,
    })

    const denyToken = broker.issueToken({
      approvalId: 'ap-feedback',
      sessionId: 's9',
      channelId: channel.channelId,
    })!
    const denied = approvals.request('s9', 'r9', makeApproval({ approvalId: 'ap-feedback' }))
    await expect(
      broker.handleAction({
        token: denyToken,
        channelId: channel.channelId,
        senderId: 'user-9',
        approvalId: 'ap-feedback',
        action: 'deny',
        feedback: '  unsafe  ',
      }),
    ).resolves.toEqual({ ok: true, action: 'deny' })
    await expect(denied).resolves.toMatchObject({
      decision: ApprovalDecisions.DENY,
      feedback: 'unsafe',
    })
    expect(audits.at(-1)?.feedback).toBe('unsafe')

    const nudgeToken1 = broker.issueToken({
      approvalId: 'ap-nudge',
      sessionId: 's9',
      channelId: channel.channelId,
    })!
    await expect(
      broker.handleAction({
        token: nudgeToken1,
        channelId: channel.channelId,
        senderId: 'user-9',
        approvalId: 'ap-nudge',
        action: 'nudge',
        feedback: '   ',
      }),
    ).resolves.toEqual({ ok: false, reason: 'empty_nudge' })
    const nudgeToken2 = broker.issueToken({
      approvalId: 'ap-nudge',
      sessionId: 's9',
      channelId: channel.channelId,
    })!
    await expect(
      broker.handleAction({
        token: nudgeToken2,
        channelId: channel.channelId,
        senderId: 'user-9',
        approvalId: 'ap-nudge',
        action: 'nudge',
        feedback: '  please continue  ',
      }),
    ).resolves.toEqual({ ok: true, action: 'nudge' })
    expect(onNudge).toHaveBeenCalledWith('s9', 'please continue', `remote:${channel.type}`)

    const failFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad', { status: 500 }))
    expect(
      await sendTelegramNotification({
        channel,
        botToken: 'bot-tok',
        payload: { eventType: 'approval.requested', summary: 'Run test', ts: 1 },
        fetchImpl: failFetch,
      }),
    ).toMatchObject({ ok: false, statusCode: 500 })
    expect(
      await sendSlackNotification({
        channel,
        botToken: 'xoxb-1',
        payload: { eventType: 'approval.requested', summary: 'Run test', ts: 1 },
        fetchImpl: failFetch,
      }),
    ).toMatchObject({ ok: false, statusCode: 500 })
    expect(
      await sendFeishuNotification({
        channel,
        accessToken: 't-1',
        payload: { eventType: 'approval.requested', summary: 'Run test', ts: 1 },
        fetchImpl: failFetch,
      }),
    ).toMatchObject({ ok: false, statusCode: 500 })
    await expect(
      handleFeishuCardAction({
        channelId: channel.channelId,
        broker,
        event: {},
      }),
    ).resolves.toBeUndefined()
  })

  it('covers adapter missing credentials, callback validation, and pause/abort broker actions', async () => {
    const storage = createMemoryStorage()
    const noChat = storage.notificationChannels.upsert({
      channelId: 'ch-no-chat',
      type: 'telegram',
      name: 'No Chat',
      enabled: true,
      events: ['approval.requested'],
    })
    const tgWithBase = storage.notificationChannels.upsert({
      channelId: 'ch-tg-base',
      type: 'telegram',
      name: 'TG Base',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['7'],
      endpointUrl: 'https://api.telegram.org/',
    })
    const noTarget = storage.notificationChannels.upsert({
      channelId: 'ch-no-target',
      type: 'slack',
      name: 'No Target',
      enabled: true,
      events: ['approval.requested'],
    })
    const slFallback = storage.notificationChannels.upsert({
      channelId: 'ch-sl-fallback',
      type: 'slack',
      name: 'Slack Fallback',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['U2'],
    })
    const fsNoEndpoint = storage.notificationChannels.upsert({
      channelId: 'ch-fs-none',
      type: 'feishu',
      name: 'Feishu None',
      enabled: true,
      events: ['approval.requested'],
    })
    const fsWithEndpoint = storage.notificationChannels.upsert({
      channelId: 'ch-fs-feedback',
      type: 'feishu',
      name: 'Feishu Feedback',
      enabled: true,
      events: ['approval.requested'],
      endpointUrl: 'https://open.feishu.cn/hook/feedback',
      allowedSenderIds: ['ou_2'],
    })
    const disabled = storage.notificationChannels.upsert({
      channelId: 'ch-disabled',
      type: 'telegram',
      name: 'Disabled',
      enabled: false,
      events: ['approval.requested'],
      allowedSenderIds: ['1'],
    })

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 }))
    const payload = {
      eventType: 'approval.requested',
      summary: 'Run test',
      ts: 1,
    } as const

    expect(
      await sendTelegramNotification({ channel: noChat, payload, fetchImpl: fetchMock }),
    ).toMatchObject({ ok: false, error: 'Missing Telegram bot token' })
    expect(
      await sendTelegramNotification({
        channel: noChat,
        botToken: 'bot',
        payload,
        fetchImpl: fetchMock,
      }),
    ).toMatchObject({ ok: false, error: 'Missing allowedSenderIds chat_id for Telegram' })
    expect(
      await sendTelegramNotification({
        channel: tgWithBase,
        botToken: 'bot',
        payload,
        fetchImpl: fetchMock,
      }),
    ).toEqual({ ok: true, statusCode: 200 })
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('https://api.telegram.org/botbot/sendMessage')

    const processed = await processTelegramUpdates({
      channelId: 'ch-tg-base',
      broker: { handleAction: vi.fn(async () => ({ ok: true as const, action: 'deny' as const })) },
      updates: [
        { update_id: 1 },
        { update_id: 2, callback_query: { id: 'cq-2', from: { id: 7 } } },
        { update_id: 3, callback_query: { id: 'cq-3', from: { id: 7 }, data: 'not-json' } },
        {
          update_id: 4,
          callback_query: {
            id: 'cq-4',
            from: { id: 7 },
            data: JSON.stringify({ a: 'deny' }),
          },
        },
      ],
    })
    expect(processed).toBe(5)

    expect(
      await sendSlackNotification({ channel: noTarget, payload, fetchImpl: fetchMock }),
    ).toMatchObject({ ok: false, error: 'Missing Slack bot token' })
    expect(
      await sendSlackNotification({
        channel: noTarget,
        botToken: 'xoxb',
        payload,
        fetchImpl: fetchMock,
      }),
    ).toMatchObject({ ok: false, error: 'Missing Slack channel target' })
    expect(
      await sendSlackNotification({
        channel: slFallback,
        botToken: 'xoxb',
        payload,
        fetchImpl: fetchMock,
      }),
    ).toEqual({ ok: true, statusCode: 200 })
    const ackOnly = { ack: { envelope_id: 'env-invalid' } }
    expect(
      await handleSlackSocketEvent({
        channelId: 'ch-sl-fallback',
        broker: {
          handleAction: vi.fn(async () => ({ ok: true as const, action: 'deny' as const })),
        },
        envelope: { envelope_id: 'env-invalid', type: 'interactive' },
      }),
    ).toEqual(ackOnly)
    expect(
      await handleSlackSocketEvent({
        channelId: 'ch-sl-fallback',
        broker: {
          handleAction: vi.fn(async () => ({ ok: true as const, action: 'deny' as const })),
        },
        envelope: {
          envelope_id: 'env-invalid',
          type: 'interactive',
          payload: { user: { id: 'U2' }, actions: [{ action_id: 'deny', value: 'not-json' }] },
        },
      }),
    ).toEqual(ackOnly)
    expect(
      await handleSlackSocketEvent({
        channelId: 'ch-sl-fallback',
        broker: {
          handleAction: vi.fn(async () => ({ ok: true as const, action: 'deny' as const })),
        },
        envelope: {
          envelope_id: 'env-invalid',
          type: 'interactive',
          payload: { user: { id: 'U2' }, actions: [{ action_id: 'deny', value: '{}' }] },
        },
      }),
    ).toEqual(ackOnly)

    expect(
      await sendFeishuNotification({
        channel: fsNoEndpoint,
        payload,
        fetchImpl: fetchMock,
      }),
    ).toMatchObject({ ok: false, error: 'Missing Feishu webhook/endpoint URL' })
    expect(
      await sendFeishuNotification({
        channel: fsWithEndpoint,
        payload,
        fetchImpl: fetchMock,
      }),
    ).toEqual({ ok: true, statusCode: 200 })

    const approvals = createApprovalService({ permissions: { addRule: vi.fn() } })
    const onPauseGoal = vi.fn()
    const onAbortRun = vi.fn()
    const onNudge = vi.fn()
    const broker = createRemoteApprovalBroker({
      storage,
      approvals,
      onPauseGoal,
      onAbortRun,
      onNudge,
    })
    expect(
      broker.issueToken({
        approvalId: 'ap-disabled',
        sessionId: 's',
        channelId: disabled.channelId,
      }),
    ).toBeUndefined()
    expect(
      await broker.handleAction({
        token: 'x',
        channelId: 'missing-channel',
        senderId: '1',
        approvalId: 'ap',
        action: 'deny',
      }),
    ).toEqual({ ok: false, reason: 'channel_unavailable' })

    const pauseToken = broker.issueToken({
      approvalId: 'ap-pause',
      sessionId: 's-pause',
      channelId: fsWithEndpoint.channelId,
    })!
    expect(
      await broker.handleAction({
        token: pauseToken,
        channelId: fsWithEndpoint.channelId,
        senderId: 'ou_2',
        approvalId: 'ap-pause',
        action: 'pause_goal',
      }),
    ).toEqual({ ok: true, action: 'pause_goal' })
    expect(onPauseGoal).toHaveBeenCalledWith('s-pause')

    const abortToken = broker.issueToken({
      approvalId: 'ap-abort',
      sessionId: 's-abort',
      channelId: fsWithEndpoint.channelId,
    })!
    expect(
      await broker.handleAction({
        token: abortToken,
        channelId: fsWithEndpoint.channelId,
        senderId: 'ou_2',
        approvalId: 'ap-abort',
        action: 'abort_run',
      }),
    ).toEqual({ ok: true, action: 'abort_run' })
    expect(onAbortRun).toHaveBeenCalledWith('s-abort')

    const feedbackToken = broker.issueToken({
      approvalId: 'ap-card-nudge',
      sessionId: 's-card',
      channelId: fsWithEndpoint.channelId,
    })!
    await expect(
      handleFeishuCardAction({
        channelId: fsWithEndpoint.channelId,
        broker,
        event: {
          operator: { open_id: 'ou_2' },
          action: {
            value: {
              action: 'nudge',
              approvalId: 'ap-card-nudge',
              token: feedbackToken,
              feedback: 'keep going',
            },
          },
        },
      }),
    ).resolves.toEqual({ ok: true, action: 'nudge' })
    expect(onNudge).toHaveBeenCalledWith('s-card', 'keep going', 'remote:feishu')

    broker.issueToken({
      approvalId: 'ap-keep',
      sessionId: 's-keep',
      channelId: fsWithEndpoint.channelId,
    })
    broker.issueToken({
      approvalId: 'ap-revoke',
      sessionId: 's-revoke',
      channelId: fsWithEndpoint.channelId,
    })
    broker.revokeApproval('ap-revoke')
    expect(broker.status().activeTokens).toBe(1)
  })
})
