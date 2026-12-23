import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { McpManager } from '@cairn/mcp'
import type { ActivePluginBundle } from './plugin-bundle-contributions.js'
import { createPluginMcpBridge } from './plugin-mcp-bridge.js'

describe('plugin-mcp-bridge (M16-01)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('reports ownership for plugin server ids', () => {
    const manager = {
      get: vi.fn(),
      add: vi.fn(async () => ({ serverId: 'plugin:acme', status: 'connected', tools: [] })),
      remove: vi.fn(),
      call: vi.fn(async () => ({ text: 'ok', isError: false })),
    } as unknown as McpManager
    const bridge = createPluginMcpBridge({ manager })
    expect(bridge.owns('plugin:acme')).toBe(true)
    expect(bridge.owns('srv-1')).toBe(false)
  })

  it('refreshes ephemeral servers and routes tool calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cairn-plugin-mcp-'))
    dirs.push(root)
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'node', args: ['srv.js'] } } }),
    )
    const manager = {
      get: vi.fn((serverId: string) => ({
        serverId,
        status: 'connected',
        tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object' } }],
      })),
      add: vi.fn(async (spec: { serverId: string }) => ({
        serverId: spec.serverId,
        status: 'connected',
        tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object' } }],
      })),
      remove: vi.fn(),
      call: vi.fn(async () => ({ text: 'ok', isError: false })),
    } as unknown as McpManager
    const onToolsChanged = vi.fn()
    const bridge = createPluginMcpBridge({ manager, onToolsChanged })
    const active: ActivePluginBundle = {
      pluginId: 'acme.docs',
      installPath: root,
      executableAllowed: true,
      capabilities: {
        skills: [],
        rules: [],
        commands: [],
        agents: [],
        hookCommands: [],
        mcpServers: ['docs'],
        hasExecutable: true,
      },
      manifest: {
        schemaVersion: 1,
        id: 'acme.docs',
        version: '1',
        name: 'Docs',
        description: 'Docs',
        contributes: { mcp: './mcp.json' },
      },
    }
    await bridge.refresh([active])
    expect(manager.add).toHaveBeenCalled()
    expect(bridge.exposures().length).toBe(1)
    expect(onToolsChanged).toHaveBeenCalled()
    await expect(bridge.call('plugin:acme.docs', 'search', {})).resolves.toEqual({
      text: 'ok',
      isError: false,
    })
    await bridge.refresh([])
    expect(manager.remove).toHaveBeenCalled()
  })

  it('deduplicates tool exposure names and truncates long call results', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cairn-plugin-mcp-dup-'))
    dirs.push(root)
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          docs: { command: 'node', args: ['a.js'] },
          wiki: { command: 'node', args: ['b.js'] },
        },
      }),
    )
    const longText = 'x'.repeat(20_000)
    const manager = {
      get: vi.fn((serverId: string) => ({
        serverId,
        status: 'connected' as const,
        tools: [
          { name: 'search', description: 'Search', inputSchema: { type: 'object' } },
          { name: 'search-extra', description: 'Search2', inputSchema: { type: 'object' } },
        ],
      })),
      add: vi.fn(async (spec: { serverId: string }) => ({
        serverId: spec.serverId,
        status: 'connected' as const,
        tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object' } }],
      })),
      remove: vi.fn(),
      call: vi.fn(async () => ({ text: longText, isError: false })),
    } as unknown as McpManager
    const bridge = createPluginMcpBridge({ manager })
    const active: ActivePluginBundle = {
      pluginId: 'acme.docs',
      installPath: root,
      executableAllowed: true,
      capabilities: {
        skills: [],
        rules: [],
        commands: [],
        agents: [],
        hookCommands: [],
        mcpServers: ['docs', 'wiki'],
        hasExecutable: true,
      },
      manifest: {
        schemaVersion: 1,
        id: 'acme.docs',
        version: '1',
        name: 'Docs',
        description: 'Docs',
        contributes: { mcp: './mcp.json' },
      },
    }
    await bridge.refresh([active])
    const exposures = bridge.exposures()
    const names = exposures.map((item) => item.name)
    expect(new Set(names).size).toBe(names.length)
    await expect(bridge.call('plugin:missing', 'search', {})).rejects.toThrow(/not found/)
    const serverId = exposures[0]?.serverId ?? 'plugin:acme.docs:docs'
    const truncated = await bridge.call(serverId, 'search', {}, 100)
    expect(truncated.text).toContain('[Output truncated]')
    expect(truncated.text.length).toBeLessThan(longText.length)
    const addCalls = vi.mocked(manager.add).mock.calls.length
    await bridge.refresh([active])
    expect(vi.mocked(manager.add).mock.calls.length).toBe(addCalls)
  })

  it('skips disconnected servers and suffixes duplicate exposure names across plugins', async () => {
    const rootA = mkdtempSync(join(tmpdir(), 'cairn-plugin-mcp-a-'))
    const rootB = mkdtempSync(join(tmpdir(), 'cairn-plugin-mcp-b-'))
    dirs.push(rootA, rootB)
    for (const root of [rootA, rootB]) {
      writeFileSync(
        join(root, 'mcp.json'),
        JSON.stringify({ mcpServers: { docs: { command: 'node' } } }),
      )
    }
    let connected = true
    const manager = {
      get: vi.fn((serverId: string) =>
        connected
          ? {
              serverId,
              status: 'connected',
              tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object' } }],
            }
          : { serverId, status: 'disconnected', tools: [] },
      ),
      add: vi.fn(),
      remove: vi.fn(),
      call: vi.fn(),
    } as unknown as McpManager
    const bridge = createPluginMcpBridge({ manager })
    const bundleFor = (pluginId: string, installPath: string): ActivePluginBundle => ({
      pluginId,
      installPath,
      executableAllowed: true,
      capabilities: {
        skills: [],
        rules: [],
        commands: [],
        agents: [],
        hookCommands: [],
        mcpServers: ['docs'],
        hasExecutable: true,
      },
      manifest: {
        schemaVersion: 1,
        id: pluginId,
        version: '1',
        name: pluginId,
        description: pluginId,
        contributes: { mcp: './mcp.json' },
      },
    })
    await bridge.refresh([bundleFor('acme.one', rootA), bundleFor('acme.two', rootB)])
    const names = bridge.exposures().map((item) => item.name)
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
    expect(names.some((name) => name.endsWith('_2'))).toBe(true)

    connected = false
    expect(bridge.exposures()).toEqual([])
  })

  it('falls back to the tool token when MCP tool names sanitize to empty', async () => {
    const manager = {
      get: vi.fn(() => ({
        serverId: 'plugin:acme',
        status: 'connected' as const,
        tools: [{ name: '!!!', description: 'Odd', inputSchema: { type: 'object' } }],
      })),
      add: vi.fn(),
      remove: vi.fn(),
      call: vi.fn(),
    } as unknown as McpManager
    const bridge = createPluginMcpBridge({ manager })
    const root = mkdtempSync(join(tmpdir(), 'cairn-plugin-mcp-empty-'))
    dirs.push(root)
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'node' } } }),
    )
    await bridge.refresh([
      {
        pluginId: 'acme.docs',
        installPath: root,
        executableAllowed: true,
        capabilities: {
          skills: [],
          rules: [],
          commands: [],
          agents: [],
          hookCommands: [],
          mcpServers: ['docs'],
          hasExecutable: true,
        },
        manifest: {
          schemaVersion: 1,
          id: 'acme.docs',
          version: '1',
          name: 'Docs',
          description: 'Docs',
          contributes: { mcp: './mcp.json' },
        },
      },
    ])
    expect(bridge.exposures()[0]?.name).toContain('_tool')
  })
})
