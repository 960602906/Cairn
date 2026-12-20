/**
 * Agent 管理工具（`list_agents` / `get_agent` / `create_agent` / `update_agent` / `delete_agent`）。
 *
 * - list/get 是只读工具；create/update/delete 修改应用数据，类别为 `write`，只读 Agent 与计划模式
 *   不会看到它们。
 * - 真正的校验、内置只读保护、运行引用检查在主进程；这里只负责给模型看的参数说明、审批预览与错误
 *   转译，避免模型看到裸错误码。
 * - 工具结果尽量用短文本 / 结构化 JSON，便于模型基于 `get_agent` 的结果直接构造 `update_agent` 补丁。
 */
import {
  GET_AGENT_TOOL,
  LIST_AGENTS_TOOL,
  CREATE_AGENT_TOOL,
  UPDATE_AGENT_TOOL,
  DELETE_AGENT_TOOL,
  ToolError,
  ToolErrorCode,
  type ToolDefinition,
} from '@cairn/core'
import {
  RpcError,
  type AgentCreationInput,
  type AgentDetail,
  type AgentSource,
  type AgentSummary,
  type AgentUpdateInput,
  type LocalizedText,
} from '@cairn/protocol'

export interface AgentListInput {
  readonly includeArchived?: boolean
  readonly source?: AgentSource
  readonly status?: 'draft' | 'published'
  readonly query?: string
}

export interface GetAgentInput {
  readonly agentId: string
  readonly version?: number
}

export interface DeleteAgentInput {
  readonly agentId: string
}

/** 五个工具共用的宿主 → 主进程桥接。 */
export interface AgentAdminBridge {
  list(input: AgentListInput): Promise<{ agents: readonly AgentSummary[] }>
  get(input: GetAgentInput): Promise<AgentDetail>
  create(input: AgentCreationInput): Promise<AgentDetail>
  update(input: AgentUpdateInput): Promise<AgentDetail>
  delete(input: DeleteAgentInput): Promise<Record<string, never>>
}

const localizedSchema = (description: string): Readonly<Record<string, unknown>> => ({
  type: 'object',
  description,
  properties: {
    'zh-CN': { type: 'string', maxLength: 200 },
    'en-US': { type: 'string', maxLength: 200 },
  },
  additionalProperties: false,
})

const toolSelectionSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  description:
    'Tool selection. `allow` accepts categories (read/write/execute/network/delegate), exact tool names, `mcp:<serverId>`, or `*`; `deny` always wins.',
  properties: {
    allow: { type: 'array', items: { type: 'string' }, maxItems: 200 },
    deny: { type: 'array', items: { type: 'string' }, maxItems: 200 },
  },
  required: ['allow'],
  additionalProperties: false,
}

const skillSelectionSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  description: 'Skill selection. `["*"]` means every enabled skill.',
  properties: {
    allow: { type: 'array', items: { type: 'string' }, maxItems: 200 },
    deny: { type: 'array', items: { type: 'string' }, maxItems: 200 },
    pinned: { type: 'array', items: { type: 'string' }, maxItems: 20 },
  },
  required: ['allow'],
  additionalProperties: false,
}

const modelSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  description: 'A configured model. Omit to follow the session model.',
  properties: {
    providerId: { type: 'string' },
    modelId: { type: 'string' },
  },
  required: ['providerId', 'modelId'],
  additionalProperties: false,
}

const pathPolicySchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  description: 'Optional workspace glob allow-list for write tools.',
  properties: {
    write: { type: 'array', items: { type: 'string' }, maxItems: 100 },
  },
  additionalProperties: false,
}

const limitsSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  description: 'Optional per-turn limits. Omit fields for no limit.',
  properties: {
    maxStepsPerTurn: { type: 'integer', minimum: 1 },
    maxTurnDurationMs: { type: 'integer', minimum: 1 },
    maxTokensPerTurn: { type: 'integer', minimum: 1 },
    maxCostPerTurn: { type: 'number', minimum: 0 },
    maxConsecutiveToolErrors: { type: 'integer', minimum: 1 },
  },
  additionalProperties: false,
}

const contextSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    includeProjectInstructions: { type: 'boolean' },
    compaction: { type: 'string', enum: ['auto', 'off'] },
    reserveOutputTokens: { type: 'integer', minimum: 1 },
  },
  required: ['includeProjectInstructions', 'compaction'],
  additionalProperties: false,
}

const memorySchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    scopes: {
      type: 'array',
      items: { type: 'string', enum: ['session', 'project', 'global'] },
      maxItems: 3,
    },
    write: { type: 'string', enum: ['never', 'propose', 'auto'] },
  },
  required: ['scopes', 'write'],
  additionalProperties: false,
}

const nullable = (
  schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => ({
  oneOf: [schema, { type: 'null' }],
})

const permissionsSchema: Readonly<Record<string, unknown>> = {
  type: 'string',
  enum: ['read-only', 'ask', 'auto'],
  description:
    'Permission preset. It can only tighten the global permission mode; full-access is not available here.',
}

const creationProperties = {
  name: localizedSchema('Display name. Fill at least one language.'),
  description: localizedSchema('Short description. Fill at least one language.'),
  instructions: { type: 'string', minLength: 1, maxLength: 64_000 },
  icon: { type: 'string', maxLength: 64 },
  color: { type: 'string', maxLength: 64 },
  tools: toolSelectionSchema,
  skills: skillSelectionSchema,
  permissions: permissionsSchema,
  model: modelSchema,
  delegationAgentIds: {
    type: 'array',
    items: { type: 'string' },
    maxItems: 20,
    description: 'Published agent ids this agent may delegate to. Omit to disable delegation.',
  },
  pathPolicy: pathPolicySchema,
  limits: limitsSchema,
  context: contextSchema,
  memory: memorySchema,
  tags: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 },
} as const

const updateProperties = {
  agentId: { type: 'string', description: 'Agent id from list_agents or get_agent.' },
  expectedVersion: {
    type: 'integer',
    minimum: 0,
    description: 'Published version returned by get_agent; a mismatch asks you to read it again.',
  },
  name: localizedSchema('Display name. Only the provided languages are replaced.'),
  description: localizedSchema('Short description. Only the provided languages are replaced.'),
  instructions: { type: 'string', minLength: 1, maxLength: 64_000 },
  icon: nullable({ type: 'string', maxLength: 64 }),
  color: nullable({ type: 'string', maxLength: 64 }),
  tools: toolSelectionSchema,
  skills: skillSelectionSchema,
  permissions: permissionsSchema,
  model: nullable(modelSchema),
  delegationAgentIds: nullable({
    type: 'array',
    items: { type: 'string' },
    maxItems: 20,
  }),
  pathPolicy: nullable(pathPolicySchema),
  limits: limitsSchema,
  context: contextSchema,
  memory: memorySchema,
  tags: nullable({ type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 }),
} as const

const nameOf = (name: LocalizedText | undefined, fallback: string): string =>
  name?.['zh-CN'] ?? name?.['en-US'] ?? fallback

const detailName = (detail: AgentDetail): string => {
  const fields = detail.draft ?? detail.published
  return nameOf(fields?.name, detail.agentId)
}

const detailVersion = (detail: AgentDetail): number => detail.published?.version ?? 0

const toolErrorHint = (code: string, fallback: string): string => {
  switch (code) {
    case 'agent.readonly':
      return 'Built-in agents are read-only. Read it, or create a copy if the user wants to customize it.'
    case 'agent.in_use':
      return 'This agent has run history and cannot be deleted. Ask the user to archive it in Settings → Agents instead.'
    case 'agent.version_conflict':
      return 'The agent changed after you read it. Call get_agent again, then retry with the new expectedVersion.'
    case 'agent.invalid':
      return 'The agent definition is invalid. Fix the field reported in the error, then retry.'
    case 'agent.not_found':
      return 'No agent with that id. Call list_agents to find the right id.'
    default:
      return fallback
  }
}

const toToolError = (error: unknown): ToolError => {
  if (error instanceof RpcError) {
    const detail = error.params?.['detail']
    const code = error.code
    const message =
      typeof detail === 'string' && detail !== ''
        ? `${toolErrorHint(code, `Agent operation failed (${code}).`)} Detail: ${detail}`
        : toolErrorHint(code, `Agent operation failed (${code}).`)
    return new ToolError(code, message, error.params ?? {})
  }
  if (error instanceof ToolError) return error
  return new ToolError(
    ToolErrorCode.ExecutionFailed,
    error instanceof Error ? error.message : 'Agent operation failed.',
  )
}

const run = async <T>(action: () => Promise<T>): Promise<T> => {
  try {
    return await action()
  } catch (error) {
    throw toToolError(error)
  }
}

const summaryLine = (agent: AgentSummary): string => {
  const name = nameOf(agent.name, agent.agentId)
  const description = nameOf(agent.description, '')
  const version = agent.version > 0 ? ` v${agent.version}` : ''
  const archived = agent.archived ? ' archived' : ''
  return `- ${agent.agentId} | ${name}${version} | ${agent.source} | ${agent.status}${archived} | ${description}`
}

/** `get_agent` 给模型的定义：去掉 id、版本与时间戳，保留可直接用于 update_agent 的字段。 */
const editableDefinition = (detail: AgentDetail): Readonly<Record<string, unknown>> | undefined => {
  const fields = detail.draft ?? detail.published
  if (!fields) return undefined
  return {
    name: fields.name,
    description: fields.description,
    instructions: fields.instructions,
    ...(fields.icon ? { icon: fields.icon } : {}),
    ...(fields.color ? { color: fields.color } : {}),
    model: fields.model,
    tools: fields.tools,
    skills: fields.skills,
    permissions: fields.permissions,
    ...(fields.pathPolicy ? { pathPolicy: fields.pathPolicy } : {}),
    limits: fields.limits,
    context: fields.context,
    memory: fields.memory,
    ...(fields.delegation ? { delegation: fields.delegation } : {}),
    ...(fields.tags ? { tags: fields.tags } : {}),
  }
}

const detailJson = (detail: AgentDetail): string =>
  JSON.stringify(
    {
      agentId: detail.agentId,
      source: detail.source,
      archived: detail.archived,
      version: detailVersion(detail),
      hasDraft: detail.draft !== undefined,
      validation: detail.validation,
      definition: editableDefinition(detail),
    },
    null,
    2,
  )

const changedFields = (input: AgentUpdateInput): string => {
  const keys = Object.keys(input).filter(
    (key) =>
      key !== 'agentId' &&
      key !== 'expectedVersion' &&
      input[key as keyof AgentUpdateInput] !== undefined,
  )
  return keys.length === 0 ? 'no fields' : keys.join(', ')
}

export function createAgentTools(bridge: AgentAdminBridge): readonly ToolDefinition[] {
  const list: ToolDefinition<AgentListInput> = {
    name: LIST_AGENTS_TOOL,
    description:
      'List Cairn agents (built-in, custom, imported, trusted project) with id, name, source, status, version and description. ' +
      'Project agents use ids like project:<projectId>:<slug> when the workspace is trusted. ' +
      'Built-in and project agents are read-only. Use this before get/update/delete to resolve the exact agent id.',
    inputSchema: {
      type: 'object',
      properties: {
        includeArchived: { type: 'boolean' },
        source: { type: 'string', enum: ['builtin', 'user', 'imported', 'project'] },
        status: { type: 'string', enum: ['draft', 'published'] },
        query: { type: 'string', minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(input) {
      const { agents } = await run(() => bridge.list(input))
      if (agents.length === 0) return { content: [{ type: 'text', text: 'No agents matched.' }] }
      return {
        content: [
          {
            type: 'text',
            text: [`Agents (${agents.length}):`, ...agents.map(summaryLine)].join('\n'),
          },
        ],
      }
    },
  }

  const get: ToolDefinition<GetAgentInput> = {
    name: GET_AGENT_TOOL,
    description:
      'Read one Cairn agent: its current draft (if any) or latest published definition, version, validation issues, ' +
      'and editable fields. Built-in agents can be read but not edited. Use the returned version as expectedVersion for update_agent.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        version: { type: 'integer', minimum: 1, description: 'Read a specific published version.' },
      },
      required: ['agentId'],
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

  const create: ToolDefinition<AgentCreationInput> = {
    name: CREATE_AGENT_TOOL,
    description:
      'Create and publish a new custom Cairn agent. Use the user’s language for name/description. ' +
      'Defaults are conservative: read-only permissions, read tools, all enabled skills, session model. ' +
      'Set tools/permissions only when the user wants the agent to write, run commands, use the network, or delegate. ' +
      'Built-in agents cannot be edited; this always creates a new custom agent.',
    inputSchema: {
      type: 'object',
      properties: creationProperties,
      required: ['name', 'description', 'instructions'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async describeForApproval(input) {
      const permissions = input.permissions ?? 'read-only'
      const tools = input.tools?.allow.join(', ') ?? 'read'
      return {
        summary: `Create and publish agent "${nameOf(input.name, 'new agent')}" (permissions: ${permissions}; tools: ${tools}).`,
      }
    },
    async execute(input) {
      const detail = await run(() => bridge.create(input))
      const name = detailName(detail)
      return {
        content: [
          {
            type: 'text',
            text: `Created and published agent "${name}" (${detail.agentId}, v${detailVersion(detail)}). It is now available in the Agent picker.`,
          },
        ],
      }
    },
  }

  const update: ToolDefinition<AgentUpdateInput> = {
    name: UPDATE_AGENT_TOOL,
    description:
      'Update and republish a custom Cairn agent. Send only the fields the user wants changed; omitted fields stay as they are. ' +
      'Call get_agent first and pass its version as expectedVersion. Built-in agents are read-only. ' +
      'Use null for icon/color/model/tags/pathPolicy/delegationAgentIds to clear them (model null means follow the session).',
    inputSchema: {
      type: 'object',
      properties: updateProperties,
      required: ['agentId'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async describeForApproval(input) {
      return {
        summary: `Update and republish agent ${input.agentId} (fields: ${changedFields(input)}).`,
      }
    },
    async execute(input) {
      const detail = await run(() => bridge.update(input))
      const name = detailName(detail)
      return {
        content: [
          {
            type: 'text',
            text: `Updated and published agent "${name}" (${detail.agentId}, v${detailVersion(detail)}). Changed fields: ${changedFields(input)}.`,
          },
        ],
      }
    },
  }

  const remove: ToolDefinition<DeleteAgentInput> = {
    name: DELETE_AGENT_TOOL,
    description:
      'Permanently delete a custom Cairn agent by id. Only agents never referenced by a run can be deleted; ' +
      'built-in agents cannot be deleted. If the agent has run history, tell the user to archive it in Settings → Agents instead.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
      },
      required: ['agentId'],
      additionalProperties: false,
    },
    category: 'write',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async describeForApproval(input) {
      return { summary: `Permanently delete agent ${input.agentId}. This cannot be undone.` }
    },
    async execute(input) {
      await run(() => bridge.delete(input))
      return {
        content: [
          {
            type: 'text',
            text: `Deleted agent ${input.agentId}. It is no longer available in the Agent picker.`,
          },
        ],
      }
    },
  }

  return [list, get, create, update, remove]
}
