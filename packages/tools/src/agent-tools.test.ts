import { createToolRegistry } from '@cairn/core'
import type { AgentDetail, AgentSummary } from '@cairn/protocol'
import { RpcError } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import { createAgentTools, type AgentAdminBridge } from './agent-tools.js'

const fields = {
  name: { 'zh-CN': '审查员', 'en-US': 'Reviewer' },
  description: { 'zh-CN': '只读审查', 'en-US': 'Read-only review' },
  instructions: 'Review the change.',
  model: { mode: 'inherit' as const },
  tools: { allow: ['read'] },
  skills: { allow: ['*'] },
  permissions: 'read-only' as const,
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' as const },
  memory: { scopes: ['project' as const], write: 'propose' as const },
}

const detail: AgentDetail = {
  agentId: 'user.reviewer',
  source: 'user',
  archived: false,
  published: {
    id: 'user.reviewer',
    version: 2,
    source: 'user',
    status: 'published',
    createdAt: 1,
    updatedAt: 2,
    schemaVersion: 1,
    ...fields,
  },
  validation: { ok: true, errors: [], warnings: [] },
}

const summary: AgentSummary = {
  agentId: 'user.reviewer',
  name: fields.name,
  description: fields.description,
  source: 'user',
  archived: false,
  status: 'published',
  version: 2,
  hasDraft: false,
  modelMode: 'inherit',
  updatedAt: 2,
}

function bridge(overrides: Partial<AgentAdminBridge> = {}): AgentAdminBridge {
  return {
    list: vi.fn(async () => ({ agents: [summary] })),
    get: vi.fn(async () => detail),
    create: vi.fn(async () => ({ ...detail, agentId: 'user.created' })),
    update: vi.fn(async () => detail),
    delete: vi.fn(async () => ({})),
    ...overrides,
  }
}

describe('agent tools', () => {
  it('registers all five tools and compiles their schemas', () => {
    const registry = createToolRegistry()
    for (const tool of createAgentTools(bridge())) registry.register(tool)
    expect(registry.list().map((tool) => tool.name)).toEqual([
      'list_agents',
      'get_agent',
      'create_agent',
      'update_agent',
      'delete_agent',
    ])
  })

  it('lists agents and returns structured detail', async () => {
    const admin = bridge()
    const tools = createAgentTools(admin)
    const list = tools[0]!
    const result = await list.execute({ source: 'user' }, {} as never)
    expect(admin.list).toHaveBeenCalledWith({ source: 'user' })
    expect(result.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('user.reviewer | 审查员 v2 | user | published'),
    })

    const get = tools[1]!
    const detailResult = await get.execute({ agentId: 'user.reviewer' }, {} as never)
    const text = detailResult.content[0]!
    expect(text.type).toBe('text')
    const parsed = JSON.parse(text.type === 'text' ? text.text : '{}')
    expect(parsed).toMatchObject({
      agentId: 'user.reviewer',
      version: 2,
      hasDraft: false,
      definition: { instructions: 'Review the change.', permissions: 'read-only' },
    })
  })

  it('creates and updates with approval previews', async () => {
    const admin = bridge()
    const tools = createAgentTools(admin)
    const create = tools[2]!
    const input = {
      name: { 'zh-CN': '新 Agent' },
      description: { 'zh-CN': '描述' },
      instructions: 'Do work.',
    }
    expect(await create.describeForApproval?.(input, {} as never)).toEqual({
      summary: 'Create and publish agent "新 Agent" (permissions: read-only; tools: read).',
    })
    const created = await create.execute(input, {} as never)
    expect(admin.create).toHaveBeenCalledWith(input)
    expect(created.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Created and published agent'),
    })

    const update = tools[3]!
    const patch = { agentId: 'user.reviewer', instructions: 'Review twice.', expectedVersion: 2 }
    expect(await update.describeForApproval?.(patch, {} as never)).toEqual({
      summary: 'Update and republish agent user.reviewer (fields: instructions).',
    })
    const updated = await update.execute(patch, {} as never)
    expect(admin.update).toHaveBeenCalledWith(patch)
    expect(updated.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Changed fields: instructions'),
    })
  })

  it('deletes an agent only after the bridge succeeds', async () => {
    const admin = bridge()
    const remove = createAgentTools(admin)[4]!
    expect(await remove.describeForApproval?.({ agentId: 'user.reviewer' }, {} as never)).toEqual({
      summary: 'Permanently delete agent user.reviewer. This cannot be undone.',
    })
    const result = await remove.execute({ agentId: 'user.reviewer' }, {} as never)
    expect(admin.delete).toHaveBeenCalledWith({ agentId: 'user.reviewer' })
    expect(result.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Deleted agent user.reviewer'),
    })
  })

  it('turns common main-process errors into actionable messages', async () => {
    const admin = bridge({
      delete: vi.fn(async () => {
        throw new RpcError('agent.in_use', { agentId: 'user.reviewer' })
      }),
    })
    const remove = createAgentTools(admin)[4]!
    await expect(remove.execute({ agentId: 'user.reviewer' }, {} as never)).rejects.toMatchObject({
      code: 'agent.in_use',
      message: expect.stringContaining('archive it in Settings'),
    })

    const readonly = bridge({
      update: vi.fn(async () => {
        throw new RpcError('agent.readonly')
      }),
    })
    const update = createAgentTools(readonly)[3]!
    await expect(
      update.execute({ agentId: 'builtin.coder', instructions: 'x' }, {} as never),
    ).rejects.toMatchObject({
      code: 'agent.readonly',
      message: expect.stringContaining('Built-in agents are read-only'),
    })
  })
})
