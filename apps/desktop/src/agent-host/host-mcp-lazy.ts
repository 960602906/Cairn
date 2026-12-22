/**
 * 宿主侧 MCP 工具按需发现与懒加载控制器（M15-02）：
 * - 当当前 Agent 选中的 MCP 工具数超出阈值（默认 > 15，或设置为 `lazy`）时，不再把所有第三方工具 Schema
 *   一次性发给模型，而是注册只读元工具 `search_mcp_tools`，并在系统提示词稳定层注入紧凑 Server 目录摘要。
 * - 模型调用 `search_mcp_tools` 命中后，目标工具立即记入本运行 `activatedNames`，并经 `RunEngine.refreshTools`
 *   在同一轮的下一模型步骤直接暴露给模型（仍完整经过权限引擎 `third-party` 审批与 Hooks）。
 */
import { z } from 'zod'
import {
  DEFAULT_MCP_SEARCH_LIMIT,
  estimateSavedMcpTokens,
  formatMcpSearchResults,
  formatZodIssues,
  MAX_MCP_SEARCH_LIMIT,
  SEARCH_MCP_TOOLS_NAME,
  searchMcpTools,
  shouldLazyLoadMcpTools,
  summarizeDeferredMcpCatalog,
  ToolError,
  ToolErrorCode,
  toolSelected,
  type RuntimeToolSpec,
  type ToolDefinition,
  type ToolRegistry,
} from '@cairn/core'
import {
  ToolCategory,
  type AgentDefinition,
  type McpToolExposure,
  type McpToolLoadingConfig,
  type RunSnapshotMcpTools,
} from '@cairn/protocol'
import { visibleToolSpecs } from './host-mcp-tools.js'

const SearchInputSchema = z.object({
  query: z.string().max(200).optional(),
  serverId: z.string().max(128).optional(),
  category: ToolCategory.optional(),
  limit: z.number().int().min(1).max(MAX_MCP_SEARCH_LIMIT).optional(),
})

const SEARCH_JSON_SCHEMA = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description:
        'Keywords matching MCP tool names, descriptions, or parameter names (for example "postgres query" or "create issue").',
    },
    serverId: {
      type: 'string',
      description: 'Optional MCP server ID to restrict search or list tools from one server.',
    },
    category: {
      type: 'string',
      enum: ['read', 'write', 'execute', 'network', 'delegate'],
      description: 'Optional tool category filter.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_MCP_SEARCH_LIMIT,
      description: `Maximum tools to activate (default ${DEFAULT_MCP_SEARCH_LIMIT}).`,
    },
  },
  additionalProperties: false,
} as const

export interface McpLazyControllerOptions {
  readonly registry: ToolRegistry
  readonly tools: readonly McpToolExposure[]
  readonly getAgentDefinition: () => AgentDefinition | undefined
  readonly config?: McpToolLoadingConfig | undefined
}

export interface McpLazyController {
  readonly lazy: boolean
  readonly deferredCatalog: string | undefined
  visibleSpecs(mode: 'normal' | 'plan', executing: boolean): RuntimeToolSpec[]
  refreshTools(): RuntimeToolSpec[] | undefined
  snapshotStats(): RunSnapshotMcpTools | undefined
}

export function createMcpLazyController(options: McpLazyControllerOptions): McpLazyController {
  const { registry, tools, getAgentDefinition, config } = options
  const selectedTools = (): McpToolExposure[] => {
    const selection = getAgentDefinition()?.tools
    return tools.filter((tool) =>
      toolSelected(selection, {
        name: tool.name,
        category: tool.category,
        source: { kind: 'mcp', serverId: tool.serverId },
      }),
    )
  }

  const initialSelected = selectedTools()
  const lazy = shouldLazyLoadMcpTools(initialSelected.length, config)
  const deferredCatalog = lazy ? summarizeDeferredMcpCatalog(initialSelected) : undefined
  const activatedNames = new Set<string>()
  let dirty = false
  let lastMode: 'normal' | 'plan' = 'normal'
  let lastExecuting = false

  if (lazy && !registry.get(SEARCH_MCP_TOOLS_NAME)) {
    const searchTool: ToolDefinition = {
      name: SEARCH_MCP_TOOLS_NAME,
      description:
        'Search and activate deferred MCP tools by keyword, serverId, or category. Call this before using an MCP tool listed under "Deferred MCP tools"; matched tools become available immediately on the next step.',
      inputSchema: SEARCH_JSON_SCHEMA,
      category: 'read',
      source: { kind: 'builtin' },
      trust: 'builtin',
      parallel: true,
      async execute(rawInput) {
        const parsed = SearchInputSchema.safeParse(rawInput ?? {})
        if (!parsed.success) {
          throw new ToolError(ToolErrorCode.InvalidInput, formatZodIssues(parsed.error))
        }
        const pool = selectedTools()
        const matches = searchMcpTools(pool, parsed.data)
        for (const match of matches) {
          if (!activatedNames.has(match.name)) {
            activatedNames.add(match.name)
            dirty = true
          }
        }
        return {
          content: [{ type: 'text', text: formatMcpSearchResults(matches, pool.length) }],
        }
      },
    }
    registry.register(searchTool)
  }

  const computeSpecs = (mode: 'normal' | 'plan', executing: boolean): RuntimeToolSpec[] => {
    lastMode = mode
    lastExecuting = executing
    return visibleToolSpecs(registry, getAgentDefinition(), mode, executing, {
      lazyMcp: lazy,
      activatedMcpNames: activatedNames,
    })
  }

  return {
    lazy,
    deferredCatalog,
    visibleSpecs: computeSpecs,
    refreshTools() {
      if (!dirty) return undefined
      dirty = false
      return computeSpecs(lastMode, lastExecuting)
    },
    snapshotStats() {
      const pool = selectedTools()
      if (pool.length === 0) return undefined
      const activeCount = lazy
        ? pool.filter((tool) => activatedNames.has(tool.name)).length
        : pool.length
      return {
        total: pool.length,
        activated: activeCount,
        lazy,
        savedTokens: lazy ? estimateSavedMcpTokens(pool, activatedNames) : 0,
      }
    },
  }
}
