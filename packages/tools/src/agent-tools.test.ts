import { createToolRegistry, ToolError, ToolErrorCode } from '@cairn/core'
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

  it('maps every rpc error code, string details, and passthrough errors', async () => {
    const mapped: Array<[string, string]> = [
      ['agent.version_conflict', 'Call get_agent again'],
      ['agent.invalid', 'The agent definition is invalid'],
      ['agent.not_found', 'Call list_agents'],
      ['agent.unknown', 'Agent operation failed (agent.unknown)'],
    ]
    for (const [code, hint] of mapped) {
      const admin = bridge({
        get: vi.fn(async () => {
          throw new RpcError(code)
        }),
      })
      const get = createAgentTools(admin)[1]!
      await expect(get.execute({ agentId: 'user.reviewer' }, {} as never)).rejects.toMatchObject({
        code,
        message: expect.stringContaining(hint),
      })
    }

    const withDetail = bridge({
      get: vi.fn(async () => {
        throw new RpcError('agent.invalid', { detail: 'name is required' })
      }),
    })
    const detailed = createAgentTools(withDetail)[1]!
    await expect(detailed.execute({ agentId: 'user.reviewer' }, {} as never)).rejects.toMatchObject(
      {
        code: 'agent.invalid',
        message: expect.stringContaining('Detail: name is required'),
      },
    )

    const passthrough = bridge({
      get: vi.fn(async () => {
        throw new ToolError(ToolErrorCode.ExecutionFailed, 'bridge exploded')
      }),
    })
    const toolError = createAgentTools(passthrough)[1]!
    await expect(
      toolError.execute({ agentId: 'user.reviewer' }, {} as never),
    ).rejects.toMatchObject({
      code: ToolErrorCode.ExecutionFailed,
      message: 'bridge exploded',
    })

    const plainError = bridge({
      get: vi.fn(() => Promise.reject(new Error('kaboom'))),
    })
    const wrapped = createAgentTools(plainError)[1]!
    await expect(wrapped.execute({ agentId: 'user.reviewer' }, {} as never)).rejects.toMatchObject({
      code: ToolErrorCode.ExecutionFailed,
      message: 'kaboom',
    })

    const nonError = bridge({
      get: vi.fn(() => Promise.reject('plain rejection')),
    })
    const fallback = createAgentTools(nonError)[1]!
    await expect(fallback.execute({ agentId: 'user.reviewer' }, {} as never)).rejects.toMatchObject(
      {
        code: ToolErrorCode.ExecutionFailed,
        message: 'Agent operation failed.',
      },
    )
  })

  it('covers empty lists, name fallbacks, draft-only details, and minimal patches', async () => {
    const emptyList = createAgentTools(bridge({ list: vi.fn(async () => ({ agents: [] })) }))[0]!
    expect(await emptyList.execute({}, {} as never)).toMatchObject({
      content: [{ type: 'text', text: 'No agents matched.' }],
    })

    const sparseSummary: AgentSummary = {
      agentId: 'user.sparse',
      name: { 'en-US': 'English only' },
      description: {},
      source: 'user',
      archived: true,
      status: 'draft',
      version: 0,
      hasDraft: true,
      modelMode: 'inherit',
      updatedAt: 0,
    }
    const listSparse = createAgentTools(
      bridge({ list: vi.fn(async () => ({ agents: [sparseSummary] })) }),
    )[0]!
    const listed = await listSparse.execute({}, {} as never)
    expect(listed.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('user.sparse | English only | user | draft archived |'),
    })

    const draftOnly: AgentDetail = {
      agentId: 'user.draft',
      source: 'user',
      archived: false,
      draft: {
        id: 'user.draft',
        ...fields,
        name: {},
        icon: 'sparkles',
        color: 'accent',
        pathPolicy: { write: ['src/**'] },
        delegation: {} as never,
        tags: ['review'],
      },
      validation: { ok: true, errors: [], warnings: [] },
    }
    const getDraft = createAgentTools(bridge({ get: vi.fn(async () => draftOnly) }))[1]!
    const draftResult = await getDraft.execute({ agentId: 'user.draft' }, {} as never)
    const draftText = draftResult.content[0]!
    const draftParsed = JSON.parse(draftText.type === 'text' ? draftText.text : '{}')
    expect(draftParsed).toMatchObject({
      agentId: 'user.draft',
      version: 0,
      hasDraft: true,
      definition: {
        icon: 'sparkles',
        color: 'accent',
        pathPolicy: { write: ['src/**'] },
        tags: ['review'],
      },
    })

    const bare: AgentDetail = {
      agentId: 'user.bare',
      source: 'user',
      archived: false,
      validation: { ok: false, errors: [], warnings: [] },
    }
    const getBare = createAgentTools(bridge({ get: vi.fn(async () => bare) }))[1]!
    const bareResult = await getBare.execute({ agentId: 'user.bare' }, {} as never)
    const bareText = bareResult.content[0]!
    const bareParsed = JSON.parse(bareText.type === 'text' ? bareText.text : '{}')
    expect(bareParsed).toMatchObject({ version: 0, hasDraft: false })
    expect(bareParsed.definition).toBeUndefined()

    const create = createAgentTools(bridge())[2]!
    expect(
      await create.describeForApproval?.(
        {
          name: { 'zh-CN': '写入者' },
          description: { 'zh-CN': '可以写' },
          instructions: 'Write.',
          permissions: 'ask',
          tools: { allow: ['write', 'execute'] },
        },
        {} as never,
      ),
    ).toEqual({
      summary: 'Create and publish agent "写入者" (permissions: ask; tools: write, execute).',
    })

    const bareCreate = createAgentTools(bridge({ create: vi.fn(async () => bare) }))[2]!
    const createdBare = await bareCreate.execute(
      { name: { 'zh-CN': 'x' }, description: { 'zh-CN': 'y' }, instructions: 'z' },
      {} as never,
    )
    expect(createdBare.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Created and published agent "user.bare" (user.bare, v0)'),
    })

    const update = createAgentTools(bridge())[3]!
    expect(await update.describeForApproval?.({ agentId: 'user.reviewer' }, {} as never)).toEqual({
      summary: 'Update and republish agent user.reviewer (fields: no fields).',
    })
    expect(
      await update.describeForApproval?.(
        { agentId: 'user.reviewer', instructions: undefined },
        {} as never,
      ),
    ).toEqual({
      summary: 'Update and republish agent user.reviewer (fields: no fields).',
    })
    const updatedBare = await update.execute({ agentId: 'user.reviewer' }, {} as never)
    expect(updatedBare.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Changed fields: no fields'),
    })
  })
})
