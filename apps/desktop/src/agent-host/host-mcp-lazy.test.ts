import { describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_CODER,
  createToolRegistry,
  FakeRuntime,
  SEARCH_MCP_TOOLS_NAME,
  type FakeScript,
} from '@cairn/core'
import {
  createEndpoint,
  HostForMain,
  MainForHost,
  type McpToolExposure,
  type RpcChannel,
  type RunSnapshotInput,
  type UnsequencedEvent,
} from '@cairn/protocol'
import { fakeModel } from './fake-model.js'
import { createAgentHost } from './host.js'
import { createMcpLazyController } from './host-mcp-lazy.js'
import { createMcpToolRegistrar } from './host-mcp-tools.js'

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

function makeMcpTools(count: number, serverId = 'postgres'): McpToolExposure[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `${serverId}_tool_${index}`,
    originalName: `tool_${index}`,
    serverId,
    description: index === 7 ? 'Execute read-only SQL query on database' : `Utility ${index}`,
    category: index === 7 ? ('read' as const) : ('network' as const),
    inputSchema: {
      type: 'object',
      properties: { sql: { type: 'string' } },
      required: ['sql'],
    },
  }))
}

describe('host-mcp-lazy & createAgentHost MCP lazy loading (M15-02)', () => {
  it('defers >15 MCP tools on step 1, activates matched tool via search_mcp_tools, and calls it on step 2 of the same turn with third-party approval', async () => {
    const mcpTools = makeMcpTools(20, 'postgres')
    const script: FakeScript = {
      turns: [
        {
          steps: [
            {
              kind: 'tool',
              name: SEARCH_MCP_TOOLS_NAME,
              input: { query: 'SQL query database', serverId: 'postgres' },
            },
            {
              kind: 'tool',
              name: 'postgres_tool_7',
              input: { sql: 'SELECT 1' },
            },
            { kind: 'reply', text: 'Query result is 1.' },
          ],
        },
      ],
    }

    const [mainSide, hostSide] = channelPair()
    let id = 0
    createAgentHost({
      channel: hostSide,
      createRuntime: (_model) => ({ runtime: new FakeRuntime(script), model: fakeModel(_model) }),
      exit: vi.fn(),
      createId: () => `id-${++id}`,
      now: () => 100,
      onError: vi.fn(),
    })
    const main = createEndpoint(mainSide, { local: MainForHost, remote: HostForMain })
    const events: UnsequencedEvent[] = []
    const snapshots: RunSnapshotInput[] = []
    const mcpCalls: unknown[] = []
    const approvalTools: string[] = []

    main.on('host.event', ({ event }) => events.push(event))
    main.handle('host.snapshot', (snap) => {
      snapshots.push(snap)
      return {}
    })
    main.handle('host.approval.request', (req) => {
      approvalTools.push(req.tool.name)
      return { decision: 'allow_once' as const }
    })
    main.handle('host.mcp.call', (call) => {
      mcpCalls.push(call)
      return { text: 'rows: [1]', isError: false }
    })

    await main.request('host.init', {
      sessionId: 's1',
      runId: 'r1',
      workspacePath: '/work',
      agent: { id: 'default', version: 1 },
      model: { providerId: 'fake', modelId: 'fake-1' },
      mode: 'interactive',
      limits: { maxStepsPerTurn: 10, maxTurnDurationMs: 60_000, maxConsecutiveToolErrors: 3 },
      history: [],
      mcpTools,
    })

    await main.request('host.prompt', {
      messageId: 'm1',
      content: [{ type: 'text', text: 'Run SELECT 1 on postgres' }],
    })
    await vi.waitFor(() => expect(events.map((e) => e.type)).toContain('turn.completed'), {
      timeout: 4_000,
    })

    // Step 1 snapshot: search_mcp_tools present, 0 MCP tools exposed, Deferred MCP tools in system prompt
    expect(snapshots.length).toBeGreaterThanOrEqual(2)
    const step1 = snapshots[0]!
    expect(step1.tools.map((t) => t.name)).toContain(SEARCH_MCP_TOOLS_NAME)
    expect(step1.tools.map((t) => t.name)).not.toContain('postgres_tool_7')
    expect(step1.mcpTools).toMatchObject({ total: 20, activated: 0, lazy: true })
    expect(step1.systemPrompt.map((s) => s.title)).toContain('Deferred MCP tools')

    // Step 2 snapshot (same turn!): postgres_tool_7 is now active in tools!
    const step2 = snapshots[1]!
    expect(step2.tools.map((t) => t.name)).toContain('postgres_tool_7')
    expect(step2.mcpTools?.activated).toBeGreaterThanOrEqual(1)

    // search_mcp_tools is builtin read (no approval), while postgres_tool_7 still requires third-party approval!
    expect(approvalTools).toEqual(['postgres_tool_7'])
    expect(mcpCalls).toEqual([
      {
        serverId: 'postgres',
        toolName: 'tool_7',
        input: { sql: 'SELECT 1' },
        maxOutputTokens: expect.any(Number),
      },
    ])
  })

  it('respects eager mode, agent allowlist filtering, idempotent refreshTools, and invalid input validation', async () => {
    const tools = makeMcpTools(4, 'gh')
    const registry = createToolRegistry()
    const endpoint = { request: vi.fn() }
    createMcpToolRegistrar(endpoint as never, vi.fn())(registry, tools)

    // Eager when count <= 15 in auto mode
    const eagerCtrl = createMcpLazyController({
      registry,
      tools,
      getAgentDefinition: () => undefined,
      config: { mode: 'auto', threshold: 15 },
    })
    expect(eagerCtrl.lazy).toBe(false)
    expect(eagerCtrl.deferredCatalog).toBeUndefined()
    expect(eagerCtrl.visibleSpecs('normal', false).map((s) => s.name)).toEqual(
      tools.map((t) => t.name),
    )
    expect(eagerCtrl.snapshotStats()).toEqual({
      total: 4,
      activated: 4,
      lazy: false,
      savedTokens: 0,
    })

    // Forced lazy mode with Agent tool allowlist (only gh_tool_1 & gh_tool_2 allowed)
    const lazyRegistry = createToolRegistry()
    createMcpToolRegistrar(endpoint as never, vi.fn())(lazyRegistry, tools)
    const restrictedAgent = {
      ...BUILTIN_CODER,
      tools: { allow: ['gh_tool_1', 'gh_tool_2'] },
    }
    const lazyCtrl = createMcpLazyController({
      registry: lazyRegistry,
      tools,
      getAgentDefinition: () => restrictedAgent,
      config: { mode: 'lazy' },
    })
    expect(lazyCtrl.lazy).toBe(true)
    // Even though SEARCH_MCP_TOOLS_NAME is not in restrictedAgent.tools.allow, it is exposed!
    expect(lazyCtrl.visibleSpecs('normal', false).map((s) => s.name)).toEqual([
      SEARCH_MCP_TOOLS_NAME,
    ])
    expect(lazyCtrl.refreshTools()).toBeUndefined()

    const searchDef = lazyRegistry.get(SEARCH_MCP_TOOLS_NAME)!
    await expect(searchDef.execute({ limit: 999 }, {} as never)).rejects.toThrow()
    await expect(searchDef.execute({ query: 42 }, {} as never)).rejects.toThrow()

    // Executing search only searches within restrictedAgent's allowed MCP tools
    const res = await searchDef.execute({ query: 'tool' }, {} as never)
    expect(res.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Activated 2 MCP tool(s) (out of 2 total)'),
    })
    const refreshed = lazyCtrl.refreshTools()
    expect(refreshed?.map((s) => s.name)).toEqual(['gh_tool_1', 'gh_tool_2', SEARCH_MCP_TOOLS_NAME])
    // Second refresh without new activations returns undefined
    expect(lazyCtrl.refreshTools()).toBeUndefined()

    // Repeat search for already-activated tools does not mark dirty
    await searchDef.execute({ query: 'tool_1' }, {} as never)
    expect(lazyCtrl.refreshTools()).toBeUndefined()

    // Empty pool returns undefined snapshotStats
    const emptyCtrl = createMcpLazyController({
      registry: createToolRegistry(),
      tools: [],
      getAgentDefinition: () => undefined,
    })
    expect(emptyCtrl.snapshotStats()).toBeUndefined()
  })
})
