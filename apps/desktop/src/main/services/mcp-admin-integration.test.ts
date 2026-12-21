import { describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { createMcpAdminTools } from '@cairn/tools'
import { RpcError, type McpServerInput } from '@cairn/protocol'
import { createMcpService, type McpCredentialStore } from './mcp-service.js'

function setup() {
  const storage = createMemoryStorage({ now: () => 100 })
  const secrets = new Map<string, string>()
  const credentials: McpCredentialStore = {
    set: vi.fn(async (ref, secret) => {
      secrets.set(ref, secret)
    }),
    delete: vi.fn(async (ref) => secrets.delete(ref)),
    resolve: vi.fn(async (ref) => {
      const value = secrets.get(ref)
      return value === undefined ? undefined : { apiKey: value }
    }),
    has: (ref) => secrets.has(ref),
  }
  const service = createMcpService({ storage, credentials, createId: () => 'srv-test' })
  const tools = createMcpAdminTools({
    list: async () => service.list({}),
    get: async (input: { serverId: string }) => service.get(input),
    create: async (input: McpServerInput) => service.add(input),
    update: async (input: { serverId: string; server: McpServerInput }) => service.update(input),
    delete: async (input: { serverId: string }) => service.remove(input),
  })
  return { storage, secrets, service, tools }
}

describe('MCP admin tools against mcp service', () => {
  it('persists a new server visible to list/get and removes on delete', async () => {
    const { storage, tools, service } = setup()
    const create = tools[2]!
    const list = tools[0]!
    await create.execute(
      { name: 'Demo', kind: 'stdio', command: 'echo', args: ['hello'] },
      {} as never,
    )
    await service.settled()
    expect(storage.mcpServers.list()).toHaveLength(1)
    const listText = (await list.execute({}, {} as never)).content[0]
    expect(listText?.type === 'text' ? listText.text : '').toContain('Demo')

    const remove = tools[4]!
    await remove.execute({ serverId: 'srv-test' }, {} as never)
    expect(storage.mcpServers.list()).toHaveLength(0)
  })

  it('rejects invalid transport fields with a tool error', async () => {
    const { tools } = setup()
    const create = tools[2]!
    await expect(create.execute({ name: 'Bad', kind: 'http' }, {} as never)).rejects.toMatchObject({
      code: 'mcp.invalid',
    })
    await expect(
      create.execute({ name: 'Bad', kind: 'http' }, {} as never),
    ).rejects.not.toBeInstanceOf(RpcError)
  })

  it('does not store chat-supplied env values', async () => {
    const { secrets, tools } = setup()
    const create = tools[2]!
    await expect(
      create.execute(
        {
          name: 'Env',
          kind: 'stdio',
          command: 'node',
          env: [{ name: 'SECRET', value: 'leak' }],
        },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: 'mcp.secrets_forbidden' })
    expect(secrets.size).toBe(0)
  })
})
