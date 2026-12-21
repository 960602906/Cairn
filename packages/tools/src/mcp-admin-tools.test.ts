import { createToolRegistry, ToolError } from '@cairn/core'
import type { McpServerDetail, McpServerSummary } from '@cairn/protocol'
import { RpcError } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import { createMcpAdminTools, rejectSecretFields, type McpAdminBridge } from './mcp-admin-tools.js'

const summary: McpServerSummary = {
  serverId: 'srv-1',
  name: 'Fixture',
  kind: 'stdio',
  enabled: true,
  status: 'connected',
  toolCount: 2,
  updatedAt: 1,
}

const detail: McpServerDetail = {
  ...summary,
  env: [{ name: 'API_KEY', configured: true }],
  auth: 'none',
  tokenConfigured: false,
  tools: [],
  command: 'node',
  args: ['server.js'],
}

function bridge(overrides: Partial<McpAdminBridge> = {}): McpAdminBridge {
  return {
    list: vi.fn(async () => ({ servers: [summary] })),
    get: vi.fn(async () => detail),
    create: vi.fn(async () => ({ ...detail, serverId: 'srv-new' })),
    update: vi.fn(async () => detail),
    delete: vi.fn(async () => ({})),
    ...overrides,
  }
}

describe('mcp admin tools', () => {
  it('registers all five tools', () => {
    const registry = createToolRegistry()
    for (const tool of createMcpAdminTools(bridge())) registry.register(tool)
    expect(registry.list().map((tool) => tool.name)).toEqual([
      'list_mcp_servers',
      'get_mcp_server',
      'create_mcp_server',
      'update_mcp_server',
      'delete_mcp_server',
    ])
  })

  it('lists servers and returns sanitized detail without secrets', async () => {
    const admin = bridge()
    const tools = createMcpAdminTools(admin)
    const list = tools[0]!
    const listResult = await list.execute({}, {} as never)
    expect(admin.list).toHaveBeenCalled()
    expect(listResult.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('srv-1 | Fixture'),
    })

    const get = tools[1]!
    const getResult = await get.execute({ serverId: 'srv-1' }, {} as never)
    const text = getResult.content[0]?.type === 'text' ? getResult.content[0].text : ''
    const parsed = JSON.parse(text)
    expect(parsed).toMatchObject({
      serverId: 'srv-1',
      env: [{ name: 'API_KEY', configured: true }],
      tokenConfigured: false,
    })
    expect(text).not.toContain('secret')
  })

  it('creates with approval preview and rejects secrets in chat', async () => {
    const admin = bridge()
    const tools = createMcpAdminTools(admin)
    const create = tools[2]!
    const preview = await create.describeForApproval?.(
      { name: 'Linear', kind: 'http', url: 'https://mcp.example' },
      {} as never,
    )
    expect(preview?.summary).toContain('Linear')

    await create.execute(
      { name: 'Linear', kind: 'stdio', command: 'npx', args: ['-y', 'mcp'] },
      {} as never,
    )
    expect(admin.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Linear', command: 'npx' }),
    )

    await expect(
      create.execute({ name: 'x', kind: 'http', url: 'https://a', token: 'sekrit' }, {} as never),
    ).rejects.toMatchObject({ code: 'mcp.secrets_forbidden' })

    expect(() => rejectSecretFields({ env: [{ name: 'API_KEY', value: 'no' }] })).toThrow(ToolError)
  })

  it('merges partial updates and deletes by id', async () => {
    const admin = bridge()
    const tools = createMcpAdminTools(admin)
    const update = tools[3]!
    await update.execute({ serverId: 'srv-1', name: 'Renamed' }, {} as never)
    expect(admin.get).toHaveBeenCalledWith({ serverId: 'srv-1' })
    expect(admin.update).toHaveBeenCalledWith({
      serverId: 'srv-1',
      server: expect.objectContaining({ name: 'Renamed', kind: 'stdio', command: 'node' }),
    })

    const remove = tools[4]!
    const delPreview = await remove.describeForApproval?.({ serverId: 'srv-1' }, {} as never)
    expect(delPreview?.summary).toContain('srv-1')
    await remove.execute({ serverId: 'srv-1' }, {} as never)
    expect(admin.delete).toHaveBeenCalledWith({ serverId: 'srv-1' })
  })

  it('rejects incomplete transport before calling the bridge', async () => {
    const admin = bridge()
    const create = createMcpAdminTools(admin)[2]!
    await expect(create.execute({ name: 'X', kind: 'http' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.invalid',
    })
    await expect(create.execute({ name: 'X', kind: 'stdio' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.invalid',
    })
    await expect(
      create.execute({ name: 'X', kind: 'http', url: 'https://x', auth: 'header' }, {} as never),
    ).rejects.toMatchObject({ code: 'mcp.invalid' })
    expect(admin.create).not.toHaveBeenCalled()
  })

  it('rejects invalid http urls before calling the bridge', async () => {
    const admin = bridge()
    const create = createMcpAdminTools(admin)[2]!
    await expect(
      create.execute({ name: 'X', kind: 'http', url: 'not a url' }, {} as never),
    ).rejects.toMatchObject({
      code: 'mcp.invalid',
      message: expect.stringMatching(/url must be a valid http or https URL/i),
    })
    await expect(
      create.execute({ name: 'X', kind: 'http', url: 'ftp://files.example' }, {} as never),
    ).rejects.toMatchObject({
      code: 'mcp.invalid',
      message: expect.stringContaining('url'),
    })
    const httpDetail: McpServerDetail = {
      ...detail,
      kind: 'http',
      url: 'https://example/mcp',
      command: undefined,
      args: undefined,
    }
    const updateBridge = bridge({ get: vi.fn(async () => httpDetail) })
    const updateTool = createMcpAdminTools(updateBridge)[3]!
    await expect(
      updateTool.execute({ serverId: 'srv-1', url: 'not a url' }, {} as never),
    ).rejects.toMatchObject({
      code: 'mcp.invalid',
      message: expect.stringContaining('url'),
    })
    expect(admin.create).not.toHaveBeenCalled()
    expect(updateBridge.update).not.toHaveBeenCalled()
  })

  it('maps secret rejection and unknown RPC codes', async () => {
    const create = createMcpAdminTools(bridge())[2]!
    await expect(
      create.execute({ name: 'X', kind: 'stdio', command: 'c', token: 'secret' }, {} as never),
    ).rejects.toMatchObject({ code: 'mcp.secrets_forbidden' })

    const get = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.custom', { detail: 'boom' })
        }),
      }),
    )[1]!
    await expect(get.execute({ serverId: 'x' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.custom',
      message: expect.stringContaining('boom'),
    })
  })

  it('translates RpcError into readable tool errors', async () => {
    const tools = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.not_found', { serverId: 'missing' })
        }),
      }),
    )
    const get = tools[1]!
    await expect(get.execute({ serverId: 'missing' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.not_found',
      message: expect.stringContaining('list_mcp_servers'),
    })
    await expect(get.execute({ serverId: 'missing' }, {} as never)).rejects.toBeInstanceOf(
      ToolError,
    )
  })

  it('reports empty list', async () => {
    const tools = createMcpAdminTools(bridge({ list: vi.fn(async () => ({ servers: [] })) }))
    const result = await tools[0]!.execute({}, {} as never)
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('No MCP servers') })
  })

  it('mentions Settings credentials when auth or env secrets are missing', async () => {
    const bearerDetail: McpServerDetail = {
      ...detail,
      auth: 'bearer',
      env: [{ name: 'TOKEN', configured: false }],
    }
    const tools = createMcpAdminTools(
      bridge({
        create: vi.fn(async () => bearerDetail),
      }),
    )
    const create = tools[2]!
    const result = await create.execute(
      { name: 'Remote', kind: 'http', url: 'https://mcp.example', auth: 'bearer' },
      {} as never,
    )
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('configure them in Settings → MCP')

    const plain = createMcpAdminTools(
      bridge({
        create: vi.fn(async () => ({
          ...detail,
          auth: 'none' as const,
          env: [{ name: 'X', configured: true }],
        })),
      }),
    )[2]!
    const plainText = (
      await plain.execute({ name: 'Local', kind: 'stdio', command: 'node' }, {} as never)
    ).content[0]
    expect(plainText?.type === 'text' ? plainText.text : '').toContain(
      'Check connection status in Settings',
    )
  })

  it('serializes optional fields and update-only env changes', async () => {
    const httpDetail: McpServerDetail = {
      serverId: 'srv-http',
      name: 'Http',
      kind: 'http',
      enabled: true,
      status: 'error',
      error: { code: 'mcp.call_failed', message: 'timeout' },
      toolCount: 0,
      updatedAt: 2,
      url: 'https://example/mcp',
      auth: 'header',
      headerName: 'X-Api-Key',
      tokenConfigured: true,
      env: [],
      tools: [
        {
          name: 'http.tool',
          originalName: 'tool',
          description: '',
          inputSchema: {},
          category: 'network',
          effect: 'ask',
        },
      ],
    }
    const get = createMcpAdminTools(bridge({ get: vi.fn(async () => httpDetail) }))[1]!
    const getOutput = await get.execute({ serverId: 'srv-http' }, {} as never)
    const getText = getOutput.content[0]?.type === 'text' ? getOutput.content[0].text : '{}'
    const parsed = JSON.parse(getText)
    expect(parsed).toMatchObject({
      url: 'https://example/mcp',
      headerName: 'X-Api-Key',
      error: { code: 'mcp.call_failed' },
    })

    const admin = bridge()
    const update = createMcpAdminTools(admin)[3]!
    await update.execute(
      { serverId: 'srv-1', env: [{ name: 'NEW_VAR' }], enabled: false },
      {} as never,
    )
    expect(admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({
          enabled: false,
          env: [{ name: 'NEW_VAR' }],
        }),
      }),
    )
  })

  it('rejects nested secret fields and maps RPC reason without detail', async () => {
    expect(() => rejectSecretFields({ server: { token: 'x' } })).toThrow(ToolError)
    const get = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.invalid', { reason: 'disabled' })
        }),
      }),
    )[1]!
    await expect(get.execute({ serverId: 'srv-1' }, {} as never)).rejects.toMatchObject({
      message: expect.stringContaining('disabled'),
    })
    const fail = createMcpAdminTools(
      bridge({
        list: vi.fn(async () => {
          throw new Error('network down')
        }),
      }),
    )[0]!
    await expect(fail.execute({}, {} as never)).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'network down',
    })
  })

  it('uses fallback labels in approval previews', async () => {
    const tools = createMcpAdminTools(bridge())
    const createPreview = await tools[2]!.describeForApproval?.({}, {} as never)
    expect(createPreview?.summary).toContain('new server')
    const updatePreview = await tools[3]!.describeForApproval?.({ serverId: 'srv-1' }, {} as never)
    expect(updatePreview?.summary).toContain('no fields')
    const updateWithFields = await tools[3]!.describeForApproval?.(
      { serverId: 'srv-1', name: 'Renamed', enabled: false },
      {} as never,
    )
    expect(updateWithFields?.summary).toContain('name, enabled')
  })

  it('ignores non-object secret checks and maps RpcError hints', async () => {
    expect(() => rejectSecretFields(null)).not.toThrow()
    expect(() => rejectSecretFields(['token'])).not.toThrow()
    expect(() => rejectSecretFields('token')).not.toThrow()

    const getSecrets = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.secrets_forbidden', { detail: 'ignored' })
        }),
      }),
    )[1]!
    await expect(getSecrets.execute({ serverId: 'srv-1' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.secrets_forbidden',
      message: expect.stringContaining('Settings → MCP'),
    })

    const getInvalid = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.invalid', {})
        }),
      }),
    )[1]!
    await expect(getInvalid.execute({ serverId: 'srv-1' }, {} as never)).rejects.toMatchObject({
      message: expect.stringContaining('configuration is invalid'),
    })

    const getPlain = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.custom', {})
        }),
      }),
    )[1]!
    await expect(getPlain.execute({ serverId: 'srv-1' }, {} as never)).rejects.toMatchObject({
      message: expect.stringContaining('MCP operation failed (mcp.custom)'),
    })
  })

  it('passes clearToken through updates', async () => {
    const admin = bridge()
    const update = createMcpAdminTools(admin)[3]!
    await update.execute({ serverId: 'srv-1', clearToken: true }, {} as never)
    expect(admin.update).toHaveBeenCalledWith({
      serverId: 'srv-1',
      server: expect.objectContaining({ clearToken: true }),
    })
  })

  it('accepts valid https URLs and merges sparse server records on update', async () => {
    const admin = bridge()
    const create = createMcpAdminTools(admin)[2]!
    await create.execute(
      {
        name: 'Remote',
        kind: 'http',
        url: 'https://mcp.example/sse',
        auth: 'bearer',
        enabled: true,
      },
      {} as never,
    )
    expect(admin.create).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://mcp.example/sse',
        auth: 'bearer',
        enabled: true,
      }),
    )

    const bare: McpServerDetail = {
      serverId: 'srv-bare',
      name: 'Bare',
      kind: 'http',
      enabled: true,
      status: 'disconnected',
      toolCount: 0,
      updatedAt: 1,
      env: [],
      auth: 'none',
      tokenConfigured: false,
      tools: [],
      url: 'https://example/mcp',
    }
    const sparseBridge = bridge({ get: vi.fn(async () => bare) })
    const update = createMcpAdminTools(sparseBridge)[3]!
    await update.execute({ serverId: 'srv-bare', name: 'Renamed' }, {} as never)
    expect(sparseBridge.update).toHaveBeenCalledWith({
      serverId: 'srv-bare',
      server: expect.objectContaining({
        name: 'Renamed',
        kind: 'http',
        url: 'https://example/mcp',
      }),
    })
  })

  it('maps RpcError detail and not_found hints', async () => {
    const withEmptyDetail = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.not_found', { detail: '', reason: 'gone' })
        }),
      }),
    )[1]!
    await expect(withEmptyDetail.execute({ serverId: 'x' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.not_found',
      message: expect.stringMatching(/list_mcp_servers|gone/),
    })

    const withTools = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => ({
          ...detail,
          error: { code: 'mcp.call_failed', message: 'timeout' },
          cwd: '/tmp',
          headerName: 'X-Key',
          url: 'https://example',
          kind: 'http' as const,
          tools: [
            {
              name: 't1',
              originalName: 'tool',
              description: '',
              inputSchema: {},
              category: 'network' as const,
              effect: 'ask' as const,
            },
          ],
        })),
      }),
    )[1]!
    const parsed = JSON.parse(
      ((await withTools.execute({ serverId: 'srv-1' }, {} as never)).content[0] as { text: string })
        .text,
    )
    expect(parsed).toMatchObject({
      error: { code: 'mcp.call_failed' },
      cwd: '/tmp',
      url: 'https://example',
      tools: [{ name: 't1' }],
    })
  })

  it('skips malformed env entries when scanning for secrets', async () => {
    expect(() => rejectSecretFields({ env: [null, 'x', { name: 'OK' }] })).not.toThrow()
    await expect(
      createMcpAdminTools(bridge())[2]!.execute(
        {
          name: 'X',
          kind: 'stdio',
          command: 'c',
          env: [{ name: 'A', value: 1 as unknown as string }],
        },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: 'mcp.secrets_forbidden' })
  })

  it('covers merge branches, optional fields, and error fallbacks', async () => {
    const admin = bridge()
    const tools = createMcpAdminTools(admin)
    const create = tools[2]!
    await create.execute(
      {
        name: 'Stdio',
        kind: 'stdio',
        command: 'node',
        cwd: '/work',
        headerName: 'ignored',
      },
      {} as never,
    )
    expect(admin.create).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/work', name: 'Stdio' }),
    )

    await expect(
      create.execute(
        {
          name: 'Hdr',
          kind: 'http',
          url: 'https://mcp.example',
          auth: 'header',
          headerName: '   ',
        },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: 'mcp.invalid' })

    const richDetail: McpServerDetail = {
      ...detail,
      cwd: '/tmp',
      headerName: 'X-Api-Key',
      kind: 'http',
      url: 'https://example/mcp',
      command: undefined,
      args: ['a'],
      auth: 'header',
    }
    const richBridge = bridge({ get: vi.fn(async () => richDetail) })
    const update = createMcpAdminTools(richBridge)[3]!
    const preview = await update.describeForApproval?.({}, {} as never)
    expect(preview?.summary).toContain('Update MCP server')

    await update.execute(
      {
        serverId: 'srv-1',
        command: 'ignored',
        args: ['b'],
        cwd: '/new',
        headerName: 'X-Other',
      },
      {} as never,
    )
    expect(richBridge.update).toHaveBeenCalledWith({
      serverId: 'srv-1',
      server: expect.objectContaining({
        command: 'ignored',
        args: ['b'],
        cwd: '/new',
        headerName: 'X-Other',
      }),
    })

    await update.execute({ serverId: 'srv-1', name: 'Only name' }, {} as never)
    expect(richBridge.update).toHaveBeenCalledWith({
      serverId: 'srv-1',
      server: expect.objectContaining({ cwd: '/tmp', headerName: 'X-Api-Key', args: ['a'] }),
    })

    const getRpc = createMcpAdminTools(
      bridge({
        get: vi.fn(async () => {
          throw new RpcError('mcp.read_failed')
        }),
      }),
    )[1]!
    await expect(getRpc.execute({ serverId: 'srv-1' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.read_failed',
    })

    const getPlain = createMcpAdminTools(
      bridge({
        list: vi.fn(async () => {
          throw 'plain failure'
        }),
      }),
    )[0]!
    await expect(getPlain.execute({}, {} as never)).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'MCP operation failed.',
    })
  })
})
