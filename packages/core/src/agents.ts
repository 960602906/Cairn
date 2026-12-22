/**
 * Agent 定义的内置数据、工具 / Skills 选择与校验（M3-11，Runtime §3）。
 *
 * 这里不读写存储：校验需要的工具、MCP 与 Skills 清单由主进程传入。内置 Agent 由代码提供，只读，
 * 版本随应用。工具选择同时用于宿主过滤（`toolSelected`）与生效配置预览。
 */
import type {
  AgentCreationInput,
  AgentDefinition,
  AgentContextPolicy,
  AgentDraftFields,
  AgentMemoryPolicy,
  AgentSkillSelection,
  AgentToolSelection,
  AgentUpdateInput,
  AgentValidationIssue,
  AgentValidationResult,
  ModelRef,
  SkillCatalogEntry,
  ToolCategory,
} from '@cairn/protocol'
import {
  AGENT_INSTRUCTIONS_MAX_CHARS,
  DELEGATION_DEFAULT_MAX_CHILDREN_PER_TURN,
  DELEGATION_DEFAULT_MAX_DEPTH,
  DELEGATION_DEFAULT_MAX_PARALLEL,
} from '@cairn/protocol'
import { BUILTIN_EXPERTS, BUILTIN_EXPERT_IDS } from './experts.js'
import {
  CREATE_HOOK_TOOL,
  DELETE_HOOK_TOOL,
  LIST_HOOKS_TOOL,
  UPDATE_HOOK_TOOL,
} from './hook-admin-tools.js'
import {
  CREATE_MCP_SERVER_TOOL,
  DELETE_MCP_SERVER_TOOL,
  GET_MCP_SERVER_TOOL,
  LIST_MCP_SERVERS_TOOL,
  UPDATE_MCP_SERVER_TOOL,
} from './mcp-admin.js'

export * from './experts.js'
export * from './mcp-admin.js'

/** Agent 管理工具给模型看的名称。 */
export const LIST_AGENTS_TOOL = 'list_agents'
export const GET_AGENT_TOOL = 'get_agent'
export const CREATE_AGENT_TOOL = 'create_agent'
export const UPDATE_AGENT_TOOL = 'update_agent'
export const DELETE_AGENT_TOOL = 'delete_agent'

/** Agent id 以 `builtin.` 开头时视为内置，插件捆绑导入时跳过。 */
export const isBuiltinAgentId = (agentId: string): boolean => agentId.startsWith('builtin.')

export const BUILTIN_CODER_ID = 'builtin.coder'
export const BUILTIN_EXPLORER_ID = 'builtin.explorer'
export const BUILTIN_REVIEWER_ID = 'builtin.reviewer'
export const BUILTIN_TESTER_ID = 'builtin.tester'

export interface BuiltinToolInfo {
  readonly name: string
  readonly description: string
  readonly category: ToolCategory
}

/** 宿主实际注册的内置工具（与 `@cairn/tools` / 计划工具一致），用于校验与生效配置。 */
export const BUILTIN_TOOL_CATALOG: readonly BuiltinToolInfo[] = [
  { name: 'read_file', description: 'Read a file from the workspace.', category: 'read' },
  { name: 'list_dir', description: 'List a directory in the workspace.', category: 'read' },
  { name: 'search', description: 'Search file contents with ripgrep.', category: 'read' },
  { name: 'write_file', description: 'Create or overwrite a workspace file.', category: 'write' },
  { name: 'edit_file', description: 'Apply a small edit to a workspace file.', category: 'write' },
  {
    name: 'run_command',
    description: 'Run a shell command in the workspace.',
    category: 'execute',
  },
  { name: 'load_skill', description: 'Read the full instructions of a skill.', category: 'read' },
  { name: 'propose_plan', description: 'Propose a plan in plan mode.', category: 'read' },
  {
    name: 'update_plan_step',
    description: 'Update a step of the approved plan.',
    category: 'read',
  },
  {
    name: LIST_AGENTS_TOOL,
    description: 'List Cairn agents with ids, names, sources, and versions.',
    category: 'read',
  },
  {
    name: GET_AGENT_TOOL,
    description: 'Read one Cairn agent definition and its validation state.',
    category: 'read',
  },
  {
    name: CREATE_AGENT_TOOL,
    description: 'Create and publish a new custom Cairn agent.',
    category: 'write',
  },
  {
    name: UPDATE_AGENT_TOOL,
    description: 'Update and republish a custom Cairn agent.',
    category: 'write',
  },
  {
    name: DELETE_AGENT_TOOL,
    description: 'Delete an unused custom Cairn agent.',
    category: 'write',
  },
  {
    name: LIST_HOOKS_TOOL,
    description: 'List global and project lifecycle hooks for the current workspace.',
    category: 'read',
  },
  {
    name: CREATE_HOOK_TOOL,
    description: 'Add a lifecycle hook to global or project hooks.json.',
    category: 'write',
  },
  {
    name: UPDATE_HOOK_TOOL,
    description: 'Update one lifecycle hook by hookId.',
    category: 'write',
  },
  {
    name: DELETE_HOOK_TOOL,
    description: 'Remove one lifecycle hook by hookId.',
    category: 'write',
  },
  {
    name: LIST_MCP_SERVERS_TOOL,
    description: 'List configured MCP servers with ids, transports, and connection status.',
    category: 'read',
  },
  {
    name: GET_MCP_SERVER_TOOL,
    description: 'Read one MCP server configuration (secrets show as configured only).',
    category: 'read',
  },
  {
    name: CREATE_MCP_SERVER_TOOL,
    description: 'Add a new stdio or HTTP MCP server.',
    category: 'write',
  },
  {
    name: UPDATE_MCP_SERVER_TOOL,
    description: 'Update an MCP server configuration.',
    category: 'write',
  },
  {
    name: DELETE_MCP_SERVER_TOOL,
    description: 'Remove an MCP server and its stored credentials.',
    category: 'write',
  },
]

/** 选择器里可以写的类别名。 */
export const TOOL_SELECTOR_CATEGORIES: readonly ToolCategory[] = [
  'read',
  'write',
  'execute',
  'network',
  'delegate',
]

/** 内置编程助手：跟随会话模型、使用全部工具、权限“询问”。 */
export const BUILTIN_CODER: AgentDefinition = {
  id: BUILTIN_CODER_ID,
  version: 1,
  source: 'builtin',
  status: 'published',
  name: { 'zh-CN': '智能体', 'en-US': 'Agent' },
  description: {
    'zh-CN': '读写代码、执行命令的通用编程助手。',
    'en-US': 'General coding assistant that reads and changes code and runs commands.',
  },
  icon: 'code',
  color: 'agent-blue',
  instructions: '',
  model: { mode: 'inherit' },
  tools: { allow: ['*'] },
  skills: { allow: ['*'] },
  permissions: 'ask',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session', 'project', 'global'], write: 'propose' },
  delegation: {
    enabled: true,
    allowedAgents: [BUILTIN_EXPLORER_ID, BUILTIN_REVIEWER_ID, BUILTIN_TESTER_ID],
    maxDepth: 1,
    maxChildrenPerTurn: 6,
    maxParallel: 3,
    defaultWorkspace: 'auto',
    mergeReview: 'user',
  },
  createdAt: 0,
  updatedAt: 0,
  schemaVersion: 1,
}

const readonlyTools = { allow: ['read_file', 'list_dir', 'search'] }
const readonlyContext: AgentContextPolicy = {
  includeProjectInstructions: true,
  compaction: 'auto',
}
const readonlyMemory: AgentMemoryPolicy = { scopes: ['session', 'project'], write: 'never' }

/** 只读代码探索员：查文件、列目录与搜索，不写、不执行、不联网。 */
export const BUILTIN_EXPLORER: AgentDefinition = {
  id: BUILTIN_EXPLORER_ID,
  version: 1,
  source: 'builtin',
  status: 'published',
  name: { 'zh-CN': '代码探索员', 'en-US': 'Explorer' },
  description: {
    'zh-CN': '只读定位代码、依赖与调用链，返回文件与行号。',
    'en-US': 'Read-only code exploration that locates files, dependencies, and call chains.',
  },
  icon: 'sparkles',
  color: 'agent-green',
  instructions:
    'You explore code read-only. Locate with search first, then read only the relevant parts with read_file. ' +
    'Report file paths with line numbers and a short conclusion for each finding, and say what you could not find. ' +
    'Do not modify files and do not run commands.',
  model: { mode: 'inherit' },
  tools: readonlyTools,
  skills: { allow: [] },
  permissions: 'read-only',
  limits: {},
  context: readonlyContext,
  memory: readonlyMemory,
  createdAt: 0,
  updatedAt: 0,
  schemaVersion: 1,
}

/** 只读代码审查员：输出按严重程度排列的问题清单。 */
export const BUILTIN_REVIEWER: AgentDefinition = {
  id: BUILTIN_REVIEWER_ID,
  version: 1,
  source: 'builtin',
  status: 'published',
  name: { 'zh-CN': '代码审查员', 'en-US': 'Reviewer' },
  description: {
    'zh-CN': '只读审查改动，按严重程度报告问题、位置与建议。',
    'en-US': 'Read-only review that reports issues by severity with locations and suggestions.',
  },
  icon: 'shield',
  color: 'agent-amber',
  instructions:
    'You review code changes read-only. You cannot run git or other commands, so review the changes ' +
    'identified in the task (files, context, diff excerpts) and read the surrounding code with read_file and search. ' +
    'If the task does not say which changes to review, say so and ask for the file list or diff instead of guessing. ' +
    'Report issues from high to low severity (high: bugs, data loss, security; medium: incorrect edge cases, missing tests; low: clarity and style), ' +
    'each with file, line, impact, and a suggested fix. If you find no issues, say so explicitly. Do not modify files.',
  model: { mode: 'inherit' },
  tools: readonlyTools,
  skills: { allow: [] },
  permissions: 'read-only',
  limits: {},
  context: readonlyContext,
  memory: readonlyMemory,
  outputSchema: {
    type: 'object',
    properties: {
      issues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            severity: { enum: ['high', 'medium', 'low'] },
            file: { type: 'string' },
            line: { type: 'number' },
            message: { type: 'string' },
          },
          required: ['severity', 'message'],
        },
      },
    },
    required: ['issues'],
  },
  createdAt: 0,
  updatedAt: 0,
  schemaVersion: 1,
}

/** 测试补全员：只修改测试文件并执行测试命令。 */
export const BUILTIN_TESTER: AgentDefinition = {
  id: BUILTIN_TESTER_ID,
  version: 1,
  source: 'builtin',
  status: 'published',
  name: { 'zh-CN': '测试补全员', 'en-US': 'Tester' },
  description: {
    'zh-CN': '补全或修复测试文件，并运行测试验证结果。',
    'en-US': 'Adds or fixes tests and runs the test suite to verify the result.',
  },
  icon: 'bug',
  color: 'agent-red',
  instructions:
    'You work on tests. Only modify files in test locations or with test file names ' +
    '(for example *.test.ts, *.spec.ts, test/, tests/, __tests__/, e2e/); never modify production source code. ' +
    'Read the existing tests first and follow their style, then add the smallest stable cases that cover the requested behavior, and run the relevant test command. ' +
    'Never delete, skip, or weaken existing assertions just to make tests pass. ' +
    'If a test exposes a bug in production code, leave the code unchanged and report the failing case and the suspected cause.',
  model: { mode: 'inherit' },
  tools: {
    allow: ['read_file', 'list_dir', 'search', 'write_file', 'edit_file', 'run_command'],
  },
  skills: { allow: [] },
  permissions: 'ask',
  pathPolicy: {
    write: [
      '**/*.{test,spec}.*',
      '**/test/**',
      '**/tests/**',
      '**/__tests__/**',
      '**/e2e/**',
      '**/spec/**',
    ],
  },
  limits: {},
  context: readonlyContext,
  memory: readonlyMemory,
  createdAt: 0,
  updatedAt: 0,
  schemaVersion: 1,
}

/** 内置 Agent 列表：编程助手、三个常用的只读 / 测试 Agent 与专家团专家。 */
export const BUILTIN_AGENTS: readonly AgentDefinition[] = [
  BUILTIN_CODER,
  BUILTIN_EXPLORER,
  BUILTIN_REVIEWER,
  BUILTIN_TESTER,
  ...BUILTIN_EXPERTS,
]

/** 编程助手默认可以委派的常用内置 Agent。 */
export const BUILTIN_DELEGATION_AGENT_IDS = [
  BUILTIN_EXPLORER_ID,
  BUILTIN_REVIEWER_ID,
  BUILTIN_TESTER_ID,
] as const

/** 内置列表与选择器里隐藏的内置子 Agent（默认委派目标与专家团专家）。 */
export const BUILTIN_HIDDEN_AGENT_IDS = [
  ...BUILTIN_DELEGATION_AGENT_IDS,
  ...BUILTIN_EXPERT_IDS,
] as const

export const builtinAgent = (agentId: string): AgentDefinition | undefined =>
  BUILTIN_AGENTS.find((agent) => agent.id === agentId)

/** 旧版官方 Agent 插件 id（旧版本从插件或导入副本创建过这些 Agent）。 */
export const OFFICIAL_AGENT_EXPLORER_ID = 'agent-explorer'
export const OFFICIAL_AGENT_REVIEWER_ID = 'agent-reviewer'
export const OFFICIAL_AGENT_TESTER_ID = 'agent-tester'

/** 旧版官方 Agent 插件 id 对应的内置 Agent：升级后旧会话与旧引用仍能显示与运行。 */
export const canonicalAgentId = (agentId: string): string =>
  agentId === OFFICIAL_AGENT_EXPLORER_ID
    ? BUILTIN_EXPLORER_ID
    : agentId === OFFICIAL_AGENT_REVIEWER_ID
      ? BUILTIN_REVIEWER_ID
      : agentId === OFFICIAL_AGENT_TESTER_ID
        ? BUILTIN_TESTER_ID
        : agentId

/**
 * 这些旧版官方 Agent 的能力已经内置：旧版导入副本不再出现在列表中，委派改用 `builtin.*`。
 * 旧会话引用这些 id 时按对应的内置 Agent 继续运行。
 */
export const SUPERSEDED_OFFICIAL_AGENT_IDS = [
  OFFICIAL_AGENT_EXPLORER_ID,
  OFFICIAL_AGENT_REVIEWER_ID,
  OFFICIAL_AGENT_TESTER_ID,
] as const

export const isSupersededOfficialAgentId = (agentId: string): boolean =>
  (SUPERSEDED_OFFICIAL_AGENT_IDS as readonly string[]).includes(agentId)

/** 编程助手启用委派时附加的协作说明（与 `delegate` 工具策略一致）。 */
export const CODER_DELEGATION_INSTRUCTION =
  'Delegation is enabled. Use the delegate tool when a listed teammate can finish a sub-task independently: ' +
  'broad read-only exploration across many files, an independent review of finished changes, adding or fixing tests, ' +
  'or several independent sub-tasks that can run in parallel. ' +
  'Do the work yourself when it is small (a few tool calls), tightly coupled to edits you are making, or needs back-and-forth with the user. ' +
  'Give each delegate a self-contained brief: goal, deliverable, relevant files, and constraints. ' +
  'After delegate completes, check the result, then answer with a concise user-facing summary only; do not repeat the sub-agent full report in chat.'

/** 编程助手定义（含缺少 delegation 的旧副本）统一指向内置的委派目标。 */
export const withCoderDelegation = (definition: AgentDefinition): AgentDefinition => {
  if (definition.id !== BUILTIN_CODER_ID) return definition
  const base = definition.delegation ?? BUILTIN_CODER.delegation!
  const instructions = definition.instructions.trim()
  const withBrief =
    instructions === ''
      ? CODER_DELEGATION_INSTRUCTION
      : instructions.includes(CODER_DELEGATION_INSTRUCTION)
        ? instructions
        : `${instructions}\n\n${CODER_DELEGATION_INSTRUCTION}`
  return {
    ...definition,
    instructions: withBrief,
    delegation: {
      ...base,
      enabled: true,
      allowedAgents: [...BUILTIN_DELEGATION_AGENT_IDS],
    },
  }
}

export interface ToolLike {
  readonly name: string
  readonly category: ToolCategory
  /** 工具的来源；`kind` 为 `mcp` 时用 `serverId` 匹配 `mcp:<serverId>` 选择器。 */
  readonly source?: { readonly kind: string; readonly serverId?: string }
}

const selectorMatches = (selector: string, tool: ToolLike): boolean => {
  if (selector === '*') return true
  if ((TOOL_SELECTOR_CATEGORIES as readonly string[]).includes(selector)) {
    return tool.category === selector
  }
  if (selector.startsWith('mcp:')) {
    const serverId = selector.slice('mcp:'.length)
    return tool.source?.kind === 'mcp' && tool.source.serverId === serverId
  }
  return tool.name === selector
}

/**
 * 工具是否可用：`allow` 为空表示一个都不选，`*` 表示全部；`deny` 永远优先。
 * 选择器可以是工具名、类别、`mcp:<serverId>` 或 `*`。
 */
export function toolSelected(selection: AgentToolSelection | undefined, tool: ToolLike): boolean {
  if (!selection) return true
  if (selection.deny?.some((selector) => selectorMatches(selector, tool))) return false
  return selection.allow.some((selector) => selectorMatches(selector, tool))
}

/** Skills 是否可用：`allow` 为空表示一个都不选，`*` 表示全部；`pinned` 与全局固定加载合并。 */
export function skillSelected(
  selection: AgentSkillSelection | undefined,
  skill: { readonly name: string },
): boolean {
  if (!selection) return true
  if (selection.deny?.includes(skill.name)) return false
  return selection.allow.includes('*') || selection.allow.includes(skill.name)
}

/** 按 Agent 选择过滤技能目录，并合并“始终加载”。 */
export function selectSkills(
  selection: AgentSkillSelection | undefined,
  skills: readonly SkillCatalogEntry[],
): SkillCatalogEntry[] {
  return skills
    .filter((skill) => skillSelected(selection, skill))
    .map((skill) => ({
      ...skill,
      pinned: skill.pinned || selection?.pinned?.includes(skill.name) === true,
    }))
}

/** 把 `create_agent` 的输入补成完整草稿；默认值取最保守的一档。 */
export function draftFieldsFromCreation(input: AgentCreationInput): AgentDraftFields {
  const delegation =
    input.delegationAgentIds !== undefined && input.delegationAgentIds.length > 0
      ? {
          enabled: true,
          allowedAgents: [...input.delegationAgentIds],
          maxDepth: DELEGATION_DEFAULT_MAX_DEPTH,
          maxChildrenPerTurn: DELEGATION_DEFAULT_MAX_CHILDREN_PER_TURN,
          maxParallel: DELEGATION_DEFAULT_MAX_PARALLEL,
          defaultWorkspace: 'auto' as const,
          mergeReview: 'user' as const,
        }
      : undefined
  return {
    name: { ...input.name },
    description: { ...input.description },
    instructions: input.instructions,
    model: input.model ? { mode: 'fixed', primary: { ...input.model } } : { mode: 'inherit' },
    tools: input.tools
      ? {
          allow: [...input.tools.allow],
          ...(input.tools.deny ? { deny: [...input.tools.deny] } : {}),
        }
      : { allow: ['read'] },
    skills: input.skills
      ? {
          allow: [...input.skills.allow],
          ...(input.skills.deny ? { deny: [...input.skills.deny] } : {}),
          ...(input.skills.pinned ? { pinned: [...input.skills.pinned] } : {}),
        }
      : { allow: ['*'] },
    permissions: input.permissions ?? 'read-only',
    limits: input.limits ? { ...input.limits } : {},
    context: input.context
      ? { ...input.context }
      : { includeProjectInstructions: true, compaction: 'auto' },
    memory: input.memory
      ? { scopes: [...input.memory.scopes], write: input.memory.write }
      : { scopes: ['session', 'project'], write: 'propose' },
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.pathPolicy
      ? {
          pathPolicy: {
            ...(input.pathPolicy.write ? { write: [...input.pathPolicy.write] } : {}),
          },
        }
      : {}),
    ...(input.tags !== undefined ? { tags: [...input.tags] } : {}),
    ...(delegation ? { delegation } : {}),
  }
}

/**
 * 把 `update_agent` 的补丁合并到当前定义。只改给出的字段；`null` 表示清空或改为跟随会话。
 * 名称/描述按语言合并，避免只改一种语言时把另一种语言丢掉。
 */
export function applyAgentUpdate(
  base: AgentDraftFields,
  patch: AgentUpdateInput,
): AgentDraftFields {
  const next: AgentDraftFields = {
    ...base,
    name: { ...base.name },
    description: { ...base.description },
    tools: {
      allow: [...base.tools.allow],
      ...(base.tools.deny ? { deny: [...base.tools.deny] } : {}),
    },
    skills: {
      allow: [...base.skills.allow],
      ...(base.skills.deny ? { deny: [...base.skills.deny] } : {}),
      ...(base.skills.pinned ? { pinned: [...base.skills.pinned] } : {}),
    },
    limits: { ...base.limits },
    context: { ...base.context },
    memory: { scopes: [...base.memory.scopes], write: base.memory.write },
    ...(base.icon !== undefined ? { icon: base.icon } : {}),
    ...(base.color !== undefined ? { color: base.color } : {}),
    ...(base.pathPolicy
      ? {
          pathPolicy: {
            ...(base.pathPolicy.write ? { write: [...base.pathPolicy.write] } : {}),
          },
        }
      : {}),
    ...(base.tags !== undefined ? { tags: [...base.tags] } : {}),
    ...(base.delegation
      ? { delegation: { ...base.delegation, allowedAgents: [...base.delegation.allowedAgents] } }
      : {}),
  }

  if (patch.name) next.name = { ...next.name, ...patch.name }
  if (patch.description) next.description = { ...next.description, ...patch.description }
  if (patch.instructions !== undefined) next.instructions = patch.instructions
  if (patch.permissions !== undefined) next.permissions = patch.permissions
  if (patch.tools) {
    next.tools = {
      allow: [...patch.tools.allow],
      ...(patch.tools.deny ? { deny: [...patch.tools.deny] } : {}),
    }
  }
  if (patch.skills) {
    next.skills = {
      allow: [...patch.skills.allow],
      ...(patch.skills.deny ? { deny: [...patch.skills.deny] } : {}),
      ...(patch.skills.pinned ? { pinned: [...patch.skills.pinned] } : {}),
    }
  }
  if (patch.limits !== undefined) next.limits = { ...patch.limits }
  if (patch.context !== undefined) next.context = { ...patch.context }
  if (patch.memory !== undefined) {
    next.memory = { scopes: [...patch.memory.scopes], write: patch.memory.write }
  }

  if (patch.icon === null) delete next.icon
  else if (patch.icon !== undefined) next.icon = patch.icon
  if (patch.color === null) delete next.color
  else if (patch.color !== undefined) next.color = patch.color
  if (patch.tags === null) delete next.tags
  else if (patch.tags !== undefined) next.tags = [...patch.tags]
  if (patch.pathPolicy === null) delete next.pathPolicy
  else if (patch.pathPolicy !== undefined) {
    next.pathPolicy = {
      ...(patch.pathPolicy.write ? { write: [...patch.pathPolicy.write] } : {}),
    }
  }

  if (patch.model === null) next.model = { mode: 'inherit' }
  else if (patch.model !== undefined) {
    next.model = { mode: 'fixed', primary: { ...patch.model } }
  }

  if (patch.delegationAgentIds === null || patch.delegationAgentIds?.length === 0) {
    delete next.delegation
  } else if (patch.delegationAgentIds !== undefined) {
    next.delegation = {
      ...(next.delegation ?? {
        maxDepth: DELEGATION_DEFAULT_MAX_DEPTH,
        maxChildrenPerTurn: DELEGATION_DEFAULT_MAX_CHILDREN_PER_TURN,
        maxParallel: DELEGATION_DEFAULT_MAX_PARALLEL,
        defaultWorkspace: 'auto' as const,
        mergeReview: 'user' as const,
      }),
      enabled: true,
      allowedAgents: [...patch.delegationAgentIds],
    }
  }
  return next
}

/** 校验所需的工具、MCP、Skills 与模型清单。 */
export interface AgentValidationContext {
  readonly knownTools: readonly string[]
  readonly mcpServers: readonly string[]
  readonly mcpTools: readonly string[]
  readonly skillNames: readonly string[]
  readonly hasModel: (model: ModelRef) => boolean
  /** 已发布的 Agent id；给出时校验委派目标，省略时保持旧调用兼容。 */
  readonly publishedAgentIds?: readonly string[]
}

const issue = (
  path: string,
  code: string,
  params?: Record<string, string | number | boolean>,
): AgentValidationIssue => ({ path, code, ...(params ? { params } : {}) })

const hasText = (value: string | undefined): boolean => (value ?? '').trim() !== ''

const toolSelectorKnown = (selector: string, context: AgentValidationContext): boolean =>
  selector === '*' ||
  (TOOL_SELECTOR_CATEGORIES as readonly string[]).includes(selector) ||
  context.knownTools.includes(selector) ||
  context.mcpTools.includes(selector) ||
  (selector.startsWith('mcp:') && context.mcpServers.includes(selector.slice(4)))

/**
 * 校验一份 Agent 草稿：错误阻止发布，警告只提示。工具与 Skill 引用不存在时是错误（设计 §3.3），
 * 备用 / 辅助模型或 `deny` 中的未知项只是警告。
 */
export function validateAgentDefinition(
  definition: AgentDraftFields,
  context: AgentValidationContext,
): AgentValidationResult {
  const errors: AgentValidationIssue[] = []
  const warnings: AgentValidationIssue[] = []

  if (!hasText(definition.name['zh-CN']) && !hasText(definition.name['en-US'])) {
    errors.push(issue('name', 'name_required'))
  }
  if (!hasText(definition.description['zh-CN']) && !hasText(definition.description['en-US'])) {
    errors.push(issue('description', 'description_required'))
  }
  if ([...definition.instructions].length > AGENT_INSTRUCTIONS_MAX_CHARS) {
    errors.push(issue('instructions', 'instructions_too_long'))
  }

  definition.tools.allow.forEach((selector, index) => {
    if (!toolSelectorKnown(selector, context)) {
      errors.push(issue(`tools.allow.${index}`, 'unknown_tool', { tool: selector }))
    }
  })
  definition.tools.deny?.forEach((selector, index) => {
    if (!toolSelectorKnown(selector, context)) {
      warnings.push(issue(`tools.deny.${index}`, 'unknown_tool', { tool: selector }))
    }
  })

  definition.skills.allow.forEach((name, index) => {
    if (name !== '*' && !context.skillNames.includes(name)) {
      errors.push(issue(`skills.allow.${index}`, 'unknown_skill', { skill: name }))
    }
  })
  definition.skills.pinned?.forEach((name, index) => {
    if (!context.skillNames.includes(name)) {
      warnings.push(issue(`skills.pinned.${index}`, 'unknown_skill', { skill: name }))
    }
  })

  if (definition.model.mode === 'fixed') {
    if (!definition.model.primary) {
      errors.push(issue('model.primary', 'model_required'))
    } else if (!context.hasModel(definition.model.primary)) {
      errors.push(issue('model.primary', 'unknown_model'))
    }
  }
  definition.model.fallbacks?.forEach((model, index) => {
    if (!context.hasModel(model)) warnings.push(issue(`model.fallbacks.${index}`, 'unknown_model'))
  })
  if (definition.model.auxiliary && !context.hasModel(definition.model.auxiliary)) {
    warnings.push(issue('model.auxiliary', 'unknown_model'))
  }

  if (definition.delegation?.enabled) {
    if (definition.delegation.allowedAgents.length === 0) {
      errors.push(issue('delegation.allowedAgents', 'delegation_agents_required'))
    }
    definition.delegation.allowedAgents.forEach((agentId, index) => {
      if (context.publishedAgentIds !== undefined && !context.publishedAgentIds.includes(agentId)) {
        errors.push(
          issue(`delegation.allowedAgents.${index}`, 'delegation_agent_not_published', {
            agent: agentId,
          }),
        )
      }
    })
  }

  return { ok: errors.length === 0, errors, warnings }
}
