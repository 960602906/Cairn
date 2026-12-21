/**
 * 宿主侧的 MCP 工具代理（P0-3）：把主进程暴露的第三方工具注册成普通工具，交给权限流水线。
 *
 * 从这里拆出，避免 `host.ts` 继续膨胀；运行时只注入端点与错误回调。
 */
import {
  FORGET_TOOL,
  normalizeMcpTool,
  planToolVisible,
  REMEMBER_TOOL,
  SEARCH_MCP_TOOLS_NAME,
  taskListToolVisible,
  UPDATE_MEMORY_TOOL,
  ToolError,
  ToolErrorCode,
  toolSelected,
  type ToolRegistry,
} from '@cairn/core'
import {
  type HostForMain,
  type MainForHost,
  RpcError,
  type AgentDefinition,
  type McpToolExposure,
  type RpcEndpoint,
} from '@cairn/protocol'

const MCP_HOST_CALL_TIMEOUT_MS = 65_000

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

/** 注册 MCP 工具代理（根运行与委派子运行共用）。 */
export function createMcpToolRegistrar(
  endpoint: Pick<HostEndpoint, 'request'>,
  onError: (error: unknown) => void,
): (target: ToolRegistry, tools: readonly McpToolExposure[]) => void {
  return (target, tools) => {
    for (const tool of tools) {
      if (target.get(tool.name)) {
        onError(new Error(`MCP tool name conflicts with a builtin tool: ${tool.name}`))
        continue
      }
      target.register({
        name: tool.name,
        description: tool.description || `MCP tool ${tool.originalName}`,
        inputSchema: tool.inputSchema,
        category: tool.category,
        source: { kind: 'mcp', serverId: tool.serverId },
        trust: 'third-party',
        // MCP 工具没有内置的目标规范化：从参数中提取路径 / 命令目标，交给敏感文件、危险命令等
        // 守卫判定（P0-3）。提取是保守的，宁可多一次询问，不能漏掉真实目标。
        normalize: normalizeMcpTool(tool.inputSchema),
        async execute(input, ctx) {
          const result = await endpoint
            .request(
              'host.mcp.call',
              {
                serverId: tool.serverId,
                toolName: tool.originalName,
                input: input as Record<string, unknown>,
                maxOutputTokens: ctx.maxOutputTokens,
              },
              { timeoutMs: MCP_HOST_CALL_TIMEOUT_MS },
            )
            .catch((error: unknown) => {
              if (!(error instanceof RpcError)) throw error
              // 把主进程保留的具体原因（mcp.call_failed / mcp.timeout 等）交给模型与界面。
              const detail = error.params?.['detail']
              throw new ToolError(
                error.code,
                typeof detail === 'string' && detail !== '' ? detail : error.code,
                error.params ?? {},
              )
            })
          if (result.isError) {
            throw new ToolError(ToolErrorCode.ExecutionFailed, result.text)
          }
          return { content: [{ type: 'text', text: result.text }] }
        },
      })
    }
  }
}

export interface VisibleToolSpecsOptions {
  readonly lazyMcp?: boolean
  readonly activatedMcpNames?: ReadonlySet<string>
}

/** 当前模式与执行阶段下模型能看到的工具（计划 / 任务列表 / 记忆按模式过滤，MCP 按懒加载状态过滤）。 */
export function visibleToolSpecs(
  registry: ToolRegistry,
  agentDefinition: AgentDefinition | undefined,
  mode: 'normal' | 'plan',
  executing: boolean,
  options?: VisibleToolSpecsOptions,
) {
  const lazyMcp = options?.lazyMcp === true
  const activated = options?.activatedMcpNames
  return registry.specs((definition) => {
    if (definition.name === SEARCH_MCP_TOOLS_NAME) return lazyMcp
    if (lazyMcp && definition.source?.kind === 'mcp' && !activated?.has(definition.name)) {
      return false
    }
    return (
      planToolVisible(definition.name, mode, executing) &&
      taskListToolVisible(definition.name, mode, executing) &&
      // 计划轮不写记忆：这一轮只读并提出计划。
      (definition.name !== REMEMBER_TOOL || mode === 'normal') &&
      (definition.name !== FORGET_TOOL || mode === 'normal') &&
      (definition.name !== UPDATE_MEMORY_TOOL || mode === 'normal') &&
      toolSelected(agentDefinition?.tools, definition)
    )
  })
}
