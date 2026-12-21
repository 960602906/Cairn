/**
 * MCP 工具按需发现与懒加载纯逻辑（M15-02）：
 * - 阈值判定（`auto` / `eager` / `lazy`）
 * - 缓存友好的稳定层 Server 目录摘要（< 2 KB）
 * - 零外部依赖、零模型调用的多字段确定性打分检索（`serverId`、`originalName`、`description`、参数名、`category`）
 * - 检索结果格式化与未加载工具 Schema Token 节省估算
 */
import {
  DEFAULT_MCP_LAZY_LOAD_THRESHOLD,
  type McpToolExposure,
  type McpToolLoadingConfig,
  type ToolCategory,
} from '@cairn/protocol'
import { estimateTokens } from './context-budget.js'

export const SEARCH_MCP_TOOLS_NAME = 'search_mcp_tools'
export const DEFAULT_MCP_SEARCH_LIMIT = 8
export const MAX_MCP_SEARCH_LIMIT = 15
export const MCP_CATALOG_MAX_CHARS = 1_800
export const MCP_CATALOG_TOOLS_PER_SERVER = 6

export interface McpToolSearchQuery {
  readonly query?: string | undefined
  readonly serverId?: string | undefined
  readonly category?: ToolCategory | undefined
  readonly limit?: number | undefined
}

/** 根据可用（已通过 Agent 白名单过滤的）MCP 工具数量与设置，判断是否启用按需懒加载。 */
export function shouldLazyLoadMcpTools(
  totalSelectedTools: number,
  config?: McpToolLoadingConfig,
): boolean {
  if (totalSelectedTools <= 0) return false
  const mode = config?.mode ?? 'auto'
  if (mode === 'eager') return false
  if (mode === 'lazy') return true
  const threshold = config?.threshold ?? DEFAULT_MCP_LAZY_LOAD_THRESHOLD
  return totalSelectedTools > threshold
}

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fa5]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

function schemaPropertyNames(inputSchema: Readonly<Record<string, unknown>>): string[] {
  const props = inputSchema['properties']
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return []
  return Object.keys(props)
}

function requiredPropertySet(inputSchema: Readonly<Record<string, unknown>>): Set<string> {
  const req = inputSchema['required']
  if (!Array.isArray(req)) return new Set()
  return new Set(req.filter((item): item is string => typeof item === 'string'))
}

function scoreTool(tool: McpToolExposure, rawQuery: string, tokens: readonly string[]): number {
  if (tokens.length === 0) return 1
  const nameLower = tool.name.toLowerCase()
  const origLower = tool.originalName.toLowerCase()
  const serverLower = tool.serverId.toLowerCase()
  const descLower = tool.description.toLowerCase()
  const propNames = schemaPropertyNames(tool.inputSchema).map((key) => key.toLowerCase())
  const normalizedQuery = rawQuery.trim().toLowerCase()

  let score = 0
  if (nameLower === normalizedQuery || origLower === normalizedQuery) score += 120
  else if (origLower.startsWith(normalizedQuery) || nameLower.startsWith(normalizedQuery)) {
    score += 70
  }

  let matchedTokens = 0
  for (const token of tokens) {
    let tokenScore = 0
    if (origLower === token || nameLower === token) tokenScore = Math.max(tokenScore, 60)
    else if (origLower.includes(token) || nameLower.includes(token)) {
      tokenScore = Math.max(tokenScore, 45)
    }
    if (serverLower === token) tokenScore = Math.max(tokenScore, 40)
    else if (serverLower.includes(token)) tokenScore = Math.max(tokenScore, 28)
    if (propNames.some((prop) => prop === token || prop.includes(token))) {
      tokenScore = Math.max(tokenScore, 22)
    }
    if (descLower.includes(token)) {
      tokenScore = Math.max(tokenScore, 25)
    }
    if (tool.category.toLowerCase() === token) {
      tokenScore = Math.max(tokenScore, 15)
    }
    if (tokenScore > 0) {
      matchedTokens += 1
      score += tokenScore
    }
  }
  if (matchedTokens === tokens.length && tokens.length > 1) score += 30
  return score
}

/** 在候选 MCP 工具集中按关键词、`serverId` 与 `category` 执行本地打分检索。 */
export function searchMcpTools(
  tools: readonly McpToolExposure[],
  input: McpToolSearchQuery,
): McpToolExposure[] {
  const limit = Math.max(
    1,
    Math.min(MAX_MCP_SEARCH_LIMIT, Math.trunc(input.limit ?? DEFAULT_MCP_SEARCH_LIMIT)),
  )
  const serverFilter = input.serverId?.trim().toLowerCase()
  const categoryFilter = input.category
  const rawQuery = input.query?.trim() ?? ''
  const tokens = tokenize(rawQuery)

  const candidates = tools.filter((tool) => {
    if (serverFilter && tool.serverId.toLowerCase() !== serverFilter) return false
    if (categoryFilter && tool.category !== categoryFilter) return false
    return true
  })

  if (tokens.length === 0) {
    return [...candidates].sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit)
  }

  const scored = candidates
    .map((tool) => ({ tool, score: scoreTool(tool, rawQuery, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))

  return scored.slice(0, limit).map((entry) => entry.tool)
}

/**
 * 生成放入系统提示词稳定层的紧凑 MCP Server 目录摘要（< 2 KB，按 `serverId` 字典序稳定排列，
 * 会话内不随激活集合变化，100% 保护系统提示词前缀缓存）。
 */
export function summarizeDeferredMcpCatalog(tools: readonly McpToolExposure[]): string {
  if (tools.length === 0) return ''
  const byServer = new Map<string, McpToolExposure[]>()
  for (const tool of tools) {
    const group = byServer.get(tool.serverId)
    if (group) group.push(tool)
    else byServer.set(tool.serverId, [tool])
  }
  const lines: string[] = []
  const sortedServers = [...byServer.keys()].sort((a, b) => a.localeCompare(b))
  for (const serverId of sortedServers) {
    const list = [...byServer.get(serverId)!].sort((a, b) =>
      a.originalName.localeCompare(b.originalName),
    )
    const sample = list.slice(0, MCP_CATALOG_TOOLS_PER_SERVER).map((t) => t.originalName)
    const rest = list.length - sample.length
    const suffix = rest > 0 ? `, +${rest} more` : ''
    lines.push(`- ${serverId} (${list.length} tools): ${sample.join(', ')}${suffix}`)
  }
  const joined = lines.join('\n')
  if (joined.length <= MCP_CATALOG_MAX_CHARS) return joined
  const suffix = '\n- ...(truncated)'
  return `${joined.slice(0, MCP_CATALOG_MAX_CHARS - suffix.length).trimEnd()}${suffix}`
}

/** 格式化 `search_mcp_tools` 的输出正文（英文，供模型阅读并在下一步直接调用）。 */
export function formatMcpSearchResults(
  matches: readonly McpToolExposure[],
  totalAvailable: number,
): string {
  if (matches.length === 0) {
    return `No MCP tools matched out of ${totalAvailable} available tools. Try broader keywords, omit category/serverId filters, or pass only serverId to browse a server's tools.`
  }
  const blocks = matches.map((tool) => {
    const props = schemaPropertyNames(tool.inputSchema)
    const req = requiredPropertySet(tool.inputSchema)
    const paramsText =
      props.length === 0 ? 'none' : props.map((key) => (req.has(key) ? `${key}*` : key)).join(', ')
    const desc = (tool.description || `MCP tool ${tool.originalName}`).replace(/\s+/g, ' ').trim()
    return `- ${tool.name} [server=${tool.serverId}, category=${tool.category}]\n  Description: ${desc}\n  Parameters (* = required): ${paramsText}`
  })
  return [
    `Activated ${matches.length} MCP tool(s) (out of ${totalAvailable} total). Their full schemas are now loaded and you can call them directly:`,
    ...blocks,
  ].join('\n\n')
}

export function estimateMcpToolTokens(tool: McpToolExposure): number {
  return estimateTokens(`${tool.name}\n${tool.description}\n${JSON.stringify(tool.inputSchema)}`)
}

/** 估算因延迟加载未激活 MCP 工具而节省的上下文 Token（扣除 `search_mcp_tools` 自身开销，不小于 0）。 */
export function estimateSavedMcpTokens(
  allSelected: readonly McpToolExposure[],
  activatedNames: ReadonlySet<string>,
  searchToolOverheadTokens = 140,
): number {
  let deferredTokens = 0
  for (const tool of allSelected) {
    if (!activatedNames.has(tool.name)) {
      deferredTokens += estimateMcpToolTokens(tool)
    }
  }
  return Math.max(0, deferredTokens - searchToolOverheadTokens)
}
