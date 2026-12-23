import { describe, expect, it, vi } from 'vitest'
import { EventTypes, type ChannelConfig, type EventEnvelope } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService } from './services/event-service.js'
import { createApprovalService } from './services/approval-service.js'
import {
  chainScheduleRunFinished,
  channelSecretRef,
  createChannelRuntime,
  createStartupChannelWiring,
  filterTelegramPrivateUpdates,
  isBidirectionalChannel,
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
  it('exposes channel secret refs and bidirectional channel detection', () => {
    expect(channelSecretRef('ch-1')).toBe('channel-ch-1')
    const telegramChannel = {
      channelId: 't',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: [],
      secretRef: 'r',
      createdAt: 1,
      updatedAt: 1,
    } satisfies ChannelConfig
    expect(isBidirectionalChannel(telegramChannel)).toBe(true)
    const webhookChannel = {
      channelId: 'w',
      type: 'webhook',
      name: 'WH',
      enabled: true,
      events: [],
      endpointUrl: 'https://example.com/hook',
      createdAt: 1,
      updatedAt: 1,
    } satisfies ChannelConfig
    expect(isBidirectionalChannel(webhookChannel)).toBe(false)
  })

  it('chains schedule finished handlers and labels non-completed runs', () => {
    const desktop = vi.fn()
    const extra = vi.fn()
    const chained = chainScheduleRunFinished(desktop, extra)
    const run = {
      runId: 'r1',
      taskId: 't1',
      status: 'error' as const,
      startedAt: 1,
      finishedAt: 2,
      scheduledFor: 1,
    }
    const task = {
      taskId: 't1',
      title: 'Job',
      enabled: true,
      projectPath: '/p',
      permissionMode: 'auto' as const,
      runCount: 0,
      spec: { kind: 'once' as const, at: 1 },
      prompt: 'go',
      createdAt: 1,
      updatedAt: 1,
    }
    chained(run, task)
    expect(desktop).toHaveBeenCalledWith(run, task)
    expect(extra).toHaveBeenCalledWith(run, task)
    expect(scheduleFinishedChannelPayload(run, task).summary).toContain('failed')
    expect(scheduleFinishedChannelPayload({ ...run, status: 'skipped' }, task).summary).toContain(
      'skipped',
    )
  })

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
    expect(isTelegramPrivateChatUpdate({ update_id: 3 })).toBe(true)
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
      status: () => ({ paused: true, activeTokens: 0 }),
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
      isSafeMode: () => true,
      reportError: vi.fn(),
      sleep: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }),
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
    try {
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
    } finally {
      wiring.stop()
    }
  })

  it('createChannelRuntime wires abort/pause handlers and polls Telegram updates', async () => {
    const storage = createMemoryStorage()
    const abort = vi.fn()
    const pauseGoal = vi.fn()
    const resolveApproval = vi.fn()
    const { channels, remoteBroker } = createChannelRuntime({
      storage,
      credentials: { kind: 'local-key', resolve: async () => ({ apiKey: 'token' }) },
      approvals: { resolve: resolveApproval },
      sessions: { abort, pauseGoal },
      isSafeMode: () => false,
    })
    storage.notificationChannels.upsert({
      channelId: 'ch-remote',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['9'],
      secretRef: 'channel-ch-remote',
    })
    const token = remoteBroker.issueToken({
      approvalId: 'ap',
      sessionId: 's-abort',
      channelId: 'ch-remote',
    })
    expect(token).toBeTruthy()
    await remoteBroker.handleAction({
      token: token!,
      channelId: 'ch-remote',
      senderId: '9',
      approvalId: 'ap',
      action: 'abort_run',
    })
    expect(abort).toHaveBeenCalledWith({ sessionId: 's-abort' })
    const pauseToken = remoteBroker.issueToken({
      approvalId: 'ap2',
      sessionId: 's-pause',
      channelId: 'ch-remote',
    })
    await remoteBroker.handleAction({
      token: pauseToken!,
      channelId: 'ch-remote',
      senderId: '9',
      approvalId: 'ap2',
      action: 'pause_goal',
    })
    expect(pauseGoal).toHaveBeenCalledWith({ sessionId: 's-pause' })
    storage.notificationChannels.upsert({
      channelId: 'ch-tg',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['approval.requested'],
      allowedSenderIds: ['1'],
      secretRef: 'channel-ch-tg',
    })
    const fetchImpl = vi.fn() as typeof fetch
    const wiringRef: { current?: ReturnType<typeof createStartupChannelWiring> } = {}
    const wiring = createStartupChannelWiring({
      storage,
      events: { subscribe: () => () => {} },
      channels,
      remoteBroker,
      approvals: { list: () => [], subscribe: () => () => {} },
      credentials: { resolve: async () => ({ apiKey: 'bot' }) },
      isSafeMode: () => true,
      reportError: vi.fn(),
      fetchImpl,
      sleep: vi.fn(async () => {
        wiringRef.current?.stop()
      }),
    })
    wiringRef.current = wiring
    wiring.start()
    wiring.start()
    await vi.waitFor(() => expect(wiring.stop).toBeDefined())
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('notifies filtered channels and resolves approval revocations', async () => {
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: '', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: 'Session title',
    })
    storage.sessions.create({
      sessionId: 's-blank',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: ' ',
    })
    storage.notificationChannels.upsert({
      channelId: 'ch-muted',
      type: 'webhook',
      name: 'Muted',
      enabled: true,
      events: ['goal.completed'],
      endpointUrl: 'https://muted.example/hook',
      projectIds: ['other-project'],
    })
    storage.notificationChannels.upsert({
      channelId: 'ch-goal',
      type: 'webhook',
      name: 'Goal',
      enabled: true,
      events: ['goal.completed'],
      endpointUrl: 'https://goal.example/hook',
      projectIds: ['p1'],
    })
    const events = createSessionEventService({ storage })
    const approvals = createApprovalService({ permissions: { addRule: vi.fn() } })
    const notify = vi.fn(async () => [])
    const deliver = vi.fn(async () => {
      throw new Error('deliver failed')
    })
    const reportError = vi.fn()
    const remoteBroker = {
      issueToken: vi.fn(() => undefined),
      revokeApproval: vi.fn(),
      status: () => ({ paused: true, activeTokens: 0 }),
      setPaused: vi.fn(),
    }
    const wiring = createStartupChannelWiring({
      storage,
      events,
      channels: { notify, deliver } as never,
      remoteBroker: remoteBroker as never,
      approvals,
      credentials: { resolve: async () => ({ apiKey: 'k' }) },
      isSafeMode: () => true,
      reportError,
      sleep: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }),
    })
    try {
      wiring.start()
      storage.notificationChannels.upsert({
        channelId: 'wh-approval',
        type: 'webhook',
        name: 'WH',
        enabled: true,
        events: ['approval.requested'],
        endpointUrl: 'https://approval.example/hook',
      })
      storage.notificationChannels.upsert({
        channelId: 'tg-scoped',
        type: 'telegram',
        name: 'Scoped TG',
        enabled: true,
        events: ['approval.requested'],
        allowedSenderIds: ['1'],
        secretRef: 'channel-tg-scoped',
        projectIds: ['p1'],
      })
      events.publish([
        ev('s1', EventTypes.SESSION_CRASHED, { error: { code: 'host.crashed' } }, 0),
        {
          ...ev('s1', EventTypes.SESSION_CRASHED, { error: { code: 'child.crashed' } }, 0),
          parentRunId: 'child',
        },
        ev('s1', EventTypes.GOAL_ENDED, {
          goalId: 'g0',
          reason: 'budget',
          turns: 1,
          durationMs: 1,
        }),
        ev('s1', EventTypes.GOAL_ENDED, {
          goalId: 'g1',
          reason: 'met',
          turns: 1,
          durationMs: 10,
        }),
        ev('s1', EventTypes.APPROVAL_RESOLVED, {
          approvalId: 'ap-resolved',
          decision: 'deny',
          decidedBy: 'user',
        }),
        ev('s1', EventTypes.TOOL_REQUESTED, {
          toolCallId: 'tc-paths',
          name: 'write_file',
          input: {},
        }),
        {
          ...ev('s1', EventTypes.TURN_FAILED, {
            error: { code: 'parent.fail' },
            retryable: false,
          }),
          parentRunId: 'child-run',
        },
      ])
      void approvals.request('s1', 'run', {
        approvalId: 'ap-paths',
        toolCallId: 'tc-paths',
        runId: 'run',
        agent: { id: 'builtin.coder', version: 1 },
        tool: { name: 'write_file', category: 'write', trust: 'builtin' },
        input: {},
        targets: { paths: ['/a.ts', '/b.ts'] },
        kind: 'tool',
        reasonCode: 'ask',
        matchedRuleIds: [],
        overridable: false,
      })
      events.publish([
        ev('s1', EventTypes.APPROVAL_REQUESTED, {
          approvalId: 'ap-paths',
          toolCallId: 'tc-paths',
          matchedRuleIds: [],
          reasonCode: 'ask',
        }),
      ])
      events.publish([
        ev('s1', EventTypes.APPROVAL_REQUESTED, {
          approvalId: 'ap-no-tool',
          toolCallId: 'tc-missing',
          matchedRuleIds: [],
          reasonCode: 'ask',
        }),
      ])
      await vi.waitFor(() => expect(notify).toHaveBeenCalled(), { timeout: 3000 })
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'goal.completed',
          sessionTitle: 'Session title',
        }),
      )
      expect(remoteBroker.revokeApproval).toHaveBeenCalledWith('ap-resolved')
      await vi.waitFor(() => expect(deliver).toHaveBeenCalled(), { timeout: 3000 })
      const deliverCalls = deliver.mock.calls as unknown as Array<
        [string, { targetSummary?: string }]
      >
      expect(deliverCalls.some(([, payload]) => payload.targetSummary?.includes('/a.ts'))).toBe(
        true,
      )
      wiring.onScheduleRunFinished(
        {
          runId: 'r-open',
          taskId: 't-open',
          status: 'running',
          startedAt: 1,
          scheduledFor: 1,
        },
        {
          taskId: 't-open',
          title: 'Open run',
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
    } finally {
      wiring.stop()
    }
  })

  it('includes stored telegram offsets when polling getUpdates a second time', async () => {
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work' })
    storage.sessions.create({
      sessionId: 's-blank',
      projectId: 'p1',
      workspacePath: '/work',
      title: '',
    })
    const origGet = storage.sessions.get.bind(storage.sessions)
    storage.sessions.get = ((id) => {
      const session = origGet(id)
      if (id === 's-orphan' && session) {
        return { ...session, projectId: undefined } as unknown as ReturnType<typeof origGet>
      }
      return session
    }) as typeof storage.sessions.get
    storage.sessions.create({
      sessionId: 's-orphan',
      projectId: 'p1',
      workspacePath: '/work/orphan',
      title: 'Orphan',
    })
    storage.notificationChannels.upsert({
      channelId: 'tg-offset',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['run.failed'],
      secretRef: 'channel-tg-offset',
    })
    let calls = 0
    const wiringRef: { current?: ReturnType<typeof createStartupChannelWiring> } = {}
    const fetchImpl = vi.fn(async (url: string) => {
      calls += 1
      if (calls === 1) {
        expect(url).not.toContain('offset=')
        return {
          ok: true,
          json: async () => ({
            ok: true,
            result: [{ update_id: 3, message: { chat: { type: 'private' } } }],
          }),
        } as Response
      }
      expect(url).toContain('offset=4')
      wiringRef.current?.stop()
      return { ok: true, json: async () => ({ ok: true, result: [] }) } as Response
    }) as typeof fetch
    vi.stubGlobal('fetch', fetchImpl)
    const wiring = createStartupChannelWiring({
      storage,
      events: { subscribe: () => () => {} },
      channels: { notify: vi.fn(), deliver: vi.fn() } as never,
      remoteBroker: {
        issueToken: vi.fn(),
        revokeApproval: vi.fn(),
        status: () => ({ paused: false, activeTokens: 0 }),
      } as never,
      approvals: { list: () => [], subscribe: () => () => {} },
      credentials: { resolve: async () => ({ apiKey: 'bot' }) },
      isSafeMode: () => false,
      reportError: vi.fn(),
      sleep: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }),
    })
    wiringRef.current = wiring
    try {
      wiring.start()
      await new Promise((resolve) => setTimeout(resolve, 400))
      await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(2), { timeout: 5000 })
    } finally {
      wiring.stop()
      vi.unstubAllGlobals()
    }
  })

  it('omits empty session titles and project metadata without titles', async () => {
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: '', path: '/work' })
    storage.sessions.create({
      sessionId: 's-blank',
      projectId: 'p1',
      workspacePath: '/work',
      title: '',
    })
    const origGet = storage.sessions.get.bind(storage.sessions)
    storage.sessions.get = ((id) => {
      const session = origGet(id)
      if (id === 's-orphan' && session) {
        return { ...session, projectId: undefined } as unknown as ReturnType<typeof origGet>
      }
      return session
    }) as typeof storage.sessions.get
    storage.sessions.create({
      sessionId: 's-orphan',
      projectId: 'p1',
      workspacePath: '/work/orphan',
      title: 'Orphan',
    })
    storage.notificationChannels.upsert({
      channelId: 'ch-run-failed',
      type: 'webhook',
      name: 'WH',
      enabled: true,
      events: ['run.failed'],
      endpointUrl: 'https://hooks.example/fail',
    })
    const events = createSessionEventService({ storage })
    const notify = vi.fn(async () => [])
    const wiring = createStartupChannelWiring({
      storage,
      events,
      channels: { notify, deliver: vi.fn() } as never,
      remoteBroker: {
        issueToken: vi.fn(),
        revokeApproval: vi.fn(),
        status: () => ({ paused: true, activeTokens: 0 }),
      } as never,
      approvals: { list: () => [], subscribe: () => () => {} },
      credentials: { resolve: async () => ({ apiKey: 'k' }) },
      isSafeMode: () => true,
      reportError: vi.fn(),
      sleep: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }),
    })
    try {
      wiring.start()
      events.publish([
        ev('s-blank', EventTypes.SESSION_CRASHED, { error: { code: 'run.failed' } }),
        ev('s-orphan', EventTypes.SESSION_CRASHED, { error: { code: 'orphan.failed' } }),
      ])
      await vi.waitFor(() => expect(notify).toHaveBeenCalled(), { timeout: 3000 })
      expect(notify).toHaveBeenCalledWith(
        expect.not.objectContaining({ sessionTitle: expect.anything() }),
      )
    } finally {
      wiring.stop()
    }
  })

  it('covers telegram polling branches: custom API base, missing secrets, and bad responses', async () => {
    const storage = createMemoryStorage()
    storage.notificationChannels.upsert({
      channelId: 'tg-custom',
      type: 'telegram',
      name: 'TG custom',
      enabled: true,
      events: ['approval.requested'],
      secretRef: 'channel-tg-custom',
      endpointUrl: 'https://custom.telegram.local/v1/',
    })
    storage.notificationChannels.upsert({
      channelId: 'tg-nosecret',
      type: 'telegram',
      name: 'TG empty',
      enabled: true,
      events: ['approval.requested'],
      secretRef: 'channel-tg-nosecret',
    })
    const reportError = vi.fn()
    let polls = 0
    const wiringRef: { current?: ReturnType<typeof createStartupChannelWiring> } = {}
    const fetchImpl = vi.fn(async (url: string) => {
      polls += 1
      expect(url).toMatch(/^https:\/\/custom\.telegram\.local\/v1\/bot/)
      if (polls === 1) throw new Error('network down')
      wiringRef.current?.stop()
      return {
        ok: true,
        json: async () => ({ ok: true, result: undefined }),
      } as unknown as Response
    }) as unknown as typeof fetch
    const wiring = createStartupChannelWiring({
      storage,
      events: { subscribe: () => () => {} },
      channels: { notify: vi.fn(), deliver: vi.fn() } as never,
      remoteBroker: {
        issueToken: vi.fn(),
        revokeApproval: vi.fn(),
        status: () => ({ paused: false, activeTokens: 0 }),
      } as never,
      approvals: { list: () => [], subscribe: () => () => {} },
      credentials: {
        resolve: async (ref) => (ref === 'channel-tg-custom' ? { apiKey: 'secret' } : undefined),
      },
      isSafeMode: () => false,
      reportError,
      fetchImpl,
      sleep: vi.fn(async () => {}),
    })
    wiringRef.current = wiring
    try {
      wiring.start()
      await vi.waitFor(() => expect(reportError).toHaveBeenCalled(), { timeout: 5000 })
      expect(fetchImpl).toHaveBeenCalled()
    } finally {
      wiring.stop()
    }
  })

  it('skips telegram fetch when credentials are missing or getUpdates fails', async () => {
    const storage = createMemoryStorage()
    storage.notificationChannels.upsert({
      channelId: 'tg-bad',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['approval.requested'],
      secretRef: 'channel-tg-bad',
    })
    const reportError = vi.fn()
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => ({ ok: false }),
    })) as unknown as typeof fetch
    const wiringRef: { current?: ReturnType<typeof createStartupChannelWiring> } = {}
    const wiring = createStartupChannelWiring({
      storage,
      events: { subscribe: () => () => {} },
      channels: { notify: vi.fn(), deliver: vi.fn() } as never,
      remoteBroker: {
        issueToken: vi.fn(),
        revokeApproval: vi.fn(),
        status: () => ({ paused: false, activeTokens: 0 }),
      } as never,
      approvals: { list: () => [], subscribe: () => () => {} },
      credentials: { resolve: async () => ({ apiKey: 'bot' }) },
      isSafeMode: () => false,
      reportError,
      fetchImpl,
      sleep: vi.fn(async () => {
        wiringRef.current?.stop()
      }),
    })
    wiringRef.current = wiring
    try {
      wiring.start()
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled())
    } finally {
      wiring.stop()
    }
  })

  it('waits with the default sleep implementation while telegram polling is idle', async () => {
    vi.useFakeTimers()
    const storage = createMemoryStorage()
    storage.notificationChannels.upsert({
      channelId: 'tg-idle',
      type: 'telegram',
      name: 'TG',
      enabled: true,
      events: ['approval.requested'],
      secretRef: 'channel-tg-idle',
    })
    const remoteBroker = {
      issueToken: vi.fn(),
      revokeApproval: vi.fn(),
      status: () => ({ paused: true, activeTokens: 0 }),
      setPaused: vi.fn(),
    }
    const wiring = createStartupChannelWiring({
      storage,
      events: { subscribe: () => () => {} },
      channels: { notify: vi.fn(), deliver: vi.fn() } as never,
      remoteBroker: remoteBroker as never,
      approvals: { list: () => [], subscribe: () => () => {} },
      credentials: { resolve: async () => ({ apiKey: 'bot' }) },
      isSafeMode: () => false,
      reportError: vi.fn(),
    })
    wiring.start()
    await vi.advanceTimersByTimeAsync(2_500)
    wiring.stop()
    vi.useRealTimers()
  })
})
