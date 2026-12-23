import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RpcError,
  createEndpoint,
  HostForMain,
  MainForHost,
  PROTOCOL_VERSION,
  type EventEnvelope,
  type PermissionMode,
  type HookConfig,
  type RunSnapshotInput,
  type RpcChannel,
  type UnsequencedEvent,
} from '@cairn/protocol'
import { BUILTIN_CODER, BUILTIN_CODER_ID } from '@cairn/core'
import { createMemoryStorage } from '@cairn/storage'
import { createSessionEventService, type SessionEventService } from './event-service.js'
import type { HostProcess } from './host-process.js'
import {
  createHostSupervisor,
  type HostInit,
  type HostSupervisorOptions,
} from './host-supervisor.js'

function channelPair(): [RpcChannel, RpcChannel] {
  const listeners: [Set<(m: unknown) => void>, Set<(m: unknown) => void>] = [new Set(), new Set()]
  const make = (self: 0 | 1): RpcChannel => ({
    post(message) {
      const copy = structuredClone(message)
      queueMicrotask(() => listeners[self === 0 ? 1 : 0].forEach((l) => l(copy)))
    },
    onMessage(listener) {
      listeners[self].add(listener)
      return () => listeners[self].delete(listener)
    },
  })
  return [make(0), make(1)]
}

interface FakeHostBehavior {
  /** 不回应握手（模拟启动卡住）。 */
  silent?: boolean
  initFails?: boolean
  /** 心跳不回应（模拟卡死）。 */
  hangHeartbeat?: () => boolean
  /** 收到 host.shutdown 后不退出。 */
  ignoreShutdown?: boolean
}

/** 内存中的假宿主：真实的协议端点 + 可控的进程退出。 */
function fakeHost(behavior: FakeHostBehavior = {}) {
  const [mainSide, hostSide] = channelPair()
  const exitListeners: ((code: number) => void)[] = []
  let alive = true
  const exit = (code: number) => {
    if (!alive) return
    alive = false
    exitListeners.forEach((l) => l(code))
  }
  const proc: HostProcess = {
    channel: mainSide,
    pid: 4242,
    kill: vi.fn(() => exit(-1)),
    onExit: (l) => exitListeners.push(l),
  }
  const calls: string[] = []
  const inits: unknown[] = []
  const host = behavior.silent
    ? undefined
    : createEndpoint(hostSide, { local: HostForMain, remote: MainForHost })
  host?.handle('host.init', (params) => {
    calls.push('init')
    inits.push(params)
    if (behavior.initFails) throw new Error('bad init')
    return {}
  })
  host?.handle('host.prompt', ({ messageId }) => {
    calls.push(`prompt:${messageId}`)
    return {}
  })
  host?.handle('host.abort', ({ reason }) => {
    calls.push(`abort:${reason}`)
    return {}
  })
  host?.handle('host.heartbeat', () => {
    calls.push('heartbeat')
    return behavior.hangHeartbeat?.() ? new Promise<never>(() => {}) : { ts: 1 }
  })
  host?.handle('host.shutdown', () => {
    calls.push('shutdown')
    if (!behavior.ignoreShutdown) queueMicrotask(() => exit(0))
    return {}
  })
  const emit = (event: UnsequencedEvent) => host?.emit('host.event', { event })
  return { proc, calls, inits, exit, emit, endpoint: host, isAlive: () => alive }
}

const init: HostInit = {
  sessionId: 's1',
  runId: 'r1',
  workspacePath: '/work',
  agent: { id: 'default', version: 1 },
  model: { providerId: 'fake', modelId: 'fake-1' },
  mode: 'interactive',
  limits: { maxStepsPerTurn: 10, maxTurnDurationMs: 60_000, maxConsecutiveToolErrors: 3 },
  history: [],
}

let service: SessionEventService
let published: EventEnvelope[]

function setup(host: ReturnType<typeof fakeHost>, extra: Partial<HostSupervisorOptions> = {}) {
  const storage = createMemoryStorage({ now: () => 1 })
  storage.projects.create({ projectId: 'p1', name: 'demo', path: '/work' })
  storage.sessions.create({ sessionId: 's1', projectId: 'p1', workspacePath: '/work', title: '' })
  service = createSessionEventService({ storage })
  published = []
  service.subscribe((_id, events) => published.push(...events))
  const onError = vi.fn()
  const supervisor = createHostSupervisor({
    spawn: () => host.proc,
    events: service,
    now: () => 99,
    onError,
    ...extra,
  })
  return { supervisor, onError, storage }
}

const crashes = () =>
  published.filter((e) => e.type === 'session.crashed').map((e) => e.payload as unknown)

const userEvent = (sessionId: string): UnsequencedEvent => ({
  v: 1,
  sessionId,
  runId: 'r1',
  ts: 5,
  type: 'message.user',
  payload: { messageId: 'm1', content: [{ type: 'text', text: 'hi' }] },
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('changes.record（M1-08b）', () => {
  const change = {
    path: 'a.txt',
    kind: 'create' as const,
    after: '',
    hunks: [],
    added: 0,
    removed: 0,
  }

  it('交给改动服务，会话与运行由宿主确定', async () => {
    const host = fakeHost()
    const recordChange = vi.fn(async () => ({ changeId: 'ch1' }))
    const { supervisor } = setup(host, { recordChange })
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('changes.record', change)).resolves.toEqual({
      changeId: 'ch1',
    })
    expect(recordChange).toHaveBeenCalledWith('s1', 'r1', change)
  })

  it('没有改动服务时报 run.unsupported', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('changes.record', change)).rejects.toMatchObject({
      code: 'run.unsupported',
    })
  })
})

describe('host.snapshot（M4-04）', () => {
  const snapshot: RunSnapshotInput = {
    runId: 'r1',
    agent: { id: 'builtin.coder', version: 1 },
    model: { providerId: 'fake', modelId: 'fake-1' },
    tokens: 5,
    systemPrompt: [{ title: 'Base', text: 'hello', tokens: 1 }],
    skills: [],
    tools: [],
    history: { messages: 0, tokens: 0, preview: [] },
  }

  it('passes the session and snapshot to the inspect service', async () => {
    const host = fakeHost()
    const recordSnapshot = vi.fn()
    const { supervisor } = setup(host, { recordSnapshot })
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('host.snapshot', snapshot)).resolves.toEqual({})
    expect(recordSnapshot).toHaveBeenCalledWith('s1', snapshot)
  })

  it('reports run.unsupported when no inspect service is configured', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('host.snapshot', snapshot)).rejects.toMatchObject({
      code: 'run.unsupported',
    })
  })
})

describe('委派目标解析（M4-02）', () => {
  const definition = {
    id: 'builtin.reviewer',
    version: 1,
    source: 'builtin' as const,
    status: 'published' as const,
    name: { 'en-US': 'Reviewer' },
    description: { 'en-US': 'Reviews' },
    instructions: '',
    model: { mode: 'inherit' as const },
    tools: { allow: ['*'] },
    skills: { allow: [] },
    permissions: 'read-only' as const,
    limits: {},
    context: { includeProjectInstructions: true, compaction: 'auto' as const },
    memory: { scopes: [], write: 'never' as const },
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: 1 as const,
  }

  it('返回已发布定义、模型与权限规则', async () => {
    const host = fakeHost()
    const resolveDelegation = vi.fn(async () => ({
      definition,
      model: { providerId: 'fake', modelId: 'fake-1' },
      permissionRules: [],
      skills: [],
      mcpTools: [],
      workspace: 'shared' as const,
    }))
    const { supervisor } = setup(host, { resolveDelegation })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.delegate', { agent: 'builtin.reviewer' }),
    ).resolves.toMatchObject({ definition, workspace: 'shared' })
    expect(resolveDelegation).toHaveBeenCalledWith('s1', 'builtin.reviewer')
  })

  it('目标不存在时报 delegation.agent_not_published', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, { resolveDelegation: () => undefined })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.delegate', { agent: 'missing' }),
    ).rejects.toMatchObject({ code: 'delegation.agent_not_published' })
  })

  it('没有解析器时报 run.unsupported；目标列表默认为空', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.delegate', { agent: 'builtin.reviewer' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
    await expect(
      host.endpoint!.request('host.delegate.targets', { agents: ['builtin.reviewer'] }),
    ).resolves.toEqual({ targets: [] })
  })

  it('返回当前运行的委派策略（M13-05）', async () => {
    const host = fakeHost()
    const policy = {
      enabled: true,
      allowedAgents: ['builtin.reviewer', 'project:p1:reviewer'],
      maxDepth: 1,
      maxChildrenPerTurn: 2,
      maxParallel: 2,
      defaultWorkspace: 'shared' as const,
      mergeReview: 'parent-then-user' as const,
    }
    const { supervisor } = setup(host, {
      resolveDelegationPolicy: () => policy,
    })
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('host.delegation.policy', {})).resolves.toEqual({
      policy,
    })
  })

  it('返回工具说明用的目标名称与描述', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, {
      resolveDelegateTargets: () => [
        {
          id: 'builtin.reviewer',
          name: 'Reviewer',
          description: 'Reviews',
          permissions: 'read-only' as const,
        },
      ],
    })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.delegate.targets', { agents: ['builtin.reviewer'] }),
    ).resolves.toEqual({
      targets: [
        {
          id: 'builtin.reviewer',
          name: 'Reviewer',
          description: 'Reviews',
          permissions: 'read-only',
        },
      ],
    })
  })
})

describe('host.changeset.create（M4-09）', () => {
  it('把请求交给主进程的改动集服务', async () => {
    const host = fakeHost()
    const createChangeSet = vi.fn(async () => ({
      changeSetId: 'cs-1',
      files: [{ path: 'src/a.ts', added: 2, removed: 1 }],
    }))
    const { supervisor } = setup(host, { createChangeSet })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.changeset.create', { runId: 'id-child', parentRunId: 'r1' }),
    ).resolves.toEqual({
      changeSetId: 'cs-1',
      files: [{ path: 'src/a.ts', added: 2, removed: 1 }],
    })
    expect(createChangeSet).toHaveBeenCalledWith('s1', { runId: 'id-child', parentRunId: 'r1' })
  })

  it('没有改动集服务时报 run.unsupported', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.changeset.create', { runId: 'id-child' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })
})

describe('host.command.start（M4-14）', () => {
  it('starts a command for the connected session', async () => {
    const host = fakeHost()
    const startCommand = vi.fn(
      async (_sessionId: string, input: { runId: string; command: string; cwd: string }) => ({
        commandId: 'cmd-1',
        sessionId: 's1',
        runId: input.runId,
        command: input.command,
        cwd: input.cwd,
        startedAt: 1,
        status: 'running' as const,
      }),
    )
    const { supervisor } = setup(host, { startCommand })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.command.start', {
        runId: 'r1',
        command: 'npm run dev',
        cwd: '/work',
        timeoutSeconds: 60,
      }),
    ).resolves.toMatchObject({ commandId: 'cmd-1', sessionId: 's1' })
    expect(startCommand).toHaveBeenCalledWith('s1', {
      runId: 'r1',
      command: 'npm run dev',
      cwd: '/work',
      timeoutSeconds: 60,
    })
  })

  it('reports run.unsupported without the service', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.command.start', { runId: 'r1', command: 'x', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })
})

describe('host.scopedRules（M16-01）', () => {
  it('returns scoped rule text for the active session when configured', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, {
      loadScopedRules: (sessionId) => (sessionId === 's1' ? 'plugin rules block' : undefined),
    })
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('host.scopedRules', {})).resolves.toEqual({
      text: 'plugin rules block',
    })
  })
})

describe('MCP 工具（M3-09）', () => {
  const tool = {
    name: 'mcp_fixture_echo',
    description: 'Echo',
    inputSchema: { type: 'object' as const, properties: {} },
    serverId: 'fixture',
    originalName: 'echo',
    category: 'network' as const,
  }

  it('把工具定义交给宿主，没有工具时省略字段', async () => {
    const empty = fakeHost()
    const emptySetup = setup(empty, { resolveMcpTools: () => [] })
    await emptySetup.supervisor.startHost(init)
    expect(empty.inits[0]).not.toHaveProperty('mcpTools')

    const host = fakeHost()
    const { supervisor } = setup(host, { resolveMcpTools: () => [tool] })
    await supervisor.startHost(init)
    expect(host.inits[0]).toMatchObject({ mcpTools: [tool] })
  })

  it('调用时回到主进程，没有服务时报 run.unsupported', async () => {
    const host = fakeHost()
    const callMcpTool = vi.fn(async () => ({ text: 'ok', isError: false }))
    const { supervisor } = setup(host, { callMcpTool })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.mcp.call', {
        serverId: 'fixture',
        toolName: 'echo',
        input: {},
        maxOutputTokens: 100,
      }),
    ).resolves.toEqual({ text: 'ok', isError: false })
    expect(callMcpTool).toHaveBeenCalledWith('s1', 'fixture', 'echo', {}, 100)

    const unsupported = fakeHost()
    const plain = setup(unsupported)
    await plain.supervisor.startHost(init)
    await expect(
      unsupported.endpoint!.request('host.mcp.call', {
        serverId: 'fixture',
        toolName: 'echo',
        input: {},
      }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })
})

describe('refreshPermissions（M1-11b）', () => {
  it('重新汇总规则并交给运行中的宿主', async () => {
    const host = fakeHost()
    const updates: unknown[] = []
    host.endpoint!.handle('host.permissions.update', (params) => {
      updates.push(params)
      return {}
    })
    let mode = 'ask'
    const rule = (id: string) => ({
      id,
      scope: 'global' as const,
      effect: 'deny' as const,
      match: {},
      source: 'user' as const,
    })
    const { supervisor } = setup(host, { resolvePermissionRules: () => [rule(mode)] })
    const handle = await supervisor.startHost(init)
    mode = 'auto'
    await handle.refreshPermissions()
    expect(updates).toEqual([{ rules: [rule('auto')] }])
    await handle.stop()
    await handle.refreshPermissions()
    expect(updates).toHaveLength(1)
  })

  it('没有规则来源时什么也不做', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    const handle = await supervisor.startHost(init)
    await expect(handle.refreshPermissions()).resolves.toBeUndefined()
  })

  it('切换模式时把权限模式一并下发', async () => {
    const host = fakeHost()
    const updates: unknown[] = []
    host.endpoint!.handle('host.permissions.update', (params) => {
      updates.push(params)
      return {}
    })
    let permissionMode: PermissionMode = 'ask'
    const { supervisor } = setup(host, {
      resolvePermissionRules: () => [],
      resolvePermissionMode: () => permissionMode,
    })
    const handle = await supervisor.startHost(init)
    permissionMode = 'full-access'
    await handle.refreshPermissions()
    expect(updates).toEqual([{ rules: [], permissionMode: 'full-access' }])
    await handle.stop()
  })
})

describe('refreshHooks', () => {
  it('reloads hook configs on a running host', async () => {
    const host = fakeHost()
    const reloads: unknown[] = []
    host.endpoint!.handle('host.hooks.reload', (params) => {
      reloads.push(params)
      return {}
    })
    const hooks: HookConfig[] = [{ event: 'afterToolCall', command: 'pnpm format' }]
    let resolved: HookConfig[] = hooks
    const resolveHooks = vi.fn(() => resolved)
    const { supervisor } = setup(host, { resolveHooks })
    const handle = await supervisor.startHost(init)
    resolved = [{ event: 'beforeTurn', command: 'echo go' }]
    await handle.refreshHooks()
    expect(reloads).toEqual([{ hooks: resolved }])
    await handle.stop()
    await handle.refreshHooks()
    expect(reloads).toHaveLength(1)
  })

  it('does nothing without a hook resolver', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    const handle = await supervisor.startHost(init)
    await expect(handle.refreshHooks()).resolves.toBeUndefined()
  })
})

describe('host.approval.request（M1-11a）', () => {
  const request = {
    approvalId: 'a1',
    toolCallId: 'c1',
    runId: 'r1',
    agent: { id: 'builtin.coder', version: 1 },
    tool: { name: 'run_command', category: 'execute' as const, trust: 'builtin' as const },
    input: { command: 'npm test' },
    targets: { command: 'npm test' },
    kind: 'tool' as const,
    reasonCode: 'permission.category_default',
    matchedRuleIds: [],
  }

  it('交给审批服务，会话与运行由宿主确定', async () => {
    const host = fakeHost()
    const requestApproval = vi.fn(async () => ({ decision: 'allow_once' as const }))
    const cancelApproval = vi.fn()
    const { supervisor } = setup(host, { requestApproval, cancelApproval })
    await supervisor.startHost(init)
    await expect(
      host.endpoint!.request('host.approval.request', request, { timeoutMs: 0 }),
    ).resolves.toEqual({ decision: 'allow_once' })
    expect(requestApproval).toHaveBeenCalledWith('s1', 'r1', request)
    // 已结束的审批：之后的取消不再转交
    host.endpoint!.emit('host.approval.cancelled', { approvalId: 'a1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(cancelApproval).not.toHaveBeenCalled()
  })

  it('宿主崩溃时取消未决审批，补写 approval.resolved 再写 session.crashed', async () => {
    const host = fakeHost()
    const requestApproval = vi.fn(() => new Promise<never>(() => {}))
    const cancelApproval = vi.fn()
    const { supervisor } = setup(host, { requestApproval, cancelApproval })
    await supervisor.startHost(init)
    void host.endpoint!.request('host.approval.request', request, { timeoutMs: 0 }).catch(() => {})
    void host
      .endpoint!.request(
        'host.approval.request',
        { ...request, approvalId: 'a2' },
        { timeoutMs: 0 },
      )
      .catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    host.endpoint!.emit('host.approval.cancelled', { approvalId: 'a2' })
    await vi.advanceTimersByTimeAsync(0)
    expect(cancelApproval.mock.calls).toEqual([['s1', 'a2']])
    // 先于请求到达的取消：请求随即以 approval.cancelled 结束，不交给审批服务
    host.endpoint!.emit('host.approval.cancelled', { approvalId: 'a3' })
    await expect(
      host.endpoint!.request(
        'host.approval.request',
        { ...request, approvalId: 'a3' },
        { timeoutMs: 0 },
      ),
    ).rejects.toMatchObject({ code: 'approval.cancelled' })
    expect(requestApproval).toHaveBeenCalledTimes(2)
    host.exit(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(cancelApproval.mock.calls).toEqual([
      ['s1', 'a2'],
      ['s1', 'a1'],
    ])
    expect(published.map((e) => e.type)).toEqual(['approval.resolved', 'session.crashed'])
    expect(published[0]!.payload).toEqual({
      approvalId: 'a1',
      decision: 'cancelled',
      decidedBy: 'system',
    })
  })

  it('停止的宿主只取消审批，不写事件', async () => {
    const host = fakeHost()
    const cancelApproval = vi.fn()
    const { supervisor } = setup(host, {
      requestApproval: () => new Promise<never>(() => {}),
      cancelApproval,
    })
    const handle = await supervisor.startHost(init)
    void host.endpoint!.request('host.approval.request', request, { timeoutMs: 0 }).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    await handle.stop()
    expect(cancelApproval).toHaveBeenCalledWith('s1', 'a1')
    expect(published).toEqual([])
  })

  it('没有审批服务时报 run.unsupported', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    await supervisor.startHost(init)
    await expect(host.endpoint!.request('host.approval.request', request)).rejects.toMatchObject({
      code: 'run.unsupported',
    })
    host.endpoint!.emit('host.approval.cancelled', { approvalId: 'a1' })
    await vi.advanceTimersByTimeAsync(0)
  })
})

describe('startHost', () => {
  it('ensures the session workspace before spawning the host', async () => {
    const host = fakeHost()
    const ensureWorkspace = vi.fn(async () => undefined)
    const { supervisor } = setup(host, { ensureWorkspace })
    const handle = await supervisor.startHost(init)
    expect(ensureWorkspace).toHaveBeenCalledWith('s1')
    expect(host.calls).toContain('init')
    await handle.stop()
  })

  it('records a crash and does not spawn when workspace restoration fails', async () => {
    const host = fakeHost()
    const spawn = vi.fn(() => host.proc)
    const ensureWorkspace = vi.fn(async () => {
      throw new RpcError('workspace.snapshot_missing', { sessionId: 's1' })
    })
    const { supervisor, onError } = setup(host, { ensureWorkspace, spawn })
    await expect(supervisor.startHost(init)).rejects.toMatchObject({
      code: 'workspace.snapshot_missing',
    })
    expect(spawn).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(crashes()).toEqual([
      { error: { code: 'workspace.snapshot_missing', params: { sessionId: 's1' } } },
    ])
  })

  it('handshakes, initializes and forwards host events to the event service', async () => {
    const host = fakeHost()
    const { supervisor, onError } = setup(host)
    const handle = await supervisor.startHost(init)
    expect(handle.state()).toBe('running')
    expect(handle.pid).toBe(4242)
    expect(host.calls).toEqual(['init'])

    host.emit(userEvent('s1'))
    host.emit(userEvent('other'))
    await vi.advanceTimersByTimeAsync(0)
    expect(published.map((e) => [e.type, e.seq])).toEqual([['message.user', 1]])
    expect(onError).toHaveBeenCalledTimes(1)

    await handle.prompt({ messageId: 'm1', content: [{ type: 'text', text: 'hi' }] })
    await handle.abort('user')
    expect(host.calls).toEqual(['init', 'prompt:m1', 'abort:user'])
  })

  it('resolves the credential for the model and passes it only in host.init', async () => {
    const host = fakeHost()
    const resolveCredential = vi.fn(async () => ({ apiKey: 'secret-key-value' }))
    const { supervisor } = setup(host, { resolveCredential })
    await supervisor.startHost(init)
    expect(resolveCredential).toHaveBeenCalledWith(init.model)
    expect(host.inits).toEqual([{ ...init, credential: { apiKey: 'secret-key-value' } }])

    const other = fakeHost()
    const { supervisor: none } = setup(other, { resolveCredential: async () => undefined })
    await none.startHost(init)
    expect(other.inits).toEqual([init])
  })

  it('records host.start_failed with the cause when the credential cannot be resolved', async () => {
    const host = fakeHost()
    const { supervisor, onError } = setup(host, {
      resolveCredential: () => Promise.reject(new RpcError('credentials.decrypt_failed')),
    })
    await expect(supervisor.startHost(init)).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(crashes()).toEqual([
      { error: { code: 'host.start_failed', params: { cause: 'credentials.decrypt_failed' } } },
    ])
    expect(host.inits).toEqual([])
    expect(onError).toHaveBeenCalled()
  })

  it('passes the model config from resolveModelConfig in host.init', async () => {
    const host = fakeHost()
    const modelConfig = {
      kind: 'gemini' as const,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      profile: {
        id: 'gemini-flash-latest',
        contextWindow: 1_048_576,
        maxOutputTokens: 65_536,
        supportsTools: true,
        supportsParallelToolCalls: true,
        supportsReasoning: true,
      },
    }
    const resolveModelConfig = vi.fn(() => modelConfig)
    const { supervisor } = setup(host, { resolveModelConfig })
    await supervisor.startHost(init)
    expect(resolveModelConfig).toHaveBeenCalledWith(init.model, init.sessionId)
    expect(host.inits).toEqual([{ ...init, modelConfig }])
  })

  it('records host.start_failed when the model is no longer configured', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, {
      resolveModelConfig: () => {
        throw new RpcError('session.unknown_model')
      },
    })
    await expect(supervisor.startHost(init)).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(crashes()).toEqual([
      { error: { code: 'host.start_failed', params: { cause: 'session.unknown_model' } } },
    ])
    expect(host.inits).toEqual([])
  })

  it('passes the session permission rules in host.init', async () => {
    const host = fakeHost()
    const permissionRules = [
      {
        id: 'r1',
        scope: 'session' as const,
        effect: 'allow' as const,
        match: { tool: 'run_command', command: ['npm test'] },
        source: 'approval' as const,
      },
    ]
    const resolvePermissionRules = vi.fn(() => permissionRules)
    const { supervisor } = setup(host, { resolvePermissionRules })
    await supervisor.startHost(init)
    expect(resolvePermissionRules).toHaveBeenCalledWith(init.sessionId, init.agent)
    expect(host.inits).toEqual([{ ...init, permissionRules }])
  })

  it('passes the permission mode in host.init (ADR-0048)', async () => {
    const host = fakeHost()
    const resolvePermissionMode = vi.fn(() => 'full-access' as const)
    const { supervisor } = setup(host, { resolvePermissionMode })
    await supervisor.startHost(init)
    expect(resolvePermissionMode).toHaveBeenCalled()
    expect(host.inits).toEqual([{ ...init, permissionMode: 'full-access' }])
  })

  it('passes the checkpoint location in host.init (M1-12b)', async () => {
    const host = fakeHost()
    const checkpoints = { gitDir: '/data/checkpoints/p1.git', ref: 'refs/cairn/sessions/s1' }
    const resolveCheckpoints = vi.fn(() => checkpoints)
    const { supervisor } = setup(host, { resolveCheckpoints })
    await supervisor.startHost(init)
    expect(resolveCheckpoints).toHaveBeenCalledWith(init.sessionId)
    expect(host.inits).toEqual([{ ...init, checkpoints }])
  })

  it('passes secondary folders and their checkpoint locations in host.init', async () => {
    const host = fakeHost()
    const secondary = [
      { path: '/work/extra', gitDir: '/data/extra.git', ref: 'refs/cairn/sessions/s1' },
    ]
    const checkpoints = { gitDir: '/data/p1.git', ref: 'refs/cairn/sessions/s1', secondary }
    const resolveSecondaryRoots = vi.fn(() => ['/work/extra'])
    const { supervisor } = setup(host, {
      resolveCheckpoints: () => checkpoints,
      resolveSecondaryRoots,
    })
    await supervisor.startHost(init)
    expect(resolveSecondaryRoots).toHaveBeenCalledWith(init.sessionId)
    expect(host.inits).toEqual([{ ...init, checkpoints, secondaryRoots: ['/work/extra'] }])

    const plainHost = fakeHost()
    const plainCheckpoints = { gitDir: '/data/p1.git', ref: 'refs/cairn/sessions/s1' }
    await setup(plainHost, {
      resolveCheckpoints: () => plainCheckpoints,
      resolveSecondaryRoots: () => [],
    }).supervisor.startHost(init)
    expect(plainHost.inits).toEqual([{ ...init, checkpoints: plainCheckpoints }])
  })

  it('passes hooks, safe mode and instructions in host.init', async () => {
    const host = fakeHost()
    const hooks = [{ event: 'beforeToolCall' as const, command: 'echo' }]
    const { supervisor } = setup(host, {
      resolveHooks: () => hooks,
      resolveSafeMode: () => true,
      resolveInstructions: () => 'Use pnpm.',
    })
    await supervisor.startHost(init)
    expect(host.inits[0]).toMatchObject({ hooks, safeMode: true, instructions: 'Use pnpm.' })
  })

  it('passes the session artifacts directory in host.init (ADR-0059)', async () => {
    const host = fakeHost()
    const resolveArtifactsDir = vi.fn(() => '/data/artifacts/s1')
    const { supervisor } = setup(host, { resolveArtifactsDir })
    await supervisor.startHost(init)
    expect(resolveArtifactsDir).toHaveBeenCalledWith(init.sessionId)
    expect(host.inits).toEqual([{ ...init, artifactsDir: '/data/artifacts/s1' }])

    const none = fakeHost()
    await setup(none, { resolveArtifactsDir: () => undefined }).supervisor.startHost(init)
    expect(none.inits).toEqual([init])
  })

  it('passes the located Git runtime in host.init (M5-03)', async () => {
    const host = fakeHost()
    const git = {
      binary: 'C:/Cairn/resources/git/ucrt64/bin/git.exe',
      env: { GIT_EXEC_PATH: 'C:/Cairn/resources/git/ucrt64/libexec/git-core' },
    }
    const resolveGit = vi.fn(() => git)
    const { supervisor } = setup(host, { resolveGit })
    await supervisor.startHost(init)
    expect(resolveGit).toHaveBeenCalledTimes(1)
    expect(host.inits).toEqual([{ ...init, git: { binary: git.binary, env: git.env } }])

    const withoutEnv = fakeHost()
    await setup(withoutEnv, { resolveGit: () => ({ binary: 'git' }) }).supervisor.startHost(init)
    expect(withoutEnv.inits).toEqual([{ ...init, git: { binary: 'git' } }])

    const none = fakeHost()
    await setup(none, { resolveGit: () => undefined }).supervisor.startHost(init)
    expect(none.inits).toEqual([init])
  })

  it('passes the resolved command sandbox in host.init (M5-04)', async () => {
    const host = fakeHost()
    const sandbox = {
      policy: { profile: 'workspace-write' as const, network: 'none' as const },
      capability: {
        available: true,
        supported: true,
        mechanism: 'restricted-token' as const,
        networkIsolated: false,
        checks: {
          restrictedToken: true,
          lowIntegrity: true,
          jobObject: true,
          appContainer: false,
        },
      },
      unavailable: 'deny' as const,
      proxyEnv: {
        HTTP_PROXY: 'http://127.0.0.1:18001',
        HTTPS_PROXY: 'http://127.0.0.1:18001',
        NO_PROXY: 'localhost,127.0.0.1',
      },
    }
    const resolveSandbox = vi.fn(async () => sandbox)
    const prepareSandboxNetworkAudit = vi.fn(async () => undefined)
    const { supervisor } = setup(host, { resolveSandbox, prepareSandboxNetworkAudit })
    await supervisor.startHost(init)
    expect(resolveSandbox).toHaveBeenCalledTimes(1)
    expect(prepareSandboxNetworkAudit).toHaveBeenCalledWith(init.sessionId, init.runId)
    expect(host.inits).toEqual([{ ...init, sandbox }])

    const none = fakeHost()
    await setup(none, { resolveSandbox: () => undefined }).supervisor.startHost(init)
    expect(none.inits).toEqual([init])

    const sync = fakeHost()
    await setup(sync, { resolveSandbox: () => sandbox }).supervisor.startHost(init)
    expect(sync.inits).toEqual([{ ...init, sandbox }])
  })

  it('passes the custom instructions in host.init (M1-13b)', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, { resolveInstructions: () => 'Use pnpm.' })
    await supervisor.startHost(init)
    expect(host.inits).toEqual([{ ...init, instructions: 'Use pnpm.' }])

    const none = fakeHost()
    await setup(none, { resolveInstructions: () => undefined }).supervisor.startHost(init)
    expect(none.inits).toEqual([init])
  })

  it('returns the project instructions for host.agentsMd (M3-02)', async () => {
    const host = fakeHost()
    const loaded = {
      text: 'Use tabs.',
      sha256: 'd'.repeat(64),
      bytes: 9,
      truncated: false,
      lines: 1,
    }
    const { supervisor } = setup(host, { loadAgentsMd: () => loaded })
    await supervisor.startHost(init)
    await expect(host.endpoint?.request('host.agentsMd', {})).resolves.toEqual({
      text: loaded.text,
      context: {
        agentsMd: { sha256: loaded.sha256, bytes: 9, truncated: false, lines: 1 },
      },
    })

    const empty = fakeHost()
    await setup(empty, { loadAgentsMd: () => undefined }).supervisor.startHost(init)
    await expect(empty.endpoint?.request('host.agentsMd', {})).resolves.toEqual({})
  })

  it('returns memory for host.memory and hides a read failure (M7-02)', async () => {
    const host = fakeHost()
    const loaded = {
      text: '## Session\n- Use pnpm.',
      entries: 1,
      dropped: 0,
      truncated: false,
      memoryIds: ['mem-1'],
      memoryItems: [{ memoryId: 'mem-1', scope: 'project' as const, content: '提交信息用中文' }],
    }
    const loadMemory = vi.fn(() => loaded)
    const { supervisor } = setup(host, { loadMemory })
    await supervisor.startHost(init)
    await expect(
      host.endpoint?.request('host.memory', {
        agent: { id: 'default', version: 1 },
        query: 'fix the failing test',
      }),
    ).resolves.toEqual(loaded)
    expect(loadMemory).toHaveBeenCalledWith(
      's1',
      { id: 'default', version: 1 },
      'fix the failing test',
    )

    const empty = fakeHost()
    await setup(empty, { loadMemory: () => undefined }).supervisor.startHost(init)
    await expect(
      empty.endpoint?.request('host.memory', { agent: { id: 'default', version: 1 } }),
    ).resolves.toEqual({})

    const broken = fakeHost()
    const onError = vi.fn()
    await setup(broken, {
      onError,
      loadMemory: () => {
        throw new Error('memory store unavailable')
      },
    }).supervisor.startHost(init)
    await expect(
      broken.endpoint?.request('host.memory', { agent: { id: 'default', version: 1 } }),
    ).resolves.toEqual({})
    expect(onError).toHaveBeenCalled()
  })

  it('forwards host.memory.remember to the memory service (M7-03)', async () => {
    const host = fakeHost()
    const rememberMemory = vi.fn(() => ({ memoryId: 'mem-1', status: 'active' as const }))
    const { supervisor } = setup(host, { rememberMemory })
    await supervisor.startHost(init)
    const params = {
      runId: 'r1',
      agent: { id: 'default', version: 1 },
      scope: 'project' as const,
      content: 'Use pnpm.',
    }
    await expect(host.endpoint?.request('host.memory.remember', params)).resolves.toEqual({
      memoryId: 'mem-1',
      status: 'active',
    })
    expect(rememberMemory).toHaveBeenCalledWith('s1', params)

    const denied = fakeHost()
    await setup(denied, {
      rememberMemory: () => {
        throw new RpcError('memory.scope_not_allowed', { scope: 'project' })
      },
    }).supervisor.startHost(init)
    await expect(denied.endpoint?.request('host.memory.remember', params)).rejects.toMatchObject({
      code: 'memory.scope_not_allowed',
    })

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(
      unsupported.endpoint?.request('host.memory.remember', params),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })

  it('forwards host.memory.forget and host.memory.update (M10-01)', async () => {
    const host = fakeHost()
    const forgetMemory = vi.fn(() => ({ memoryId: 'mem-1' }))
    const correctMemory = vi.fn(() => ({ memoryId: 'mem-2', supersededBy: 'mem-1' }))
    const { supervisor } = setup(host, { forgetMemory, correctMemory })
    await supervisor.startHost(init)
    const forgetParams = { runId: 'r1', agent: { id: 'default', version: 1 }, memoryId: 'mem-1' }
    await expect(host.endpoint?.request('host.memory.forget', forgetParams)).resolves.toEqual({
      memoryId: 'mem-1',
    })
    expect(forgetMemory).toHaveBeenCalledWith('s1', forgetParams)

    const updateParams = { ...forgetParams, content: 'Use npm.' }
    await expect(host.endpoint?.request('host.memory.update', updateParams)).resolves.toEqual({
      memoryId: 'mem-2',
      supersededBy: 'mem-1',
    })
    expect(correctMemory).toHaveBeenCalledWith('s1', updateParams)

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(
      unsupported.endpoint?.request('host.memory.forget', forgetParams),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
    await expect(
      unsupported.endpoint?.request('host.memory.update', updateParams),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })

  it('forwards agent management requests to the agent service', async () => {
    const host = fakeHost()
    const detail = {
      agentId: BUILTIN_CODER_ID,
      source: 'builtin' as const,
      archived: false,
      published: BUILTIN_CODER,
      validation: { ok: true, errors: [], warnings: [] },
    }
    const agentAdmin = {
      list: vi.fn(() => ({ agents: [] })),
      get: vi.fn(() => detail),
      create: vi.fn(() => detail),
      update: vi.fn(() => detail),
      delete: vi.fn(() => ({})),
    }
    const { supervisor } = setup(host, { agentAdmin })
    await supervisor.startHost(init)

    await expect(host.endpoint?.request('host.agent.list', { source: 'user' })).resolves.toEqual({
      agents: [],
    })
    expect(agentAdmin.list).toHaveBeenCalledWith({ source: 'user', sessionId: 's1' })

    await expect(
      host.endpoint?.request('host.agent.get', { agentId: BUILTIN_CODER_ID }),
    ).resolves.toEqual(detail)
    expect(agentAdmin.get).toHaveBeenCalledWith({ agentId: BUILTIN_CODER_ID })

    const createdInput = {
      name: { 'zh-CN': '审查员' },
      description: { 'zh-CN': '只读审查' },
      instructions: 'Review.',
    }
    await expect(host.endpoint?.request('host.agent.create', createdInput)).resolves.toEqual(detail)
    expect(agentAdmin.create).toHaveBeenCalledWith(createdInput)

    const updateInput = { agentId: BUILTIN_CODER_ID, instructions: 'Review twice.' }
    await expect(host.endpoint?.request('host.agent.update', updateInput)).resolves.toEqual(detail)
    expect(agentAdmin.update).toHaveBeenCalledWith(updateInput)

    await expect(
      host.endpoint?.request('host.agent.delete', { agentId: BUILTIN_CODER_ID }),
    ).resolves.toEqual({})
    expect(agentAdmin.delete).toHaveBeenCalledWith({ agentId: BUILTIN_CODER_ID })

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(unsupported.endpoint?.request('host.agent.list', {})).rejects.toMatchObject({
      code: 'run.unsupported',
    })
  })

  it('forwards hook management requests to the hook admin service', async () => {
    const host = fakeHost()
    const listed = {
      hooks: [
        {
          hookId: 'global:1',
          source: 'global' as const,
          event: 'afterToolCall' as const,
          command: 'echo hi',
          loaded: true,
        },
      ],
      skipped: [],
      projectHooksLoaded: true,
    }
    const hookAdmin = {
      list: vi.fn(() => listed),
      create: vi.fn(() => listed),
      update: vi.fn(() => listed),
      delete: vi.fn(() => listed),
    }
    const { supervisor } = setup(host, { hookAdmin })
    await supervisor.startHost(init)

    await expect(host.endpoint?.request('host.hooks.list', {})).resolves.toEqual(listed)
    expect(hookAdmin.list).toHaveBeenCalledWith('s1')

    const createInput = { source: 'global' as const, event: 'beforeTurn' as const, command: 'echo' }
    await expect(host.endpoint?.request('host.hooks.create', createInput)).resolves.toEqual(listed)
    expect(hookAdmin.create).toHaveBeenCalledWith('s1', createInput)

    const updateInput = {
      hookId: 'global:1',
      fingerprint: 'abc',
      command: 'echo ok',
    }
    await expect(host.endpoint?.request('host.hooks.update', updateInput)).resolves.toEqual(listed)
    expect(hookAdmin.update).toHaveBeenCalledWith('s1', updateInput)

    const deleteInput = { hookId: 'global:1', fingerprint: 'abc' }
    await expect(host.endpoint?.request('host.hooks.delete', deleteInput)).resolves.toEqual(listed)
    expect(hookAdmin.delete).toHaveBeenCalledWith('s1', deleteInput)

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(unsupported.endpoint?.request('host.hooks.list', {})).rejects.toMatchObject({
      code: 'run.unsupported',
    })
  })

  it('forwards host.memory.recall (M10-03)', async () => {
    const host = fakeHost()
    const recallMemory = vi.fn(() => ({
      entries: [{ memoryId: 'mem-1', scope: 'project' as const, content: '提交信息用中文' }],
    }))
    const { supervisor } = setup(host, { recallMemory })
    await supervisor.startHost(init)
    const params = { agent: { id: 'default', version: 1 }, query: '中文', limit: 3 }
    await expect(host.endpoint?.request('host.memory.recall', params)).resolves.toEqual({
      entries: [{ memoryId: 'mem-1', scope: 'project', content: '提交信息用中文' }],
    })
    expect(recallMemory).toHaveBeenCalledWith('s1', params)

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(unsupported.endpoint?.request('host.memory.recall', params)).rejects.toMatchObject(
      { code: 'run.unsupported' },
    )
  })

  it('forwards cross-session message requests (ADR-0067)', async () => {
    const host = fakeHost()
    const message = {
      messageId: 'msg-1',
      fromSessionId: 's2',
      toSessionId: 's1',
      kind: 'request' as const,
      title: '帮我修一下',
      content: '请修复',
      status: 'unread' as const,
      createdAt: 7,
    }
    const listMessageTargets = vi.fn(() => [{ sessionId: 's2', title: '会话二' }])
    const sendSessionMessage = vi.fn(() => ({ messageId: 'msg-2' }))
    const loadUnreadMessages = vi.fn(() => ({ messages: [message], hasMore: true }))
    const loadMessage = vi.fn(() => message)
    const markMessagesRead = vi.fn()
    const { supervisor } = setup(host, {
      listMessageTargets,
      sendSessionMessage,
      loadUnreadMessages,
      loadMessage,
      markMessagesRead,
    })
    await supervisor.startHost(init)

    await expect(host.endpoint?.request('host.messages.targets', {})).resolves.toEqual({
      targets: [{ sessionId: 's2', title: '会话二' }],
    })
    expect(listMessageTargets).toHaveBeenCalledWith('s1')

    const params = {
      toSessionId: 's2',
      kind: 'request' as const,
      title: '帮我修一下',
      content: '请修复',
      replyToMessageId: 'msg-1',
    }
    await expect(host.endpoint?.request('host.messages.send', params)).resolves.toEqual({
      messageId: 'msg-2',
    })
    expect(sendSessionMessage).toHaveBeenCalledWith('s1', params)

    await expect(host.endpoint?.request('host.messages.inbox', {})).resolves.toEqual({
      messages: [message],
      hasMore: true,
    })
    expect(loadUnreadMessages).toHaveBeenCalledWith('s1')

    await expect(
      host.endpoint?.request('host.messages.get', { messageId: 'msg-1' }),
    ).resolves.toEqual(message)
    expect(loadMessage).toHaveBeenCalledWith('s1', 'msg-1')

    await expect(
      host.endpoint?.request('host.messages.read', { messageIds: ['msg-1'] }),
    ).resolves.toEqual({})
    expect(markMessagesRead).toHaveBeenCalledWith('s1', ['msg-1'])
  })

  it('degrades gracefully without cross-session message handlers (ADR-0067)', async () => {
    const host = fakeHost()
    await setup(host).supervisor.startHost(init)
    await expect(host.endpoint?.request('host.messages.targets', {})).resolves.toEqual({
      targets: [],
    })
    await expect(
      host.endpoint?.request('host.messages.read', { messageIds: ['msg-1'] }),
    ).resolves.toEqual({})
    await expect(
      host.endpoint?.request('host.messages.send', {
        toSessionId: 's2',
        kind: 'note',
        content: 'hi',
      }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
    await expect(
      host.endpoint?.request('host.messages.get', { messageId: 'msg-1' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })

    const broken = fakeHost()
    const onError = vi.fn()
    await setup(broken, {
      onError,
      loadUnreadMessages: () => {
        throw new Error('inbox unavailable')
      },
    }).supervisor.startHost(init)
    await expect(broken.endpoint?.request('host.messages.inbox', {})).resolves.toEqual({
      messages: [],
      hasMore: false,
    })
    expect(onError).toHaveBeenCalled()
  })

  it('forwards host.mainFile.read (ADR-0067 §6)', async () => {
    const host = fakeHost()
    const readMainFile = vi.fn(async () => ({ content: 'hello', size: 5, truncated: false }))
    const { supervisor } = setup(host, { readMainFile })
    await supervisor.startHost(init)
    await expect(
      host.endpoint?.request('host.mainFile.read', { path: 'src/a.ts' }),
    ).resolves.toEqual({ content: 'hello', size: 5, truncated: false })
    expect(readMainFile).toHaveBeenCalledWith('s1', 'src/a.ts')

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(
      unsupported.endpoint?.request('host.mainFile.read', { path: 'src/a.ts' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })

  it('forwards host.web.fetch and host.web.search (M13-01)', async () => {
    const host = fakeHost()
    const fetched = {
      url: 'https://example.com/',
      finalUrl: 'https://example.com/',
      status: 200,
      contentType: 'text/html',
      text: 'untrusted page',
      truncated: false,
    }
    const webFetch = vi.fn(async () => fetched)
    const searchResponse = {
      provider: 'brave' as const,
      results: [{ title: 'Cairn', url: 'https://example.com/cairn', snippet: 'agent' }],
    }
    const webSearch = vi.fn(async () => searchResponse)
    const { supervisor } = setup(host, { webFetch, webSearch })
    await supervisor.startHost(init)

    await expect(
      host.endpoint?.request('host.web.fetch', {
        url: 'https://example.com/',
        maxOutputTokens: 256,
      }),
    ).resolves.toEqual(fetched)
    expect(webFetch).toHaveBeenCalledWith('https://example.com/', 256)
    await expect(
      host.endpoint?.request('host.web.search', { query: 'cairn', maxResults: 3 }),
    ).resolves.toEqual(searchResponse)
    expect(webSearch).toHaveBeenCalledWith('cairn', 3)

    const unsupported = fakeHost()
    await setup(unsupported).supervisor.startHost(init)
    await expect(
      unsupported.endpoint?.request('host.web.fetch', { url: 'https://example.com/' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
    await expect(
      unsupported.endpoint?.request('host.web.search', { query: 'cairn' }),
    ).rejects.toMatchObject({ code: 'run.unsupported' })
  })

  it('forwards host.schedule.create with full-access guard (ADR-0053)', async () => {
    const host = fakeHost()
    const scheduleChat = {
      assertAllowed: vi.fn(),
      list: () => [],
      preview: () => ({ runs: [] }),
      create: vi.fn((input) => {
        if (input.permissionMode === 'full-access' && input.confirmFullAccess !== true) {
          throw new RpcError('schedule.full_access_confirm_required')
        }
        return {
          taskId: 't1',
          title: 'Daily',
          projectPath: '/work',
          prompt: 'go',
          permissionMode: 'read-only' as const,
          spec: { kind: 'cron' as const, expression: '0 9 * * *' },
          enabled: true,
          runCount: 0,
          createdAt: 1,
          updatedAt: 1,
        }
      }),
      update: vi.fn(),
      remove: vi.fn(),
      setEnabled: vi.fn(),
    }
    const { supervisor } = setup(host, { scheduleChat })
    await supervisor.startHost(init)

    await expect(
      host.endpoint?.request('host.schedule.create', {
        title: 'Daily',
        projectPath: '/work',
        prompt: 'go',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'full-access',
        enabled: true,
      }),
    ).rejects.toMatchObject({ code: 'schedule.full_access_confirm_required' })

    await host.endpoint?.request('host.schedule.create', {
      title: 'Daily',
      projectPath: '/work',
      prompt: 'go',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      permissionMode: 'full-access',
      enabled: true,
      confirmFullAccess: true,
    })
    expect(scheduleChat.create).toHaveBeenCalled()

    scheduleChat.list = vi.fn(
      () =>
        [
          {
            taskId: 't1',
            title: 'Daily',
            projectPath: '/work',
            prompt: 'go',
            permissionMode: 'read-only' as const,
            spec: { kind: 'cron' as const, expression: '0 9 * * *' },
            enabled: true,
            runCount: 0,
            createdAt: 1,
            updatedAt: 1,
          },
        ] as ReturnType<typeof scheduleChat.list>,
    )
    const listed = await host.endpoint?.request('host.schedule.list', {})
    expect(listed?.tasks).toHaveLength(1)

    scheduleChat.preview = vi.fn(
      () => ({ runs: [100, 200] }) as ReturnType<typeof scheduleChat.preview>,
    )
    const previewed = await host.endpoint?.request('host.schedule.preview', {
      spec: { kind: 'cron', expression: '0 9 * * *' },
    })
    expect(previewed?.runs).toEqual([100, 200])

    scheduleChat.update = vi.fn((input) => {
      if (input.permissionMode === 'full-access' && input.confirmFullAccess !== true) {
        throw new RpcError('schedule.full_access_confirm_required')
      }
      return {
        taskId: 't1',
        title: 'Daily',
        projectPath: '/work',
        prompt: 'go',
        permissionMode: 'auto' as const,
        spec: { kind: 'cron' as const, expression: '0 10 * * *' },
        enabled: true,
        runCount: 0,
        createdAt: 1,
        updatedAt: 1,
      }
    })
    await expect(
      host.endpoint?.request('host.schedule.update', {
        taskId: 't1',
        title: 'Daily',
        projectPath: '/work',
        prompt: 'go',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'full-access',
        enabled: true,
      }),
    ).rejects.toMatchObject({ code: 'schedule.full_access_confirm_required' })
    await host.endpoint?.request('host.schedule.update', {
      taskId: 't1',
      title: 'Daily',
      projectPath: '/work',
      prompt: 'go',
      spec: { kind: 'cron', expression: '0 10 * * *' },
      permissionMode: 'auto',
      enabled: true,
    })
    expect(scheduleChat.update).toHaveBeenCalled()

    scheduleChat.remove = vi.fn()
    await host.endpoint?.request('host.schedule.remove', { taskId: 't1' })
    expect(scheduleChat.remove).toHaveBeenCalledWith('t1')

    scheduleChat.setEnabled = vi.fn(() => ({
      taskId: 't1',
      title: 'Daily',
      projectPath: '/work',
      prompt: 'go',
      permissionMode: 'read-only' as const,
      spec: { kind: 'cron' as const, expression: '0 9 * * *' },
      enabled: false,
      runCount: 0,
      createdAt: 1,
      updatedAt: 1,
    }))
    await host.endpoint?.request('host.schedule.setEnabled', { taskId: 't1', enabled: false })
    expect(scheduleChat.setEnabled).toHaveBeenCalledWith('t1', false)
  })

  it('rejects schedule RPC when chat guard or scheduleChat is missing', async () => {
    const host = fakeHost()
    const blocked = {
      assertAllowed: vi.fn(() => {
        throw new RpcError('schedule.chat_forbidden')
      }),
      list: () => [],
      preview: () => ({ runs: [] }),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      setEnabled: vi.fn(),
    }
    const { supervisor } = setup(host, { scheduleChat: blocked })
    await supervisor.startHost(init)
    await expect(host.endpoint?.request('host.schedule.list', {})).rejects.toMatchObject({
      code: 'schedule.chat_forbidden',
    })

    const bare = fakeHost()
    const bareSupervisor = setup(bare, {}).supervisor
    await bareSupervisor.startHost(init)
    await expect(bare.endpoint?.request('host.schedule.list', {})).rejects.toMatchObject({
      code: 'run.unsupported',
    })
  })

  it('passes the shell preference in host.init (M2-09)', async () => {
    const host = fakeHost()
    await setup(host, { resolveShell: () => 'cmd' }).supervisor.startHost(init)
    expect(host.inits).toEqual([{ ...init, shell: 'cmd' }])
  })

  it('records host.start_failed when the permission rules cannot be loaded', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, {
      resolvePermissionRules: () => {
        throw new RpcError('storage.not_found')
      },
    })
    await expect(supervisor.startHost(init)).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(crashes()).toEqual([
      { error: { code: 'host.start_failed', params: { cause: 'storage.not_found' } } },
    ])
    expect(host.inits).toEqual([])
  })

  it('records host.start_failed when the process cannot be created', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host, {
      spawn: () => {
        throw new Error('ENOENT')
      },
    })
    await expect(supervisor.startHost(init)).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(crashes()).toEqual([{ error: { code: 'host.start_failed' } }])
  })

  it('records host.start_failed when the handshake times out and kills the process', async () => {
    const host = fakeHost({ silent: true })
    const { supervisor } = setup(host, { startTimeoutMs: 1_000 })
    const starting = supervisor.startHost(init)
    const assertion = expect(starting).rejects.toMatchObject({ code: 'host.start_failed' })
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
    expect(host.proc.kill).toHaveBeenCalled()
    expect(crashes()).toEqual([
      { error: { code: 'host.start_failed', params: { cause: 'rpc.timeout' } } },
    ])
  })

  it('resolves sandbox and credential while the handshake is still pending', async () => {
    const host = fakeHost({ silent: true })
    const resolveSandbox = vi.fn(async () => undefined)
    const resolveCredential = vi.fn(async () => undefined)
    const { supervisor } = setup(host, {
      startTimeoutMs: 1_000,
      resolveSandbox,
      resolveCredential,
    })
    const starting = supervisor.startHost(init)
    expect(resolveSandbox).toHaveBeenCalledTimes(1)
    expect(resolveCredential).toHaveBeenCalledWith(init.model)
    const assertion = expect(starting).rejects.toMatchObject({ code: 'host.start_failed' })
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
  })

  it('reports the startup phase and elapsed time when startup times out', async () => {
    const host = fakeHost({ silent: true })
    const { supervisor, onError } = setup(host, {
      startTimeoutMs: 1_000,
      now: () => Date.now(),
    })
    const starting = supervisor.startHost(init)
    const assertion = expect(starting).rejects.toMatchObject({ code: 'host.start_failed' })
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'rpc.timeout',
        params: { timeoutMs: 1_000, phase: 'endpoint.ready', elapsedMs: 1_000 },
      }),
    )
  })

  it('records host.start_failed when host.init fails', async () => {
    const host = fakeHost({ initFails: true })
    const { supervisor } = setup(host)
    await expect(supervisor.startHost(init)).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(crashes()).toEqual([
      { error: { code: 'host.start_failed', params: { cause: 'rpc.internal' } } },
    ])
    expect(host.isAlive()).toBe(false)
  })

  it('records the exit code when the process dies during startup', async () => {
    const host = fakeHost({ silent: true })
    const { supervisor } = setup(host)
    const starting = supervisor.startHost(init)
    host.exit(3)
    await expect(starting).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(crashes()).toEqual([{ error: { code: 'host.start_failed', params: { exitCode: 3 } } }])
  })

  it('reports a failure to record the crash', async () => {
    const host = fakeHost()
    const { supervisor, onError } = setup(host, {
      spawn: () => {
        throw new Error('ENOENT')
      },
      events: {
        publish: () => {
          throw new Error('db closed')
        },
      },
    })
    await expect(supervisor.startHost(init)).rejects.toMatchObject({ code: 'host.start_failed' })
    expect(onError.mock.calls.map(([e]) => (e as Error).message)).toEqual(['ENOENT', 'db closed'])
  })
})

describe('crash detection', () => {
  it('records host.exited when the process exits unexpectedly', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    const handle = await supervisor.startHost(init)
    host.exit(139)
    await expect(handle.exited).resolves.toEqual({
      reason: 'crashed',
      error: { code: 'host.exited', params: { exitCode: 139 } },
    })
    expect(handle.state()).toBe('crashed')
    expect(crashes()).toEqual([{ error: { code: 'host.exited', params: { exitCode: 139 } } }])
    // 崩溃后不再转发宿主事件
    host.emit(userEvent('s1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(published.filter((e) => e.type === 'message.user')).toEqual([])
  })

  it('sends heartbeats and kills a host that stops answering', async () => {
    let hang = false
    const host = fakeHost({ hangHeartbeat: () => hang })
    const { supervisor } = setup(host, { heartbeatIntervalMs: 1_000, heartbeatTimeoutMs: 500 })
    const handle = await supervisor.startHost(init)

    await vi.advanceTimersByTimeAsync(2_100)
    expect(host.calls.filter((c) => c === 'heartbeat')).toHaveLength(2)
    expect(handle.state()).toBe('running')

    hang = true
    await vi.advanceTimersByTimeAsync(1_600)
    expect(handle.state()).toBe('crashed')
    expect(host.proc.kill).toHaveBeenCalled()
    expect(crashes()).toEqual([{ error: { code: 'host.unresponsive' } }])
    // 只记录一次
    host.exit(-1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(crashes()).toHaveLength(1)
  })
})

describe('stop', () => {
  it('asks the host to shut down without recording a crash', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    const handle = await supervisor.startHost(init)
    const stopped = handle.stop()
    expect(handle.stop()).toBe(stopped)
    await vi.advanceTimersByTimeAsync(0)
    await expect(stopped).resolves.toEqual({ reason: 'stopped' })
    expect(host.calls).toContain('shutdown')
    expect(handle.state()).toBe('stopped')
    expect(crashes()).toEqual([])
    // 已停止后再调用 stop 直接返回结果
    await expect(handle.stop()).resolves.toEqual({ reason: 'stopped' })
  })

  it('kills a host that does not exit in time', async () => {
    const host = fakeHost({ ignoreShutdown: true })
    const { supervisor } = setup(host, { shutdownTimeoutMs: 300 })
    const handle = await supervisor.startHost(init)
    const stopped = handle.stop()
    await vi.advanceTimersByTimeAsync(300)
    await expect(stopped).resolves.toEqual({ reason: 'stopped' })
    expect(host.proc.kill).toHaveBeenCalled()
    expect(crashes()).toEqual([])
  })

  it('returns the crash result when stopping a crashed host', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    const handle = await supervisor.startHost(init)
    host.exit(1)
    await expect(handle.stop()).resolves.toMatchObject({ reason: 'crashed' })
  })

  it('rejects requests after the host is gone', async () => {
    const host = fakeHost()
    const { supervisor } = setup(host)
    const handle = await supervisor.startHost(init)
    host.exit(1)
    await expect(handle.abort('user')).rejects.toMatchObject({ code: 'rpc.closed' })
  })
})

describe('protocol', () => {
  it('uses the shared protocol version', () => {
    expect(PROTOCOL_VERSION).toBeGreaterThan(0)
  })
})
