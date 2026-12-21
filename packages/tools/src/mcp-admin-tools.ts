/**
 * MCP 管理工具（`list_mcp_servers` / `get_mcp_server` / `create_mcp_server` / `update_mcp_server` / `delete_mcp_server`）。
 *
 * - list/get 只读；写操作类别为 `write`，与 Agent 管理一致。
 * - 密钥与 env 明文不入参：用户在设置 → MCP 凭据里填写。
 * - 校验与持久化在主进程；这里转译 RPC 错误，避免模型看到裸 `rpc.internal`。
 */
import {
  CREATE_MCP_SERVER_TOOL,
  DELETE_MCP_SERVER_TOOL,
  GET_MCP_SERVER_TOOL,
  LIST_MCP_SERVERS_TOOL,
  ToolError,
  ToolErrorCode,
  UPDATE_MCP_SERVER_TOOL,
  type ToolDefinition,
} from '@cairn/core'
import {
  RpcError,
  type McpAuthKind,
  type McpServerDetail,
  type McpServerInput,
  type McpServerKind,
  type McpServerSummary,
} from '@cairn/protocol'

export interface McpAdminBridge {
  list(): Promise<{ servers: readonly McpServerSummary[] }>
  get(input: { serverId: string }): Promise<McpServerDetail>
  create(input: McpServerInput): Promise<McpServerDetail>
  update(input: { serverId: string; server: McpServerInput }): Promise<McpServerDetail>
  delete(input: { serverId: string }): Promise<Record<string, never>>
}

const envNameSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Environment variable name (value is set in Settings → MCP credentials).',
      },
    },
    required: ['name'],
    additionalProperties: false,
  },
  maxItems: 128,
} as const

const createProperties = {
  name: { type: 'string', minLength: 1, maxLength: 128 },
  kind: { type: 'string', enum: ['stdio', 'http'] as const satisfies readonly McpServerKind[] },
  enabled: { type: 'boolean' },
  command: { type: 'string', minLength: 1, maxLength: 1024 },
  args: { type: 'array', items: { type: 'string' }, maxItems: 256 },
  cwd: { type: 'string', minLength: 1, maxLength: 4096 },
  env: envNameSchema,
  url: { type: 'string', minLength: 1, maxLength: 4096 },
  auth: {
    type: 'string',
    enum: ['none', 'bearer', 'header'] as const satisfies readonly McpAuthKind[],
  },
  headerName: { type: 'string', minLength: 1, maxLength: 256 },
} as const

const updateProperties = {
  serverId: { type: 'string', description: 'Server id from list_mcp_servers or get_mcp_server.' },
  ...createProperties,
  clearToken: {
    type: 'boolean',
    description: 'When true, remove a stored HTTP auth token (user can set a new one in Settings).',
  },
} as const

const SECRET_FIELD_MESSAGE =
  'Secrets cannot be set through chat. Ask the user to fill credentials in Settings → MCP for this server.'

/** 拒绝模型在聊天里提交密钥或 env 明文。 */
export function rejectSecretFields(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return
  const record = value as Record<string, unknown>
  if (record['token'] !== undefined) {
    throw new ToolError('mcp.secrets_forbidden', SECRET_FIELD_MESSAGE)
  }
  const env = record['env']
  if (Array.isArray(env)) {
    for (const entry of env) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        'value' in entry &&
        (entry as { value?: unknown }).value !== undefined
      ) {
        throw new ToolError('mcp.secrets_forbidden', SECRET_FIELD_MESSAGE)
      }
    }
  }
  const server = record['server']
  if (server !== undefined) rejectSecretFields(server)
}

const toolErrorHint = (code: string, fallback: string): string => {
  switch (code) {
    case 'mcp.not_found':
      return 'No MCP server with that id. Call list_mcp_servers to find the right id.'
    case 'mcp.invalid':
      return 'The MCP server configuration is invalid. Fix the reported field and retry.'
    case 'mcp.secrets_forbidden':
      return SECRET_FIELD_MESSAGE
    default:
      return fallback
  }
}

const toToolError = (error: unknown): ToolError => {
  if (error instanceof ToolError) return error
  if (error instanceof RpcError) {
    const detail = error.params?.['detail']
    const reason = error.params?.['reason']
    const extra =
      typeof detail === 'string' && detail !== ''
        ? detail
        : typeof reason === 'string' && reason !== ''
          ? reason
          : undefined
    const code = error.code
    const message =
      extra !== undefined
        ? `${toolErrorHint(code, `MCP operation failed (${code}).`)} Detail: ${extra}`
        : toolErrorHint(code, `MCP operation failed (${code}).`)
    return new ToolError(code, message, error.params ?? {})
  }
  return new ToolError(
    ToolErrorCode.ExecutionFailed,
    error instanceof Error ? error.message : 'MCP operation failed.',
  )
}

const run = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action()
  } catch (error) {
    throw toToolError(error)
  }
}

const summaryLine = (server: McpServerSummary): string =>
  `- ${server.serverId} | ${server.name} | ${server.kind} | ${server.status} | tools: ${server.toolCount} | enabled: ${server.enabled}`

const detailJson = (detail: McpServerDetail): string =>
  JSON.stringify(
    {
      serverId: detail.serverId,
      name: detail.name,
      kind: detail.kind,
      enabled: detail.enabled,
      status: detail.status,
      ...(detail.error ? { error: detail.error } : {}),
      toolCount: detail.toolCount,
      ...(detail.command !== undefined ? { command: detail.command } : {}),
      ...(detail.args !== undefined ? { args: detail.args } : {}),
      ...(detail.cwd !== undefined ? { cwd: detail.cwd } : {}),
      env: detail.env,
      ...(detail.url !== undefined ? { url: detail.url } : {}),
      auth: detail.auth,
      ...(detail.headerName !== undefined ? { headerName: detail.headerName } : {}),
      tokenConfigured: detail.tokenConfigured,
      tools: detail.tools.map((tool) => ({
        name: tool.name,
        originalName: tool.originalName,
        category: tool.category,
      })),
    },
    null,
    2,
  )

const toServerInput = (input: Record<string, unknown>): McpServerInput => {
  rejectSecretFields(input)
  const kind = input['kind'] as McpServerKind
  const envRaw = input['env']
  const env =
    envRaw === undefined
      ? undefined
      : (envRaw as { name: string }[]).map((entry) => ({ name: entry.name }))
  return {
    name: String(input['name'] ?? '').trim(),
    kind,
    ...(input['enabled'] === undefined ? {} : { enabled: Boolean(input['enabled']) }),
    ...(input['command'] === undefined ? {} : { command: String(input['command']) }),
    ...(input['args'] === undefined ? {} : { args: input['args'] as string[] }),
    ...(input['cwd'] === undefined ? {} : { cwd: String(input['cwd']) }),
    ...(env === undefined ? {} : { env }),
    ...(input['url'] === undefined ? {} : { url: String(input['url']) }),
    ...(input['auth'] === undefined ? {} : { auth: input['auth'] as McpAuthKind }),
    ...(input['headerName'] === undefined ? {} : { headerName: String(input['headerName']) }),
    ...(input['clearToken'] === true ? { clearToken: true } : {}),
  }
}

const assertHttpUrl = (raw: unknown): void => {
  const value = String(raw ?? '').trim()
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('unsupported protocol')
    }
  } catch {
    throw new ToolError(
      'mcp.invalid',
      `url must be a valid http or https URL (got ${JSON.stringify(value)}).`,
    )
  }
}

const validateTransport = (input: Record<string, unknown>): void => {
  const kind = input['kind']
  if (
    kind === 'stdio' &&
    (input['command'] === undefined || String(input['command']).trim() === '')
  ) {
    throw new ToolError('mcp.invalid', 'command is required for stdio MCP servers.')
  }
  if (kind === 'http') {
    if (input['url'] === undefined || String(input['url']).trim() === '') {
      throw new ToolError('mcp.invalid', 'url is required for http MCP servers.')
    }
    assertHttpUrl(input['url'])
  }
  if (
    input['auth'] === 'header' &&
    (input['headerName'] === undefined || String(input['headerName']).trim() === '')
  ) {
    throw new ToolError('mcp.invalid', 'headerName is required when auth is header.')
  }
}

const changedFields = (input: Record<string, unknown>): string => {
  const keys = Object.keys(input).filter((key) => key !== 'serverId' && input[key] !== undefined)
  return keys.length === 0 ? 'no fields' : keys.join(', ')
}

export function createMcpAdminTools(bridge: McpAdminBridge): readonly ToolDefinition[] {
  const list: ToolDefinition<Record<string, never>> = {
    name: LIST_MCP_SERVERS_TOOL,
    description:
      'List MCP servers configured in Cairn: id, display name, transport (stdio/http), connection status, tool count, and enabled flag. ' +
      'Use this before get/update/delete to resolve the exact server id.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute() {
      const { servers } = await run(() => bridge.list())
      if (servers.length === 0) {
        return { content: [{ type: 'text', text: 'No MCP servers are configured.' }] }
      }
      return {
        content: [
          {
            type: 'text',
            text: [`MCP servers (${servers.length}):`, ...servers.map(summaryLine)].join('\n'),
          },
        ],
      }
    },
  }

  const get: ToolDefinition<{ serverId: string }> = {
    name: GET_MCP_SERVER_TOOL,
    description:
      'Read one MCP server configuration. Secret values are never returned; env entries and HTTP tokens only show configured: true/false. ' +
      'Use before update_mcp_server.',
    inputSchema: {
      type: 'object',
      properties: { serverId: { type: 'string' } },
      required: ['serverId'],
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(input) {
      const detail = await run(() => bridge.get(input))
      return { content: [{ type: 'text', text: detailJson(detail) }] }
    },
  }

  const create: ToolDefinition<Record<string, unknown>> = {
    name: CREATE_MCP_SERVER_TOOL,
    description:
      'Create a new MCP server (stdio or HTTP). Do not pass API tokens or env secret values — the user sets those in Settings → MCP after save. ' +
      'For stdio, command is required. For HTTP, url is required. Tools from the server appear on the next agent turn when connected.',
    inputSchema: {
      type: 'object',
      properties: createProperties,
      required: ['name', 'kind'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async describeForApproval(input) {
      const name = typeof input['name'] === 'string' ? input['name'] : 'new server'
      const kind = typeof input['kind'] === 'string' ? input['kind'] : 'stdio'
      return { summary: `Create MCP server "${name}" (${kind}).` }
    },
    async execute(input) {
      validateTransport(input)
      const detail = await run(() => bridge.create(toServerInput(input)))
      return {
        content: [
          {
            type: 'text',
            text:
              `Created MCP server "${detail.name}" (${detail.serverId}, ${detail.kind}, status: ${detail.status}). ` +
              (detail.auth !== 'none' || detail.env.some((entry) => !entry.configured)
                ? 'If auth or env secrets are required, ask the user to configure them in Settings → MCP.'
                : 'Check connection status in Settings → MCP if tools are missing.'),
          },
        ],
      }
    },
  }

  const update: ToolDefinition<Record<string, unknown>> = {
    name: UPDATE_MCP_SERVER_TOOL,
    description:
      'Update an MCP server. Send only fields to change. Secrets are not accepted in chat; use clearToken to remove a stored HTTP token. ' +
      'Call get_mcp_server first when unsure of the current transport.',
    inputSchema: {
      type: 'object',
      properties: updateProperties,
      required: ['serverId'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async describeForApproval(input) {
      return {
        summary: `Update MCP server ${String(input['serverId'] ?? '')} (fields: ${changedFields(input)}).`,
      }
    },
    async execute(input) {
      const serverId = String(input['serverId'])
      rejectSecretFields(input)
      const current = await run(() => bridge.get({ serverId }))
      const envMerged =
        input['env'] === undefined
          ? current.env.map((entry) => ({ name: entry.name }))
          : (input['env'] as { name: string }[]).map((entry) => ({ name: entry.name }))
      const merged: Record<string, unknown> = {
        name: input['name'] ?? current.name,
        kind: input['kind'] ?? current.kind,
        ...(input['enabled'] === undefined ? {} : { enabled: input['enabled'] }),
        ...(input['command'] === undefined
          ? current.command === undefined
            ? {}
            : { command: current.command }
          : { command: input['command'] }),
        ...(input['args'] === undefined
          ? current.args === undefined
            ? {}
            : { args: current.args }
          : { args: input['args'] }),
        ...(input['cwd'] === undefined
          ? current.cwd === undefined
            ? {}
            : { cwd: current.cwd }
          : { cwd: input['cwd'] }),
        ...(input['url'] === undefined
          ? current.url === undefined
            ? {}
            : { url: current.url }
          : { url: input['url'] }),
        auth: input['auth'] ?? current.auth,
        ...(input['headerName'] === undefined
          ? current.headerName === undefined
            ? {}
            : { headerName: current.headerName }
          : { headerName: input['headerName'] }),
        env: envMerged,
        ...(input['clearToken'] === true ? { clearToken: true } : {}),
      }
      validateTransport(merged)
      const detail = await run(() => bridge.update({ serverId, server: toServerInput(merged) }))
      return {
        content: [
          {
            type: 'text',
            text: `Updated MCP server "${detail.name}" (${detail.serverId}, status: ${detail.status}). Changed fields: ${changedFields(input)}.`,
          },
        ],
      }
    },
  }

  const remove: ToolDefinition<{ serverId: string }> = {
    name: DELETE_MCP_SERVER_TOOL,
    description:
      'Permanently remove an MCP server by id, including stored credentials for that server.',
    inputSchema: {
      type: 'object',
      properties: { serverId: { type: 'string' } },
      required: ['serverId'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async describeForApproval(input) {
      return { summary: `Permanently delete MCP server ${input.serverId}.` }
    },
    async execute(input) {
      await run(() => bridge.delete(input))
      return {
        content: [
          {
            type: 'text',
            text: `Deleted MCP server ${input.serverId}. It no longer appears in Settings → MCP.`,
          },
        ],
      }
    },
  }

  return [list, get, create, update, remove]
}
