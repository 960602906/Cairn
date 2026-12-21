/** Agent / MCP 管理类宿主 RPC（从 host-main.ts 拆出以控制文件行数）。 */
import { z } from 'zod'
import {
  AgentCreationInput,
  AgentDetail,
  AgentSource,
  AgentSummary,
  AgentUpdateInput,
} from '../agents.js'
import { Id } from '../common.js'
import { McpServerDetail, McpServerInput, McpServerSummary } from '../mcp.js'

export const hostMainAdminMethods = {
  /**
   * Agent 管理（`list_agents` / `get_agent`）：宿主只读查询当前定义。
   * 会话由连接确定；内置 Agent 也可以查看。
   */
  'host.agent.list': {
    params: z.object({
      includeArchived: z.boolean().optional(),
      source: AgentSource.optional(),
      status: z.enum(['draft', 'published']).optional(),
      query: z.string().min(1).max(200).optional(),
    }),
    result: z.object({ agents: z.array(AgentSummary) }),
  },
  'host.agent.get': {
    params: z.object({ agentId: Id, version: z.number().int().positive().optional() }),
    result: AgentDetail,
  },
  /**
   * Agent 管理（`create_agent` / `update_agent`）：主进程校验后立即发布。内置 Agent 不能编辑；
   * 校验失败时不留下草稿。`host.agent.delete` 只删除从未被运行引用过的自定义 Agent。
   */
  'host.agent.create': {
    params: AgentCreationInput,
    result: AgentDetail,
  },
  'host.agent.update': {
    params: AgentUpdateInput,
    result: AgentDetail,
  },
  'host.agent.delete': {
    params: z.object({ agentId: Id }),
    result: z.object({}),
  },
  /**
   * MCP 管理（`list_mcp_servers` / `get_mcp_server`）：宿主只读查询已配置的 MCP 服务。
   */
  'host.mcp.list': {
    params: z.object({}),
    result: z.object({ servers: z.array(McpServerSummary) }),
  },
  'host.mcp.get': {
    params: z.object({ serverId: Id }),
    result: McpServerDetail,
  },
  /**
   * MCP 管理（`create_mcp_server` / `update_mcp_server` / `delete_mcp_server`）：主进程写入
   * `mcp_servers` 与凭据存储；与设置页共用同一套校验。
   */
  'host.mcp.create': {
    params: McpServerInput,
    result: McpServerDetail,
  },
  'host.mcp.update': {
    params: z.object({ serverId: Id, server: McpServerInput }),
    result: McpServerDetail,
  },
  'host.mcp.delete': {
    params: z.object({ serverId: Id }),
    result: z.object({}),
  },
} as const
