/**
 * 插件包 MCP 临时连接：serverId 为 `plugin:<pluginId>`（单服务）或 `plugin:<pluginId>:<key>`。
 */
import type { McpManager } from '@cairn/mcp'
import type { McpToolExposure } from '@cairn/protocol'
import {
  loadPluginMcpSpecs,
  type ActivePluginBundle,
  type PluginMcpServerSpec,
} from './plugin-bundle-contributions.js'

const toolToken = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'tool'

function uniqueToolName(server: string, tool: string, used: Set<string>): string {
  const base = `mcp_${toolToken(server)}_${toolToken(tool)}`.slice(0, 64)
  let candidate = base
  let index = 2
  while (used.has(candidate)) {
    const suffix = `_${index}`
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`
    index += 1
  }
  used.add(candidate)
  return candidate
}

export interface PluginMcpBridgeOptions {
  readonly manager: McpManager
  readonly onToolsChanged?: () => void
}

export interface PluginMcpBridge {
  refresh(bundles: readonly ActivePluginBundle[]): Promise<void>
  exposures(): readonly McpToolExposure[]
  owns(serverId: string): boolean
  call(
    serverId: string,
    toolName: string,
    input: Readonly<Record<string, unknown>>,
    maxOutputTokens?: number,
  ): Promise<{ text: string; isError: boolean }>
}

export function createPluginMcpBridge(options: PluginMcpBridgeOptions): PluginMcpBridge {
  const tracked = new Map<string, PluginMcpServerSpec>()
  let signatures = ''

  const rebuildExposures = (): McpToolExposure[] => {
    const used = new Set<string>()
    const result: McpToolExposure[] = []
    for (const item of [...tracked.values()].sort((a, b) => a.serverId.localeCompare(b.serverId))) {
      const state = options.manager.get(item.serverId)
      if (state?.status !== 'connected') continue
      for (const tool of state.tools) {
        result.push({
          name: uniqueToolName(item.serverKey, tool.name, used),
          description: tool.description,
          inputSchema: { ...tool.inputSchema },
          serverId: item.serverId,
          originalName: tool.name,
          category: 'network',
        })
      }
    }
    return result
  }

  return {
    async refresh(bundles) {
      const specs = loadPluginMcpSpecs(bundles)
      const nextSig = specs
        .map((s) => `${s.serverId}:${JSON.stringify(s.spec.transport)}`)
        .join('|')
      if (nextSig === signatures) return
      for (const serverId of tracked.keys()) {
        options.manager.remove(serverId)
      }
      tracked.clear()
      for (const spec of specs) {
        tracked.set(spec.serverId, spec)
        await options.manager.add(spec.spec)
      }
      signatures = nextSig
      options.onToolsChanged?.()
    },

    exposures: rebuildExposures,

    owns(serverId) {
      return serverId.startsWith('plugin:')
    },

    async call(serverId, toolName, input, maxOutputTokens) {
      if (!tracked.has(serverId)) {
        throw new Error(`plugin mcp server not found: ${serverId}`)
      }
      const result = await options.manager.call(serverId, toolName, input)
      const maxChars = Math.max(1_000, (maxOutputTokens ?? 4_000) * 4)
      const text =
        result.text.length <= maxChars
          ? result.text
          : `${result.text.slice(0, Math.floor(maxChars * 0.6))}\n\n[Output truncated]\n\n${result.text.slice(-Math.floor(maxChars * 0.3))}`
      return { text, isError: result.isError }
    },
  }
}
