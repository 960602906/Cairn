/**
 * 宿主侧的记忆工具（M7-03、M10-01、M10-03）：把主进程的记忆读写转成模型可用的工具。
 *
 * 从这里拆出，避免 `host.ts` 继续膨胀；运行时只注入端点、运行与 Agent 引用。
 */
import {
  registerForgetTool,
  registerRecallTool,
  registerRememberTool,
  registerUpdateMemoryTool,
  ToolError,
  ToolErrorCode,
  type ToolRegistry,
} from '@cairn/core'
import {
  type AgentDefinition,
  type HostForMain,
  type MainForHost,
  RpcError,
  type MemoryScope,
  type RunAgentRef,
  type RpcEndpoint,
} from '@cairn/protocol'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

type MemoryPolicy = NonNullable<AgentDefinition['memory']>

export interface MemoryClient {
  remember(
    runId: string,
    agent: RunAgentRef,
    input: { readonly scope: MemoryScope; readonly content: string },
  ): Promise<{ memoryId: string; status: 'proposed' | 'active' }>
  recall(
    agent: RunAgentRef,
    query: string,
    limit?: number,
  ): Promise<{ entries: readonly { memoryId: string; scope: MemoryScope; content: string }[] }>
  forget(
    runId: string,
    agent: RunAgentRef,
    input: { readonly memoryId: string },
  ): Promise<{ memoryId: string }>
  update(
    runId: string,
    agent: RunAgentRef,
    input: { readonly memoryId: string; readonly content: string },
  ): Promise<{ memoryId: string; supersededBy: string }>
}

/** 把主进程的记忆拒绝原因转成模型能读懂的短语。 */
function memoryReason(error: RpcError): string {
  switch (error.code) {
    case 'memory.scope_not_allowed':
      return 'the requested scope is not enabled for this agent'
    case 'memory.disabled':
      return 'memory is turned off for this agent'
    case 'memory.not_found':
      return 'the note does not exist or is not visible in this session'
    case 'memory.not_active':
      return 'only active notes can be corrected'
    default:
      return error.code
  }
}

export function createMemoryClient(endpoint: Pick<HostEndpoint, 'request'>): MemoryClient {
  return {
    /** 转交主进程写入记忆（M7-03）：拒绝原因（策略或范围变化）转成工具失败交给模型。 */
    async remember(runId, agent, input) {
      try {
        return await endpoint.request('host.memory.remember', {
          runId,
          agent,
          scope: input.scope,
          content: input.content,
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        const reason =
          error.code === 'memory.scope_not_allowed'
            ? 'the requested scope is not enabled for this agent'
            : error.code === 'memory.disabled'
              ? 'memory is turned off for this agent'
              : error.code
        throw new ToolError(ToolErrorCode.ExecutionFailed, `Memory was not saved: ${reason}.`, {
          code: error.code,
        })
      }
    },

    /** 按需检索记忆（M10-03）：读工具，`never` 的只读 Agent 也能用。 */
    async recall(agent, query, limit) {
      try {
        return await endpoint.request('host.memory.recall', {
          agent,
          query,
          ...(limit === undefined ? {} : { limit }),
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Memory recall failed: ${memoryReason(error)}.`,
          { code: error.code },
        )
      }
    },

    /** 转交主进程遗忘一条记忆（M10-01）：拒绝原因转成工具失败交给模型。 */
    async forget(runId, agent, input) {
      try {
        return await endpoint.request('host.memory.forget', {
          runId,
          agent,
          memoryId: input.memoryId,
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Memory was not forgotten: ${memoryReason(error)}.`,
          { code: error.code },
        )
      }
    },

    /** 转交主进程更正一条记忆（M10-01）：新条目取代旧条目。 */
    async update(runId, agent, input) {
      try {
        return await endpoint.request('host.memory.update', {
          runId,
          agent,
          memoryId: input.memoryId,
          content: input.content,
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Memory was not updated: ${memoryReason(error)}.`,
          { code: error.code },
        )
      }
    },
  }
}

export interface MemoryToolRegistration {
  readonly registry: ToolRegistry
  readonly client: MemoryClient
  readonly runId: string
  readonly agent: RunAgentRef
  readonly policy: MemoryPolicy | undefined
  readonly mode: 'interactive' | 'unattended'
}

/**
 * 注册记忆工具：写入 / 遗忘 / 更正共享同一套闸门，`never` 不登记；回忆是只读的，
 * 只要有可用范围就登记（M10-03）。
 */
export function registerMemoryTools(options: MemoryToolRegistration): {
  rememberEnabled: boolean
  recallEnabled: boolean
} {
  const { registry, client, runId, agent, policy, mode } = options
  const rememberEnabled = policy !== undefined && policy.write !== 'never'
  if (rememberEnabled) {
    registerRememberTool(registry, {
      scopes: policy.scopes,
      write: policy.write,
      mode,
      remember: (input) => client.remember(runId, agent, input),
    })
    // 遗忘与更正（M10-01）：与写入同一套闸门，`never` 时不登记。
    registerForgetTool(registry, {
      scopes: policy.scopes,
      write: policy.write,
      mode,
      forget: (input) => client.forget(runId, agent, input),
    })
    registerUpdateMemoryTool(registry, {
      scopes: policy.scopes,
      write: policy.write,
      mode,
      update: (input) => client.update(runId, agent, input),
    })
  }
  const recallEnabled = policy !== undefined && policy.scopes.length > 0
  if (recallEnabled) {
    // 按需回忆（M10-03）：只读工具，与写入方式无关；`never` 的 explorer/reviewer/tester 也能用。
    registerRecallTool(registry, {
      scopes: policy.scopes,
      recall: (query, limit) => client.recall(agent, query, limit),
    })
  }
  return { rememberEnabled, recallEnabled }
}
