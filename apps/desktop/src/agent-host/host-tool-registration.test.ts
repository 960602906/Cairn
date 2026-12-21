import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry } from '@cairn/core'
import type { ActivePlan, SandboxExecution, SandboxPolicy } from '@cairn/protocol'
import {
  registerPlanAndAskTools,
  registerRootTools,
  type RootToolsContext,
} from './host-tool-registration.js'

const taskLists = {
  all: () => [],
  create: vi.fn(),
  revise: vi.fn(),
  update: vi.fn(),
} as never

function baseContext(
  overrides: Partial<RootToolsContext> & {
    request?: ReturnType<typeof vi.fn>
  } = {},
): RootToolsContext {
  const registry = overrides.registry ?? createToolRegistry()
  const request =
    overrides.request ??
    vi.fn(async (method: string) => {
      if (method === 'host.mcp.list') return { servers: [] }
      if (method === 'host.mcp.get') {
        return {
          serverId: 'srv-1',
          name: 'Demo',
          kind: 'stdio',
          enabled: true,
          status: 'disconnected',
          toolCount: 0,
          updatedAt: 1,
          env: [],
          auth: 'none',
          tokenConfigured: false,
          tools: [],
          command: 'echo',
        }
      }
      if (method === 'host.mcp.create' || method === 'host.mcp.update') {
        return {
          serverId: 'srv-new',
          name: 'Demo',
          kind: 'stdio',
          enabled: true,
          status: 'disconnected',
          toolCount: 0,
          updatedAt: 1,
          env: [],
          auth: 'none',
          tokenConfigured: false,
          tools: [],
          command: 'echo',
        }
      }
      if (method === 'host.mcp.delete') return {}
      if (method === 'host.agent.list') return { agents: [] }
      throw new Error(`unexpected ${method}`)
    })
  const endpoint = overrides.endpoint ?? ({ request } as never)
  return {
    getRunId: () => 'run-1',
    getAgentDefinition: () => undefined,
    getActivePlan: () => undefined,
    setActivePlan: () => undefined,
    taskLists,
    createId: () => 'id-1',
    hasBuiltinTools: true,
    interactive: true,
    effectiveSandboxPolicy: undefined,
    sandboxExecutionInfo: undefined,
    skillCatalog: [],
    ...overrides,
    registry,
    endpoint,
  }
}

describe('registerRootTools', () => {
  it('skips all tools when builtin tools are disabled', () => {
    const registry = createToolRegistry()
    registerRootTools(baseContext({ hasBuiltinTools: false, registry }))
    expect(registry.list()).toHaveLength(0)
  })

  it('omits agent and MCP admin write tools when the run is not interactive', () => {
    const registry = createToolRegistry()
    registerRootTools(baseContext({ interactive: false, registry }))
    const names = registry.list().map((tool) => tool.name)
    expect(names).toContain('load_skill')
    expect(names).not.toContain('create_mcp_server')
    expect(names).not.toContain('delete_mcp_server')
  })

  it('forwards MCP admin RPCs through the host endpoint', async () => {
    const registry = createToolRegistry()
    const mcpDetail = {
      serverId: 'srv-1',
      name: 'Demo',
      kind: 'stdio' as const,
      enabled: true,
      status: 'disconnected' as const,
      toolCount: 0,
      updatedAt: 1,
      env: [],
      auth: 'none' as const,
      tokenConfigured: false,
      tools: [],
      command: 'echo',
    }
    const request = vi.fn(async (method: string) => {
      if (method === 'host.mcp.list') return { servers: [] }
      if (method === 'host.mcp.get') return mcpDetail
      if (method === 'host.mcp.create') return { ...mcpDetail, serverId: 'srv-new' }
      if (method === 'host.mcp.update') return mcpDetail
      if (method === 'host.mcp.delete') return {}
      if (method === 'host.agent.list') return { agents: [] }
      throw new Error(`unexpected ${method}`)
    })
    registerRootTools(baseContext({ registry, request }))

    await registry.get('list_mcp_servers')!.execute({}, {} as never)
    await registry.get('get_mcp_server')!.execute({ serverId: 'srv-1' }, {} as never)
    await registry
      .get('create_mcp_server')!
      .execute({ name: 'Demo', kind: 'stdio', command: 'echo' }, {} as never)
    await registry
      .get('update_mcp_server')!
      .execute({ serverId: 'srv-1', name: 'Renamed' }, {} as never)
    await registry.get('delete_mcp_server')!.execute({ serverId: 'srv-1' }, {} as never)

    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'host.mcp.list',
      'host.mcp.get',
      'host.mcp.create',
      'host.mcp.get',
      'host.mcp.update',
      'host.mcp.delete',
    ])
    expect(request).toHaveBeenCalledWith('host.mcp.create', {
      name: 'Demo',
      kind: 'stdio',
      command: 'echo',
    })
    expect(request).toHaveBeenCalledWith('host.mcp.update', {
      serverId: 'srv-1',
      server: expect.objectContaining({ name: 'Renamed' }),
    })
  })

  it('forwards agent admin RPCs through the host endpoint', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async (method: string) => {
      if (method === 'host.agent.list') return { agents: [] }
      if (method === 'host.agent.get') {
        return {
          agentId: 'user.demo',
          source: 'user',
          archived: false,
          published: undefined,
          validation: { ok: true, errors: [], warnings: [] },
        }
      }
      if (method === 'host.agent.create' || method === 'host.agent.update') {
        return {
          agentId: 'user.demo',
          source: 'user',
          archived: false,
          published: undefined,
          validation: { ok: true, errors: [], warnings: [] },
        }
      }
      if (method === 'host.agent.delete') return {}
      if (method === 'host.mcp.list') return { servers: [] }
      throw new Error(`unexpected ${method}`)
    })
    registerRootTools(baseContext({ registry, request, interactive: true }))

    await registry.get('list_agents')!.execute({}, {} as never)
    await registry.get('get_agent')!.execute({ agentId: 'user.demo' }, {} as never)
    await registry
      .get('create_agent')!
      .execute(
        { name: { 'en-US': 'Demo' }, description: { 'en-US': 'd' }, instructions: 'Go' },
        {} as never,
      )
    await registry
      .get('update_agent')!
      .execute({ agentId: 'user.demo', instructions: 'Updated' }, {} as never)
    await registry.get('delete_agent')!.execute({ agentId: 'user.demo' }, {} as never)

    expect(request.mock.calls.map(([method]) => method)).toEqual(
      expect.arrayContaining([
        'host.agent.list',
        'host.agent.get',
        'host.agent.create',
        'host.agent.update',
        'host.agent.delete',
      ]),
    )
  })

  it('registers start_command with sandbox context when provided', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async () => ({}))
    const sandbox: SandboxPolicy = { profile: 'read-only', network: 'none' }
    const execution: SandboxExecution = {
      profile: 'read-only',
      network: 'none',
      mechanism: 'none',
      enforced: false,
      networkIsolated: false,
    }
    registerRootTools(
      baseContext({
        registry,
        request,
        effectiveSandboxPolicy: sandbox,
        sandboxExecutionInfo: execution,
      }),
    )
    await registry.get('start_command')!.execute({ command: 'echo hello' }, {} as never)
    expect(request).toHaveBeenCalledWith(
      'host.command.start',
      expect.objectContaining({ command: 'echo hello', runId: 'run-1' }),
    )
  })

  it('revisePlan updates the active plan snapshot when present', async () => {
    const registry = createToolRegistry()
    const plan: ActivePlan = {
      planId: 'plan-1',
      goal: 'ship',
      steps: [{ id: 's1', title: 'one' }],
    }
    let active: ActivePlan | undefined = plan
    const ctx = baseContext({
      registry,
      getActivePlan: () => active,
      setActivePlan: (next) => {
        active = next
      },
      skillCatalog: [],
    })
    registerRootTools(ctx)
    registerPlanAndAskTools(ctx)
    const revise = registry.get('revise_plan_steps')!
    await revise.execute({ steps: [{ id: 's2', title: 'two' }] }, {} as never)
    expect(active?.steps).toEqual([{ id: 's2', title: 'two' }])
  })
})
