import { describe, expect, it, vi } from 'vitest'
import { EventTypes, type EventEnvelope } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './services/event-service.js'
import { createApprovalService } from './services/approval-service.js'
import {
  filterTelegramPrivateUpdates,
  isTelegramPrivateChatUpdate,
  mapSessionEventToChannelAction,
  resolveApprovalToolName,
  scheduleFinishedChannelPayload,
  telegramPollingOffset,
} from './startup-channel-wiring.js'
import type { TelegramUpdate } from './services/telegram-channel.js'

function ev<T extends EventEnvelope['type']>(
  sessionId: string,
  type: T,
  payload: Extract<EventEnvelope, { type: T }>['payload'],
  seq = 1,
): EventEnvelope {
  return {
    v: 1,
    sessionId,
    runId: sessionId,
    seq,
    ts: seq * 1_000,
    type,
    payload,
  } as EventEnvelope
}

describe('startup-channel-wiring (M16-02 / M16-03)', () => {
  it('maps session events to channel notification types', () => {
    const batch = [
      ev('s1', EventTypes.TOOL_REQUESTED, { toolCallId: 'tc-1', name: 'run_command', input: {} }),
      ev('s1', EventTypes.APPROVAL_REQUESTED, {
        approvalId: 'ap-1',
        toolCallId: 'tc-1',
        matchedRuleIds: [],
        reasonCode: 'ask',
      }),
    ]
    expect(mapSessionEventToChannelAction(batch[1]!, batch)?.summary).toContain('run_command')
    const priorTools = new Map([['tc-1', 'run_command']])
    expect(mapSessionEventToChannelAction(batch[1]!, [], priorTools)?.summary).toContain(
      'run_command',
    )
    expect(resolveApprovalToolName('tc-1', [], priorTools)).toBe('run_command')
    expect(
      mapSessionEventToChannelAction(
        ev('s1', EventTypes.GOAL_ENDED, {
          goalId: 'g1',
          reason: 'met',
          turns: 1,
          durationMs: 10,
        }),
        [],
      ),
    ).toEqual({ eventType: 'goal.completed', summary: 'Goal completed' })
    expect(
      mapSessionEventToChannelAction(
        ev('s1', EventTypes.GOAL_ENDED, {
          goalId: 'g1',
          reason: 'impossible',
          turns: 1,
          durationMs: 10,
        }),
        [],
      ),
    ).toEqual({ eventType: 'goal.failed', summary: 'Goal marked impossible' })
    expect(
      mapSessionEventToChannelAction(
        ev('s1', EventTypes.TURN_FAILED, {
          error: { code: 'model.error' },
          retryable: false,
        }),
        [],
      )?.eventType,
    ).toBe('run.failed')
    expect(
      mapSessionEventToChannelAction(
        {
          ...ev('s1', EventTypes.TURN_FAILED, {
            error: { code: 'model.error' },
            retryable: false,
          }),
          parentRunId: 'child',
        },
        [],
      ),
    ).toBeUndefined()
    expect(
      mapSessionEventToChannelAction(
        ev('s1', EventTypes.SESSION_CRASHED, { error: { code: 'host.crashed' } }),
        [],
      )?.eventType,
    ).toBe('run.failed')
  })

  it('rejects non-private Telegram callback updates', () => {
    const groupUpdate: TelegramUpdate = {
      update_id: 1,
      callback_query: {
        id: 'cq',
        from: { id: 9 },
        data: '{}',
        message: { chat: { type: 'supergroup' } },
      },
    }
    const privateUpdate: TelegramUpdate = {
      update_id: 2,
      callback_query: {
        id: 'cq2',
        from: { id: 9 },
        data: '{}',
        message: { chat: { type: 'private' } },
      },
    }
    expect(isTelegramPrivateChatUpdate(groupUpdate)).toBe(false)
    expect(isTelegramPrivateChatUpdate(privateUpdate)).toBe(true)
    expect(filterTelegramPrivateUpdates([groupUpdate, privateUpdate])).toEqual([privateUpdate])
    expect(telegramPollingOffset([groupUpdate, privateUpdate])).toBe(3)
    expect(telegramPollingOffset([])).toBeUndefined()
  })

  it('builds schedule.finished payloads and revokes tokens when desktop resolves approval', async () => {
    const storage = createMemoryStorage()
    const events = createSessionEventService({ storage })
    const approvals = createApprovalService({ permissions: { addRule: vi.fn() } })
    const notify = vi.fn(async () => [])
    const deliver = vi.fn(async () => ({
      deliveryId: 'd',
      channelId: 'ch',
      eventType: 'approval.requested',
      ok: true,
      deliveredAt: 1,
    }))
    const remoteBroker = {
      issueToken: vi.fn(() => 'tok'),
      revokeApproval: vi.fn(),
      status: () => ({ paused: false, activeTokens: 0 }),
    }
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: 'Test',
    })
    const { createStartupChannelWiring } = await import('./startup-channel-wiring.js')
    const wiring = createStartupChannelWiring({
      storage,
      events,
      channels: { notify, deliver } as never,
      remoteBroker: remoteBroker as never,
      approvals,
      credentials: { resolve: async () => ({ apiKey: 'k' }) },
      isSafeMode: () => false,
      reportError: vi.fn(),
      sleep: async () => {},
    })
    const payload = scheduleFinishedChannelPayload(
      {
        runId: 'r1',
        taskId: 't1',
        status: 'completed',
        startedAt: 1,
        finishedAt: 2,
        scheduledFor: 1,
        sessionId: 's1',
      },
      {
        taskId: 't1',
        title: 'Nightly',
        enabled: true,
        projectPath: '/p',
        permissionMode: 'auto',
        runCount: 0,
        spec: { kind: 'once', at: 1 },
        prompt: 'go',
        createdAt: 1,
        updatedAt: 1,
      },
    )
    expect(payload.eventType).toBe('schedule.finished')
    expect(payload.summary).toContain('Nightly')

    storage.notificationChannels.upsert({
      channelId: 'ch-tg',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['1'],
      secretRef: 'channel-ch-tg',
    })
    wiring.start()
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 1,
        type: EventTypes.TOOL_REQUESTED,
        payload: { toolCallId: 'tc-2', name: 'read_file', input: {} },
      },
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 1,
        type: EventTypes.APPROVAL_REQUESTED,
        payload: {
          approvalId: 'ap-2',
          toolCallId: 'tc-2',
          matchedRuleIds: [],
          reasonCode: 'ask',
        },
      },
    ])
    await new Promise((r) => setTimeout(r, 0))
    expect(remoteBroker.issueToken).toHaveBeenCalled()

    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 2,
        type: EventTypes.TOOL_REQUESTED,
        payload: { toolCallId: 'tc-5', name: 'run_command', input: {} },
      },
    ])
    void approvals.request('s1', 'run', {
      approvalId: 'ap-5',
      toolCallId: 'tc-5',
      runId: 'run',
      agent: { id: 'builtin.coder', version: 1 },
      tool: { name: 'run_command', category: 'execute', trust: 'builtin' },
      input: {},
      targets: { command: 'npm test' },
      kind: 'tool',
      reasonCode: 'ask',
      matchedRuleIds: [],
      preview: { summary: 'Run tests' },
    })
    events.publish([
      {
        v: 1,
        sessionId: 's1',
        runId: 's1',
        ts: 3,
        type: EventTypes.APPROVAL_REQUESTED,
        payload: {
          approvalId: 'ap-5',
          toolCallId: 'tc-5',
          matchedRuleIds: [],
          reasonCode: 'ask',
        },
      },
    ])
    await new Promise((r) => setTimeout(r, 0))
    expect(deliver).toHaveBeenLastCalledWith(
      'ch-tg',
      expect.objectContaining({
        toolName: 'run_command',
        summary: 'Run tests',
        targetSummary: 'npm test',
      }),
    )

    wiring.onScheduleRunFinished(
      {
        runId: 'r1',
        taskId: 't1',
        status: 'failed',
        startedAt: 1,
        finishedAt: 3,
        scheduledFor: 1,
      },
      {
        taskId: 't1',
        title: 'Job',
        enabled: true,
        projectPath: '/p',
        permissionMode: 'auto',
        runCount: 0,
        spec: { kind: 'once', at: 1 },
        prompt: 'go',
        createdAt: 1,
        updatedAt: 1,
      },
    )
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'schedule.finished',
        summary: expect.any(String),
        ts: expect.any(Number),
      }),
    )

    void approvals.request('s1', 'run', {
      approvalId: 'ap-3',
      toolCallId: 'tc-3',
      runId: 'run',
      agent: { id: 'builtin.coder', version: 1 },
      tool: { name: 'x', category: 'execute', trust: 'builtin' },
      input: {},
      targets: {},
      kind: 'tool',
      reasonCode: 'ask',
      matchedRuleIds: [],
    })
    await new Promise((r) => setTimeout(r, 0))
    approvals.resolve({
      sessionId: 's1',
      approvalId: 'ap-3',
      decision: 'deny',
    })
    expect(remoteBroker.revokeApproval).toHaveBeenCalledWith('ap-3')
    wiring.stop()
  })
})
